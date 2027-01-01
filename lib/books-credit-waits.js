'use strict';
/**
 * lib/books-credit-waits.js — A TAX CREDIT WAITS FOR THE TAX INVOICE (DECISIONS 4 Dec 2026; plan docs/critique/GST-CREDIT-WAITS-PLAN-v2.md, critic pass 3).
 * OWNER     cb-accounting
 * RISK      money, tax
 * OWNS      standing(…) (which purchase entries wait, which period claims each) · positionAt(…) (the standing read for a return period or a close) · adjust(rows, standing, period) (the return's re-tag, by account code, as settledOf subtracts)
 *           · holdBackAt(standing, end) (the close's set-off holds back what still waits) · claimsOfClose(standing, period) (the ids a close claims) · record(…) (the ONE writer: a books_change_log row per close) · summary(standing)
 * CALLED BY lib/books-period.js (taxReturn · closeFigures · gstClose) · tests/books-credit-waits.test.cjs
 * FLOW      the pack's returns.creditWaits (no member = this file does nothing) ──▶ claiming entries over the pack's tax-invoice threshold (books-evidence.flagOf, the ONE rule) ──▶ held date (review-mark.heldAmong since, files, rail)
 *           ──▶ the claims stored by each close (books-store.creditClaims) ──▶ the pack's claimIn ──▶ adjust the return's rows / hold back the close
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ NO LAW HERE: the threshold, the claim period and the time limit are the pack's (creditWaits.claimIn / lostBy, tax.taxInvoice); this file reads, carries and re-tags. A period read under a pack WITHOUT creditWaits is never touched.
 * ⚠️ A REVERSED PURCHASE KEEPS ITS PLACE (basclose-1224, living demo finding 3): the standing reads a purchase as it was posted, reversed or not. One that was never claimed (state 'taken_back') stays out of its own period, as it was when that
 *    period closed, and its reversal's lines leave the period the reversal is posted in (a credit in no return is not handed back). One that was claimed stays claimed there; its reversal reduces the period it is posted in.
 * ⚠️ ONE HOME for the claimed ids: a change-log row written by EVERY close (record). A closed period with NO such row is a legacy close: every entry posted in it counts as claimed there, as booked (never re-evaluated, never added back).
 */
const Evidence = require('./books-evidence');
const Store = require('./books-store');
const Review = require('./review-mark');
const storage = require('./storage');
const MoneyOps = require('./books-money-ops');
const CLAIM_LOG = { table: 'tax_close', field: 'credit_claimed' };
/** the version a close's claim row carries: from 2 on, a clearing journal was among what claims. A close written before claimed such a journal's credit with everything else and listed no id for it */
const CLAIMS_CLEARS = 2;
const MAX_CLAIMED = 5000; /* a close claims at most this many ids in one row; more is refused in words, never cut */
const TAX_INVOICE_ADOPTER = 'acc.tax_invoice';
const SHOWN = 50; /* waiting items a summary lists; `more` says how many are left */
/** the only entries this file reads: what claims input tax (books-evidence, the one definition) and the purchase returns against it (needInvoice · Evidence.returnedAgainst) */
const wanted = () => {
  const claims = Evidence.claimingRead();
  return { events: claims.events.concat('purchase_return'), refLike: claims.refLike };
};
const dayOf = (value) => (value == null ? null : require('./books-engines').ymd(value));
const isoDay = (stamp, zone) => (stamp ? require('./shop-clock').bizDay(stamp, zone) : null);

/** the pack's rule, or null: a pack (or a period's pinned version) without creditWaits is never touched */
const ruleOf = (pack) => (pack && pack.returns && pack.returns.creditWaits) || null;

/** the purchase as it was posted: the one threshold rule (flagOf) leaves a reversed entry alone for the Day book, while the standing must still know a reversed purchase needed its invoice, or a closed period reads it back in */
const asPosted = (head) => (head.reversed_by_id ? Object.assign({}, head, { reversed_by_id: null }) : head);
/** the day the purchase's reversal is posted on, or null when it is not reversed. A reversal read WITHOUT its day is a broken read, never a guess: any day put in its place would read the purchase into or out of a closed period */
function reversalDayOf(head) {
  if (!head.reversed_by_id) return null;
  const day = dayOf(head.reversed_on);
  if (!day) throw new Error('books-credit-waits: entry ' + head.entry_id + ' is reversed but its reversal carries no posting day; the return is not worked out from a guess.');
  return day;
}
/** a purchase reversed before any return claimed it: in no return, and its reversal hands nothing back */
const TAKEN_BACK = 'taken_back';
/** is the entry held out of the returns as at `end`: it still waits, or it was taken back by a reversal posted after `end` (until that day the ledger held its tax and no return did) */
const heldOutAt = (item, end) => item.state === 'waiting' || (item.state === TAKEN_BACK && item.reversed_on > end);

/** the entries that CLAIM input tax and need a tax invoice by the pack's own rule (flagOf with nothing held: the one threshold), grouped from raw lines */
function needInvoice(lines, ctx) {
  const byEntry = new Map();
  lines.forEach((line) => (byEntry.get(String(line.entry_id)) || byEntry.set(String(line.entry_id), []).get(String(line.entry_id))).push(line));
  const roles = Evidence.inputRoles(ctx.pack);
  const out = [];
  for (const [id, entryLines] of byEntry) {
    const head = entryLines[0];
    if (!Evidence.claiming(head) || !Evidence.flagOf(asPosted(head), entryLines, [], ctx, false, false)) continue;
    const taxMinor = MoneyOps.sumMinor(entryLines.filter((line) => roles.has(line.account_role)), ctx.cur, (line) => line.dr_minor);
    out.push({ id, entry: head, lines: entryLines, posting: dayOf(head.posting_date), reversed_on: reversalDayOf(head), tax_minor: taxMinor, chit: head.source_chit_id ? String(head.source_chit_id) : null });
  }
  return out;
}

/** the day-stamps a tax invoice was FIRST held as a file: the earliest upload on each chit and on each entry (upload time, not the invoice date) → { byChit: Map, byEntry: Map } of timestamps, in the caller's open handle */
async function firstFileDays(handle, chitIds, entryIds) {
  const byChit = new Map(), byEntry = new Map();
  if (chitIds.length) (await handle.query('SELECT chit_id, min(created_at) AS at FROM cb_attachment WHERE chit_id = ANY($1::uuid[]) AND message_id IS NULL GROUP BY chit_id', [chitIds])).rows.forEach((row) => byChit.set(String(row.chit_id), row.at));
  if (entryIds.length && (await storage.hasEntryColumns())) (await handle.query('SELECT entry_id, min(created_at) AS at FROM cb_attachment WHERE entry_id = ANY($1::uuid[]) GROUP BY entry_id', [entryIds])).rows.forEach((row) => byEntry.set(String(row.entry_id), row.at));
  return { byChit, byEntry };
}

/** the day each entry's tax invoice has been held since → Map(entry id → 'YYYY-MM-DD'): the earliest of its rail invoice (its posting day), a file on its chit or entry (upload day), the owner's clear-mark run start. An entry not in the Map is not held. */
async function heldDays(handle, items, ctx, zone) {
  const out = new Map();
  const note = (id, day) => day && (!out.has(id) || day < out.get(id)) && out.set(id, day);
  const chits = [...new Set(items.map((item) => item.chit).filter(Boolean))];
  const ids = items.map((item) => item.id);
  const rail = await Evidence.railInvoiceChits(handle, chits, ctx.pack);
  items.forEach((item) => item.chit && rail.has(item.chit) && note(item.id, item.posting));
  const files = await firstFileDays(handle, chits, ids);
  items.forEach((item) => {
    note(item.id, isoDay(files.byEntry.get(item.id), zone));
    note(item.id, item.chit ? isoDay(files.byChit.get(item.chit), zone) : null);
  });
  const since = new Map();
  await Review.heldAmong(handle, TAX_INVOICE_ADOPTER, ids, { sinceInto: since });
  since.forEach((at, id) => note(id, isoDay(at, zone)));
  return out;
}

/** the period that claims an entry: a booked entry stays in its own; else the close's stored claim; else the pack's claimIn once the invoice is held; null while it waits */
function claimerOf(item, facts) {
  if (item.as_booked) return item.own;
  if (facts.claimedBy.has(item.id)) return facts.claimedBy.get(item.id);
  return item.held ? facts.rule.claimIn({ posting: item.posting, held: item.held, periods: facts.open }) : null;
}

/** did this period's close claim the entry without listing it: it wrote no claim row (a legacy close), or the entry clears a suspense item and the row is older than CLAIMS_CLEARS */
const closedOver = (head, row) => !row || (row.v < CLAIMS_CLEARS && require('./books-suspense').parkOf(head.source_ref) !== null);
/** an entry counts as booked (never re-evaluated): outside every period of the table, outside the periods read under a rule, or in a closed period whose close claimed it without listing it */
const isBooked = (home, active, stored, head) => !home || !active.some((period) => period.key === home.key) || (home.closed && closedOver(head, stored.get(home.key)));
/** an unclaimed entry is lost once the pack's limit has passed, counted from the due day of the period it was first claimable in */
const isLost = (home, today, rule) => !!home && !!today && !!home.due && !!rule.lostBy({ due: home.due, on: today });

/** the day the tax invoice is held from, as far as a claim goes: an invoice first held on or after the day the purchase was reversed claims nothing (there is no purchase left to claim; a later file must not move the period that holds the reversal) */
const heldBeforeReversal = (heldDay, reversedOn) => (heldDay && reversedOn && heldDay >= reversedOn ? null : heldDay);
/**
 * The day an invoice is "held" is the day it was RECORDED (a mark, a file), and September is often written up in December. So while neither the purchase's own return period nor its reversal's is closed, a
 * recorded invoice counts whenever it was recorded: the credit is claimed in its own period and the reversal takes it back in its own. Once either return is fixed, heldBeforeReversal keeps it as it was.
 */
function heldFor(heldDay, reversedOn, home, periods) {
  const back = reversedOn ? periods.find((period) => period.start <= reversedOn && reversedOn <= period.end) : null;
  return (home && home.closed) || (back && back.closed) ? heldBeforeReversal(heldDay, reversedOn) : heldDay;
}
/** one entry's place: the return period holding its posting day, whether it counts as booked, the period that claims it, and its state (claimed · taken back by a reversal before any claim · lost past the pack's limit · waiting) */
function placeEntry(item, facts) {
  const { periods, active, stored, held, today } = facts;
  const home = periods.find((period) => period.start <= item.posting && item.posting <= period.end) || null;
  item.own = home ? home.key : null;
  item.held = heldFor(held.get(item.id) || null, item.reversed_on, home, periods);
  item.as_booked = isBooked(home, active, stored, item.entry);
  item.claimed_in = claimerOf(item, facts);
  const claimer = periods.find((period) => period.key === item.claimed_in);
  item.claimed_end = claimer ? claimer.end : null;
  item.claimed_start = claimer ? claimer.start : null;
  item.state = item.claimed_in ? 'claimed' : item.reversed_on ? TAKEN_BACK : isLost(home, today, facts.rule) ? 'lost' : 'waiting';
  return item;
}

/** the purchases' returns: what each purchase's own returns hand back (the books' own link), so what waits is net of them */
async function pairReturns(handle, entity, items, lines, roles, currency) {
  const handedBack = await Evidence.returnedAgainst(handle, entity, items.map((item) => ({ item: { entry_id: item.id }, lines: item.lines })), lines, roles, currency);
  const linesOf = new Map();
  items.forEach((item) => { item.input_roles = roles; });
  lines.forEach((line) => (linesOf.get(String(line.entry_id)) || linesOf.set(String(line.entry_id), []).get(String(line.entry_id))).push(line));
  items.forEach((item) => {
    const back = Math.min(item.tax_minor, handedBack.get(item.id) || 0);
    item.net_minor = MoneyOps.diffMinor(item.tax_minor, back, currency); /* what the purchase really holds at risk: its tax less the returns against it */
    item.pair = (handedBack.items.get(item.id) || []).map((ret) => ({ id: ret.entry_id, posting: dayOf((linesOf.get(ret.entry_id) || [{}])[0].posting_date), lines: linesOf.get(ret.entry_id) || [], taken: ret.minor, whole: ret.whole }));
  });
  return handedBack;
}
/** the refunds on account that name no bill, from suppliers that have a purchase waiting: { count, tax_minor } (a missing link is asked about, never read as nothing) */
function unlinkedAmong(handedBack, entries, cur) {
  const waitingParties = new Set(entries.filter((item) => item.state === 'waiting').map((item) => String((item.lines.find((line) => line.party_id) || {}).party_id)));
  const mine = (handedBack.unlinked || []).filter((ret) => waitingParties.has(ret.party_id));
  return { count: mine.length, tax_minor: MoneyOps.sumMinor(mine, cur, (ret) => ret.minor) };
}
/** how much of one return line the bill let the return take: the whole line when the return was taken whole, else its share (the rest stays in the return's own month) */
function shareOfLine(minor, ret, cur) {
  if (ret.taken == null || ret.taken >= ret.whole) return minor;
  return require('./money').allocate(require('./money').makeMinor(minor, cur), [ret.taken, MoneyOps.diffMinor(ret.whole, ret.taken, cur)])[0].amount_minor; /* the value type's own split: no cent lost between the part taken and the part that stays */
}

/** adds each waiting and lost entry to its bucket (count, tax net of its returns, and the listed items of the waiting bucket) */
function tally(out, cur) {
  out.entries.forEach((item) => {
    const bucket = item.state === 'waiting' ? out.waiting : item.state === 'lost' ? out.lost : null;
    if (!bucket) return;
    bucket.count += 1;
    bucket.tax_minor = MoneyOps.addMinor(bucket.tax_minor, item.net_minor, cur);
    if (bucket.items) bucket.items.push({ entry_id: item.id, tax_minor: item.net_minor, original_period: item.own });
  });
}

/** the Map of kept reads of a handle whose caller said so (withKeptReads); a handle with none keeps nothing. WHAT INVALIDATES IT: the end of `work` and nothing else (the Map is dropped in `finally`) */
const KEPT = new WeakMap();
/**
 * run `work` while `handle` keeps the books' lines its returns read: the cash view asks the return of every unclosed period in turn, each from the first period on, and each read was the whole book again (AU full-year shop: 14.4 s);
 * a return only reads, so taxReturn keeps them too (returns-speed-1217: the position was read three times a request). Only a read-only caller says so, and the keeping ends with `work`: a read after a write must see the write.
 */
async function withKeptReads(handle, work) {
  KEPT.set(handle, new Map());
  try {
    return await work();
  } finally {
    KEPT.delete(handle);
  }
}
/** the read under `key` once while the handle keeps reads (the kept answer is returned again); a handle that keeps nothing reads every time */
async function keptRead(handle, key, read) {
  const reads = KEPT.get(handle);
  if (!reads) return read();
  if (!reads.has(key)) reads.set(key, read());
  return reads.get(key);
}
/**
 * the entries' lines from `from` to `upTo`; while the handle keeps reads the widest read stays and a narrower one is cut from it by posting day (the statement orders by posting day, entry no, line no,
 * so the cut keeps the order: the same rows in the same order as a read of its own).
 */
async function linesUpTo(handle, entity, from, upTo) {
  const reads = KEPT.get(handle);
  const claims = wanted();
  if (!reads) return Store.entryLinesOfEvents(handle, entity, from, upTo, claims.events, claims.refLike);
  const key = String(entity) + '|' + from,
    kept = reads.get(key);
  if (kept && kept.upTo >= upTo) return kept.rows.filter((line) => dayOf(line.posting_date) <= upTo);
  const rows = await Store.entryLinesOfEvents(handle, entity, from, upTo, claims.events, claims.refLike);
  reads.set(key, { upTo, rows });
  return rows;
}

/**
 * standing(handle, entity, o) → null (no creditWaits) or { entries: [{ id, posting, own, tax_minor, net_minor, lines, held, claimed_in, claimed_end, as_booked, state }], waiting: { count, tax_minor, items }, lost }
 *   o = { pack, cur, zone, today, periods: [{ key, start, end, closed, due? }], packAt(start) → pack, upTo }
 * state: 'claimed' (claimed_in = the period key) · 'waiting' · 'lost' (past the pack's time limit). The first non-reversed close holding an id claims it (Store.creditClaims is oldest first).
 */
async function standing(handle, entity, options) {
  const rule = ruleOf(options.pack);
  const active = rule ? options.periods.filter((period) => ruleOf(options.packAt(period.start))) : [];
  if (!active.length) return null;
  const lines = await linesUpTo(handle, entity, active.map((period) => period.start).sort()[0], options.upTo);
  const items = needInvoice(lines, { pack: options.pack, cur: options.cur });
  const stored = await Store.creditClaims(handle, entity); /* Map(period key → Set(ids)) of the closes that wrote a row, oldest first */
  const claimedBy = new Map();
  for (const [key, ids] of stored) ids.forEach((id) => claimedBy.has(id) || claimedBy.set(id, key));
  const handedBack = await pairReturns(handle, entity, items, lines, Evidence.inputRoles(options.pack), options.cur);
  const held = await heldDays(handle, items.filter((item) => !claimedBy.has(item.id)), { pack: options.pack }, options.zone);
  const facts = { rule, periods: options.periods, active, stored, claimedBy, held, open: options.periods.filter((period) => !period.closed), today: options.today };
  const out = { currency: options.cur, entries: items.map((item) => placeEntry(item, facts)), waiting: { count: 0, tax_minor: 0, items: [] }, lost: { count: 0, tax_minor: 0 } };
  tally(out, options.cur);
  out.unlinked = unlinkedAmong(handedBack, out.entries, options.cur);
  return out;
}

/**
 * positionAt(handle, entity, shop, pack, span, periodList?, asOf?) → the standing for the return period `span`, read under the pack in force on its first day; null when that pack has no creditWaits.
 * The period table is the books' own (returnStatesFor) unless the caller already holds it; each period's due day comes from the pack's period table (books-period.periodsOfYear, the reader lib/return-overdue asks).
 */
async function positionAt(handle, entity, shop, pack, span, periodList, asOf) {
  if (!ruleOf(pack)) return null;
  const Period = require('./books-period'), Books = require('./books'), Engines = require('./books-engines');
  const form = pack.returns.id;
  const dueOf = (item) => {
    const fiscalYear = Engines.packs().fiscalYearOf(item.start, pack);
    for (const frequency of ['quarterly', 'monthly']) {
      const table = Period.periodsOfYear(pack, fiscalYear, frequency); /* FIN-174: the one period table (books-period.periodsOfYear) */
      const found = table.ok && table.periods.find((row) => row.period === item.period);
      if (found) return found.due || null;
    }
    return null;
  };
  const states = periodList ? null : await Period.returnStatesFor(handle, entity, shop, await Store.periods(handle, entity, null));
  const list = periodList || [].concat(...Array.from(states.values()).map((year) => year.periods));
  return standing(handle, entity, {
    pack, cur: Books.curOf(shop), zone: require('./books-hooks').zoneOf(shop), today: asOf || require('./shop-clock').today(shop), upTo: span.end, packAt: (start) => Books.packOf(shop, start),
    periods: list.map((item) => ({ key: item.key || form + ':' + item.period, start: item.start, end: item.end, closed: !!item.closed, due: item.due || dueOf(item) }))
  });
}

/**
 * THE ONE credit-wait step on a return's rows, run by the return and by the Ledger page's reading of it: the standing at `read.end`, told to the cash engine when the shop is on cash, and the rows re-tagged
 * in place for each return period in `read.spans`. read = { handle, entity, shop, pack, end, periods?, asOfDay?, spans: [{ period, start, end }] } → the standing (null for a pack with no rule).
 */
async function onRows(rows, basis, read) {
  const { pack } = read, first = read.spans[0];
  const position = await positionAt(read.handle, read.entity, read.shop, pack, { end: read.end }, read.periods, read.asOfDay);
  if (basis.opts) { /* cash: the bills are placed by the engine from their payments, told what waits */
    const rule = pack.returns && pack.returns.basis, cash = !rule || rule.basisOn(basis.opts.cash.timeline, first.start) === 'cash';
    applyToCash(position, basis.opts.cash, cash ? { cashFrom: require('./books-return-tax-basis').cashStretchStart(basis.opts.cash.timeline, first.start) } : { transition: true, period: first.key || pack.returns.id + ':' + first.period });
  }
  read.spans.forEach((span) => adjust(rows, position, { key: pack.returns.id + ':' + span.period, start: span.start, end: span.end }, { pack }));
  return position;
}

/** the account-code row of a return's rows for a line (the capital split keeps two rows on one code: by `for`) */
function rowFor(rows, line, capitalRoles) {
  const same = rows.filter((row) => String(row.code) === String(line.code));
  if (same.length < 2) return same[0] || null;
  const want = capitalRoles.has(line.account_role) ? 'capital' : 'non_capital';
  return same.find((row) => row.for === want) || same[0];
}

/** a taken-back purchase the standing places itself: never a cash bill (the engine holds a reversed document; applyToCash) */
const takenBackHere = (item, steps) => item.state === TAKEN_BACK && !steps.isCashBill(item);
/** what leaves the period WITH a purchase no return holds: the returns paired with it, and its own reversal when that is posted inside the period */
function leaveWithPair(item, period, steps) {
  const takenBack = takenBackHere(item, steps);
  if (item.state === 'waiting' || takenBack) steps.neutralise(item);
  if (takenBack && period.start <= item.reversed_on && item.reversed_on <= period.end) steps.takeBack(item);
}
/** the purchase itself: it leaves its own period when another (or none) claims it, showing at the waiting role while it is held out as at the period's end; it arrives in the period that claims it */
function placeInPeriod(item, period, steps) {
  const own = item.own === period.key, claimedHere = item.claimed_in === period.key, cashBill = steps.isCashBill(item);
  if (own === claimedHere) return; /* claimed where it was posted, or neither posted nor claimed here */
  if (!cashBill) steps.move(item, own ? -1 : +1);
  if (own && heldOutAt(item, period.end)) steps.waitingRow(item); /* a cash bill too: its waiting row stays in a closed period until the day its reversal is posted */
}
/** does a purchase line move with its credit: a tax line always, a base line unless it is a 0% line (that one stays in its own period) */
const movesWithCredit = (line, roles) => roles.has(line.account_role) || line.tax_rate == null || Number(line.tax_rate) !== 0;

/**
 * adjust(rows, position, period, ctx) — re-tags the return's ledger rows IN PLACE: entries posted in `period` that are not claimed in it leave (their taxable base and tax lines; the tax moves to the waiting role),
 * entries posted earlier and claimed in it come in. Only Dr lines on a tax code move (a 0% line stays). A row that does not exist yet is made. → the rows.
 */
function adjust(rows, position, period, ctx) {
  if (!position) return rows;
  const rule = ruleOf(ctx.pack), roles = Evidence.inputRoles(ctx.pack), capital = new Set((ctx.pack.asset_classes || []).map((item) => item.cost_role));
  const move = (item, sign) => item.lines.forEach((line) => {
    const minor = Number(line.dr_minor || 0);
    if (!(minor > 0) || !movesWithCredit(line, roles)) return;
    let row = rowFor(rows, line, capital);
    if (!row) rows.push((row = { code: String(line.code), role: line.account_role, name: line.account_name || null, dr_minor: 0, cr_minor: 0 }));
    row.dr_minor = sign > 0 ? MoneyOps.addMinor(row.dr_minor, minor, ctx.pack.currency) : MoneyOps.diffMinor(row.dr_minor, minor, ctx.pack.currency);
  });
  /* a return against a WAITING purchase leaves with it (both net to zero): its credit lines inside this period come back out of the rows; against a claimed purchase it stays and reduces the box in its own period */
  const neutralise = (item) => (item.pair || []).forEach((ret) => ret.lines.forEach((line) => {
    const minor = shareOfLine(Number(line.cr_minor || 0), ret, position.currency);
    if (!(minor > 0) || !ret.posting || ret.posting < period.start || ret.posting > period.end || (line.tax_rate != null && Number(line.tax_rate) === 0 && !roles.has(line.account_role))) return;
    const row = rowFor(rows, line, capital);
    if (row) row.cr_minor = MoneyOps.diffMinor(row.cr_minor, minor, ctx.pack.currency);
  }));
  const waitingRow = (item) => {
    const taxLine = item.lines.find((line) => roles.has(line.account_role) && Number(line.dr_minor) > 0);
    const held = item.net_minor == null ? item.tax_minor : item.net_minor;
    if (taxLine && held > 0) rows.push({ code: String(taxLine.code), role: rule.waiting_role, name: 'Credit waiting for a tax invoice', dr_minor: held, cr_minor: 0 });
  };
  const isDocument = (item) => !!(position.document_entries && position.document_entries.has(item.id)); /* a cash document is placed by the engine from its payments (applyToCash): never moved here too */
  /* the reversal of a purchase NO return claimed leaves the period it is posted in (the purchase's own lines, swapped: books.writeReversal): the pair is in no return, so a closed period keeps its figures and the open one hands back nothing */
  const takeBack = (item) => item.lines.forEach((line) => {
    const minor = Number(line.dr_minor || 0);
    if (!(minor > 0) || !movesWithCredit(line, roles)) return;
    const row = rowFor(rows, line, capital);
    if (row && Number(row.cr_minor || 0) >= minor) row.cr_minor = MoneyOps.diffMinor(row.cr_minor, minor, ctx.pack.currency);
    else require('./logger').warn('credit_waits.reversal_not_in_rows', { entry_id: item.id, code: String(line.code), period: period.key }); /* the reversal's credit is not in this period's rows: nothing is taken out (a row is never driven below zero), and the mismatch is logged */
  });
  const steps = { move, neutralise, takeBack, waitingRow, isCashBill: isDocument };
  position.entries.forEach((item) => {
    leaveWithPair(item, period, steps);
    placeInPeriod(item, period, steps);
  });
  return rows;
}

/** FW-01: is the entry claimed in a period that starts AFTER `end`? A credit claimed in the period that already holds `end` is not later (the BAS of that period claims it); no start (older fixtures) reads the end */
function claimsLaterThan(item, end) {
  return item.claimed_start ? item.claimed_start > end : !!item.claimed_end && item.claimed_end > end;
}
/** what the close's set-off must hold back at `end`: the tax of entries posted by then that still wait, were taken back by a reversal posted after `end`, or are claimed in a LATER period (the ledger keeps it; the return's input-tax box leaves it out) → minor */
function holdBackAt(position, end) {
  if (!position) return 0;
  const held = position.entries.filter((item) => !(position.document_entries && position.document_entries.has(item.id)) && item.posting <= end && (heldOutAt(item, end) || (!item.as_booked && claimsLaterThan(item, end))));
  return MoneyOps.sumMinor(held, position.currency, (item) => (heldOutAt(item, end) && item.net_minor != null ? item.net_minor : item.tax_minor));
}

/** the tax of every purchase posted by `end` that still waits for its tax invoice (or waited until a reversal posted after `end` took it back), documents (bills) too, at its net of returns (the bridge's cash-basis line; holdBackAt leaves documents out because the engine places them) → minor */
function waitingAt(position, end) {
  if (!position) return 0;
  return MoneyOps.sumMinor(position.entries.filter((item) => item.posting <= end && heldOutAt(item, end)), position.currency, (item) => (item.net_minor == null ? item.tax_minor : item.net_minor));
}

/**
 * applyToCash(position, inputs) — CASH basis: the engine places a bill by its payments, so the host tells it what the position says (the ONE finder, never a second rule). Changes `inputs` in place and marks position.document_entries.
 *  · `at` = { transition: true, period: key } for the first accrual month after a cash stretch (the engine's transition reading); { cashFrom } = the day this cash stretch began: a bill dated before it is left to the accrual reading.
 *  · a bill still waiting for its tax invoice that has a payment: held 'credit_wait' (the engine leaves it out and lists it); never over another hold the bill already has (unallocated, credit note...). An unpaid bill needs no flag: the engine counts nothing for it.
 *  · a bill claimed in a period other than its own (the invoice came later): a payment dated before the claim period's first day counts on that day, so only what is paid counts, in the period that claims it; a closed period read again sees it unpaid, as it was.
 *  · a bill that counts as booked (outside every period, or a legacy close) is never touched; nor is a bill taken back by a reversal (the engine holds a reversed document itself).
 */
function applyToCash(position, inputs, at) {
  if (!position || !inputs || !inputs.entry_of) return;
  const byEntry = new Map(position.entries.map((item) => [item.id, item]));
  const allocsOf = new Map();
  (inputs.allocations || []).forEach((row) => (allocsOf.get(row.doc) || allocsOf.set(row.doc, []).get(row.doc)).push(row));
  const transition = !!(at && at.transition); /* the first accrual month after a cash stretch: the engine adds only what cash left unattributed of the cash stretch's bills; a bill posted in this month is plain accrual */
  position.document_entries = new Set();
  (inputs.documents || []).forEach((doc) => {
    const item = byEntry.get(inputs.entry_of[doc.ref]);
    noteGoneWithIt(item, doc);
    if (!item || (transition && item.own === at.period) || (at && at.cashFrom && accrualDayOf(doc, allocsOf.get(doc.ref)) < at.cashFrom)) return; /* a bill dated before this cash stretch was attributed on accrual: the engine leaves it alone, so the accrual reading (move on claim) places it */
    position.document_entries.add(item.id);
    if (!item.as_booked && item.state !== TAKEN_BACK) tellEngine(item, doc, allocsOf.get(doc.ref) || [], transition); /* a reversed bill is held by the engine itself (books-cash-docs: doc.reversed); the standing tells it nothing more */
  });
}
/** what neutralise takes of a WAITING purchase's paired notes has already left the rows: the engine does not get those lines to take out a second time (they came back as credit never claimed). A 0% line neutralise leaves stays for the engine: it leaves with the bill the engine holds */
function noteGoneWithIt(item, doc) {
  if (!item || item.state !== 'waiting') return;
  const paired = new Set((item.pair || []).map((ret) => String(ret.id)));
  (doc.notes || []).forEach((note) => { if (paired.has(note.entry)) note.posted = note.posted.filter((line) => !movesWithCredit({ account_role: line.role, tax_rate: line.tax_rate }, item.input_roles)); });
}
/** the first day any part of the document counts on accrual: the earlier of its invoice day and its first payment, the engine's own test (reg-au-v106 accrualDay_, s 29-5(1)); the host skips exactly what the engine skips */
function accrualDayOf(doc, paid) {
  const days = (paid || []).map((row) => dayOf(row.on)).filter(Boolean);
  days.push(dayOf(doc.date));
  return days.filter(Boolean).sort()[0] || '';
}
/** one cash bill's facts for the engine: paid days move to the claim period's first day, or a waiting bill is held (in the transition month an UNPAID waiting bill too: else the engine adds its whole GST there and the invoice claims it again later) */
function tellEngine(item, doc, paid, transition) {
  if (item.claimed_in) {
    if (item.claimed_in !== item.own) paid.forEach((row) => { if (row.on < item.claimed_start) row.on = item.claimed_start; });
  } else if ((paid.length || transition) && !doc.held) doc.held = 'credit_wait';
}

/**
 * documentReturnsAt(position, end) — the input tax the supplier's own returns already took back from the WAITING cash documents by `end` (tax less net, as the BAS neutralises it) → minor.
 * The close's unattributed GST holds a waiting document's WHOLE tax, while the ledger holds only what is left after the return: the difference is given back so the set-off holds exactly what the ledger holds.
 */
function documentReturnsAt(position, end) {
  if (!position || !position.document_entries) return 0;
  const waiting = position.entries.filter((item) => position.document_entries.has(item.id) && item.state === 'waiting' && item.posting <= end);
  return MoneyOps.sumMinor(waiting, position.currency, (item) => MoneyOps.diffMinor(item.tax_minor, item.net_minor == null ? item.tax_minor : item.net_minor, position.currency));
}

/** the ids this close claims: entries claimed in `period` that no earlier close holds (an as-booked entry is not listed: it needs no record) */
const claimsOfClose = (position, period) => (position ? position.entries.filter((item) => item.claimed_in === period.key && item.state === 'claimed' && !item.as_booked).map((item) => item.id) : []);

/** every purchase id the standing rows of the OTHER periods list → Map(id → that period's key); a reversed close's row is not standing (books-store creditClaims) */
function listedElsewhere(stored, periodKey) {
  const out = new Map();
  stored.forEach((ids, key) => { if (key !== periodKey) ids.forEach((id) => out.set(id, key)); });
  return out;
}
/** THE LAST CHECK, in the close's own transaction and under its lock (books-store.lockTaxHeads: one close of a shop at a time): no purchase is listed by two closes that stand. A refusal rolls the whole close back */
async function refuseSecondClaim(handle, entity, periodKey, ids, position) {
  const held = listedElsewhere(await Store.creditClaims(handle, entity), periodKey), twice = ids.find((id) => held.has(String(id)));
  if (!twice) return;
  const entry = ((position && position.entries) || []).find((item) => String(item.id) === String(twice)),
    named = entry && entry.entry.entry_no ? 'purchase ' + entry.entry.entry_no : 'one of the purchases';
  throw Object.assign(new Error('Nothing was closed. The tax of ' + named + ' is already claimed in the ' + String(held.get(String(twice))).split(':').pop() + ' return, so this close would claim it twice. Ask your tax agent which return it belongs on.'), { code: 'CREDIT_CLAIMED_TWICE', refused: true });
}

/** the ONE writer: a books_change_log row per close, even with no ids (so a close under creditWaits is never read as legacy). One row per close source_ref; a repeat writes nothing. */
async function record(handle, entity, by, sourceRef, periodKey, ids, position) {
  if (ids.length > MAX_CLAIMED) throw Object.assign(new Error('This close claims more than ' + MAX_CLAIMED + ' purchases at once; close an earlier period first.'), { code: 'CREDIT_CLAIMS_TOO_MANY', refused: true });
  if ((await Store.markedRows(handle, entity, CLAIM_LOG.table, CLAIM_LOG.field, [sourceRef])).length) return;
  await refuseSecondClaim(handle, entity, periodKey, ids, position);
  await Store.logChange(handle, entity, { by, table_name: CLAIM_LOG.table, row_id: sourceRef, field: CLAIM_LOG.field, old: 'open', new: JSON.stringify({ v: CLAIMS_CLEARS, period: periodKey, n: ids.length, ids }) });
}

/** the claim row of a period closed again: always the current version, under the first close's source_ref; books-store creditClaims takes the newest */
async function writeAgainRow(handle, entity, by, sourceRef, periodKey, ids, position) {
  await refuseSecondClaim(handle, entity, periodKey, ids, position);
  if (ids.length > MAX_CLAIMED) throw Object.assign(new Error('The earlier close of this period claimed more than ' + MAX_CLAIMED + ' purchases, so it cannot be closed a second time here. Nothing was changed. Ask your tax agent how to correct the return.'), { code: 'CREDIT_CLAIMS_TOO_MANY', refused: true });
  await Store.logChange(handle, entity, { by, table_name: CLAIM_LOG.table, row_id: sourceRef, field: CLAIM_LOG.field, old: 'closed', new: JSON.stringify({ v: CLAIMS_CLEARS, period: periodKey, n: ids.length, ids }) });
}

/**
 * claimsBeforeAgain: run BEFORE a period closed again reads its figures (ACC-656). Where the period's claim row is missing or older than CLAIMS_CLEARS, one current row is written: the earlier ids plus the entries of this period its close
 * claimed without listing them (closedOver), as recorded up to the CUT-OFF = the newest close of this or ANY LATER period (a later set-off may have used their tax). Entries recorded after it follow the normal rule. A current row stays.
 */
async function claimsBeforeAgain(handle, entity, shop, pack, span, by, sourceRef) {
  if (!ruleOf(pack)) return;
  const stored = (await Store.creditClaims(handle, entity)).get(span.key);
  if (stored && stored.v >= CLAIMS_CLEARS) return;
  const Period = require('./books-period'),
    states = await Period.returnStatesFor(handle, entity, shop, await Store.periods(handle, entity, null)),
    keyOf = (item) => item.key || pack.returns.id + ':' + item.period,
    periods = [].concat(...Array.from(states.values()).map((year) => year.periods)).map((item) => Object.assign({}, item, { key: keyOf(item) })),
    later = periods.filter((item) => item.end >= span.end).map((item) => 'gstclose:' + item.key),
    cutOff = await require('./books-store-again').lastCloseAt(handle, entity, [sourceRef].concat(later)),
    position = await positionAt(handle, entity, shop, pack, { end: span.end }, periods);
  if (!position) return; /* no period of the table waits for a tax invoice: nothing is claimed by id */
  const claimedThen = (item) => item.posting >= span.start && item.posting <= span.end && closedOver(item.entry, stored) && !!cutOff && new Date(item.entry.created_at) <= new Date(cutOff);
  const elsewhere = listedElsewhere(await Store.creditClaims(handle, entity), span.key); /* one another close already lists is that close's, not listed again: an old close is never refused for it */
  const ids = Array.from(new Set(Array.from(stored || []).concat(position.entries.filter(claimedThen).map((item) => String(item.id)).filter((id) => !elsewhere.has(id)))));
  await writeAgainRow(handle, entity, by, sourceRef, span.key, ids, position);
}

/** a period closed again: the earlier ids and the newly claimed ones, so nothing is claimed a second time later */
async function recordAgain(handle, entity, by, sourceRef, periodKey, position) {
  if (!position) return;
  const earlier = (await Store.creditClaims(handle, entity)).get(periodKey);
  await writeAgainRow(handle, entity, by, sourceRef, periodKey, Array.from(new Set(Array.from(earlier || []).concat(claimsOfClose(position, { key: periodKey }).map(String)))), position);
}

/** the answer's `credit_waiting`: what waits NOW, cumulative (never summed per period), with its currency and the original period of each entry; `more` = the waiting entries not listed; null when the pack has no rule */
/** THE ONE sentence for the credit that waits on a tax invoice: the return page, the balance sheet and How we are doing all say this one; null when nothing waits */
function waitingWords(waiting, currency) {
  if (!waiting || !waiting.count) return null;
  return require('./money-words').moneyWords(waiting.tax_minor, currency) + ' of tax credit waits for the tax invoice' + (waiting.count === 1 ? ' of 1 purchase' : 's of ' + waiting.count + ' purchases') + '. The return counts it once you hold ' + (waiting.count === 1 ? 'it.' : 'them.');
}
/** that sentence for a shop at a day, for a page that reads no return: null when nothing waits or the pack has no rule */
async function waitingWordsAt(handle, entity, shop, pack, asOfDay, currency) {
  const position = await positionAt(handle, entity, shop, pack, { end: asOfDay });
  return position ? waitingWords(position.waiting, currency) : null;
}
function summary(position, currency) {
  if (!position) return null;
  const listed = position.waiting.items.slice(0, SHOWN);
  return { words: waitingWords(position.waiting, currency), count: position.waiting.count, tax_minor: position.waiting.tax_minor, currency, items: listed, more: Math.max(0, position.waiting.count - listed.length), unlinked_refunds: Object.assign({ currency }, position.unlinked), lost: Object.assign({ currency }, position.lost) };
}

/** how much of a head's input tax the close's set-off must hold back: the caller's `holdBack` option read per head (0 when none) */
const holdOf = (opt, head) => Number((opt && opt.holdBack && opt.holdBack[head]) || 0);
/** the close's hold-back option for one head: { head: minor } when a standing exists, else null (a pack with no rule holds nothing back) */
const holdBackFor = (position, head, end) => (position ? { [head]: holdBackAt(position, end) } : null);
/** the close writes its claims row when a standing exists: the ids this period claims, one change-log row (record); nothing for a pack with no rule */
async function recordClose(handle, entity, by, sourceRef, periodKey, position) {
  if (position) await record(handle, entity, by, sourceRef, periodKey, claimsOfClose(position, { key: periodKey }), position);
}
/** the return answer's extra key: { credit_waiting } for a pack with the rule, {} otherwise (so the key is omitted, never null) */
/** the plain line when refunds on account name no bill while a purchase of that supplier waits (the BAS does not guess a bill); null when there is none */
function unlinkedNote(position, currency) {
  const found = position && position.unlinked;
  if (!found || !found.count) return null;
  const amount = require('./money-words').moneyWords(found.tax_minor, currency);
  return found.count === 1
    ? '1 refund of ' + amount + ' from a supplier with a waiting purchase names no bill; the return does not know if it belongs there.'
    : found.count + ' refunds of ' + amount + ' in all, from suppliers with a waiting purchase, name no bill; the return does not know if they belong there.';
}
const answerKey = (position, currency) => (position ? { credit_waiting: summary(position, currency) } : {});

module.exports = { onRows, unlinkedNote, documentReturnsAt, applyToCash, withKeptReads, keptRead, linesUpTo, holdOf, holdBackFor, recordClose, recordAgain, claimsBeforeAgain, answerKey, waitingWords, waitingWordsAt, ruleOf, standing, positionAt, adjust, holdBackAt, waitingAt, claimsOfClose, record, summary, needInvoice, placeEntry, CLAIM_LOG, MAX_CLAIMED };
