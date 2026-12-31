'use strict';
// books-suspense.js — what is parked in Suspense (2900): the ONE reader of its items, the clearing and park rules, and the caveat words a sign-off carries
// OWNER     cb-finance
// RISK      money
// OWNS      itemsAsAt (open / partly cleared / cleared, aged) · caveatOf (+ brought_forward) · clearCheck · prepareClear · guardPark · caveatOf
// FLOW      journal_line on the suspense ledgers (as at a day) → rowsOf → itemsOf (a clear or a reversal links to its park) → caveatOf | clearCheck
// CALLED BY routes/books.js (GET /suspense/items · POST /entries · POST /bank/statements · GET /bank/log) · lib/books-manual.js (the park guard)
// CARD      16-finance/README
// MR        better: no second ledger and no new table; a park is an ordinary dated entry and a clear an ordinary journal whose source_ref names the park
/**
 * The owner (29 Nov 2026): an unexplained bank line is PARKED in Suspense on its own date (Dr bank / Cr suspense, or the reverse), never guessed into a real account; clearing is an ordinary dated journal.
 * Year close stays blocked by lib/ledger.js (SUSPENSE_NOT_NIL) — the ONE enforcer; each clear is linked to its park, so a nil net with an item still open cannot happen.
 * ⚠️ The server keeps statement FILES, not lines (they are parsed on the device): "park only from a real line" is held by the client_ref form (bank:<fingerprint>-<n>) alone: the server cannot check the amount against a line; a server-side line lookup is a P2 backlog item (same limit as SRC-1).
 */
const ROLE = 'suspense';
const CLEAR_REF = /^(?:manual:)?suspense-clear:([^:]+):(.+)$/;
const CLEAR_LIKE = 'manual:suspense-clear:%'; /* the same mark as SQL reads it */
const { bankLineOf, bankRefIn, sourceRefOf } = require('./bank-source-ref'); /* the ONE reader of "this came from a bank line" (SRC-1) */
const MoneyOps = require('./books-money-ops'); /* the ONE sums/differences over minor units (the engine's operators) */
const { CASH_ROLES } = require('./cash-roles'); /* the ONE list of the cash roles (cash · bank · upi · card) */
const BLOCKED_TARGET_ROLES = [ROLE].concat(CASH_ROLES);
const DAY_MS = 86400000;
const LATEST_DAY = '9999-12-31'; /* "all postings": a clear's room is judged over everything posted, not as at its own date */

/** the source_ref a clearing journal carries → its park's entry_no, or null */
const parkOf = (sourceRef) => {
  const found = CLEAR_REF.exec(String(sourceRef || ''));
  return found ? found[1] : null;
};
/** the client_ref a clearing journal is posted with (the writer prefixes manual:) */
const clearRefOf = (parkNo, ref) => 'suspense-clear:' + parkNo + ':' + String(ref || '1');
/** is this client_ref a statement line's own (bank:<fingerprint>-<n>)? */
const isBankLineRef = (ref) => !!bankLineOf(sourceRefOf('manual', String(ref || '')));

/** the suspense-role ledgers of a chart (a group is no ledger) */
const suspenseLedgers = (chart) => (chart || []).filter((item) => item.role === ROLE && !item.is_group);

/** the day count between two YYYY-MM-DD days */
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);

/** rows grouped under the park each settles → Map park entry_no → [rows] (a clear names its park in its source_ref, a reversal the entry it reverses; a clear of a reversed clear reaches the park through the chain) */
function groupByPark(rows) {
  const byNo = new Map(rows.map((row) => [row.entry_no, row]));
  /** the entry_no of the park a row settles (itself when it settles none) */
  const rootNo = (row, seen) => {
    const via = parkOf(row.source_ref) || row.reverses_no;
    if (!via || seen.has(row.entry_no) || !byNo.has(via)) return row.entry_no;
    return rootNo(byNo.get(via), seen.add(row.entry_no));
  };
  const groups = new Map();
  rows.forEach((row) => {
    const root = rootNo(row, new Set());
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(row);
  });
  return groups;
}
/** the statement line a park came from (bank:<fingerprint>-<n>), else its source_ref without the door's prefix, else null */
function lineOf(sourceRef) {
  return bankRefIn(sourceRef) || String(sourceRef || '').replace(/^(?:manual|ev:[a-z_]+):/, '').replace(/^contra:/, '') || null;
}
/** open (one row), partly cleared (settled by more rows, something left) or cleared (nothing left) */
function stateOf(netMinor, rowCount) {
  if (netMinor === 0) return 'cleared';
  return rowCount > 1 ? 'partly_cleared' : 'open';
}
/** one park and every row that settles it → its item: amounts, state and age */
function itemOf(park, members, asAt, currency) {
  const signed = Number(park.signed_minor),
    netMinor = MoneyOps.sumMinor(members, currency, (row) => Number(row.signed_minor)),
    cleared = MoneyOps.isZeroMinor(netMinor) ? Math.abs(signed) : Math.max(0, MoneyOps.diffMinor(Math.abs(signed), Math.abs(netMinor), currency));
  return {
    ref: park.entry_no,
    entry_no: park.entry_no,
    date: park.posting_date,
    side: signed >= 0 ? 'cr' : 'dr',
    amount_minor: Math.abs(signed),
    cleared_minor: cleared,
    open_minor: Math.abs(netMinor),
    net_minor: netMinor,
    state: stateOf(netMinor, members.length),
    line: lineOf(park.source_ref),
    days_open: netMinor === 0 ? 0 : Math.max(0, daysBetween(park.posting_date, asAt)),
    narration: park.narration || null,
    accounts: park.other_accounts || []
  };
}
/** rows { entry_no, posting_date, source_ref, reverses_no, signed_minor (credit minus debit on the suspense ledgers), narration, other_accounts } oldest first → { items, count (items with something open), total_minor (signed; always equals the ledger balance: the guard), oldest }. A link with no park in the rows is an item of its own. */
function itemsOf(rows, asAt, currency) {
  const byNo = new Map(rows.map((row) => [row.entry_no, row])), items = [];
  groupByPark(rows).forEach((members, root) => items.push(itemOf(byNo.get(root), members, asAt, currency)));
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.entry_no < b.entry_no ? -1 : 1));
  const live = items.filter((item) => item.open_minor !== 0);
  return { items, count: live.length, total_minor: MoneyOps.sumMinor(items, currency, (item) => item.net_minor), oldest: live.length ? live[0].date : null, currency };
}

/** the posted rows on the suspense ledgers up to a day (the ONE read): [{ entry_no, posting_date, source_ref, reverses_no, narration, signed_minor }] oldest first */
async function rowsOf(handle, entity, chart, asAt) {
  const ids = suspenseLedgers(chart).map((item) => item.account_id);
  if (!ids.length) return [];
  const found = await handle.query(
    `SELECT h.entry_no, h.posting_date::text AS posting_date, h.source_ref, h.narration, r.entry_no AS reverses_no, SUM(l.cr_minor - l.dr_minor)::bigint AS signed_minor,
            (SELECT array_agg(DISTINCT o.account_id::text) FROM journal_line o WHERE o.entity_id = h.entity_id AND o.entry_id = h.entry_id AND o.account_id <> ALL($2::uuid[])) AS other_accounts
       FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id
       LEFT JOIN journal_entry r ON r.entity_id = h.entity_id AND r.entry_id = h.reverses_entry_id
      WHERE l.entity_id = $1 AND l.account_id = ANY($2::uuid[]) AND h.posting_date <= $3::date
      GROUP BY h.entry_id, h.entry_no, h.posting_date, h.source_ref, h.narration, r.entry_no HAVING SUM(l.cr_minor - l.dr_minor) <> 0
      ORDER BY h.posting_date, h.entry_no`,
    [entity, ids, asAt]
  );
  return found.rows.map((row) => Object.assign({}, row, { signed_minor: Number(row.signed_minor) }));
}

/** the items as at a day, and the 2900 balance read the other way (the sum of the rows) so a caller can see they agree: { ...itemsOf, balance_minor, balanced } */
async function itemsAsAt(handle, entity, chart, asAt, currency) {
  const rows = await rowsOf(handle, entity, chart, asAt),
    out = itemsOf(rows, asAt, currency),
    balance = MoneyOps.sumMinor(rows, currency, (row) => row.signed_minor);
  return Object.assign(out, { as_at: asAt, balance_minor: balance, balanced: MoneyOps.isZeroMinor(MoneyOps.diffMinor(balance, out.total_minor, currency)) });
}

/**
 * the caveat a sign-off carries (null when nothing of THIS bank account is parked): the items open as at the period end that were parked from this account's lines (a park's other leg is the bank ledger), in the owner's words.
 * `money` is the one api money formatter (lib/money-words); `accountId` the signed account (absent = the whole shop). The shop-wide total rides as context: shop_total_minor, shop_count.
 */
function caveatOf(answer, money, accountId, labels) {
  if (!answer || !answer.count) return null;
  const live = answer.items.filter((item) => item.open_minor !== 0 && (!accountId || (item.accounts || []).includes(String(accountId))));
  if (!live.length) return null;
  const netMinor = MoneyOps.sumMinor(live, answer.currency, (item) => item.net_minor);
  return {
    items: live.map((item) => ({ ref: item.line || item.entry_no, entry_no: item.entry_no, date: item.date, amount_minor: item.open_minor, side: item.side, line: item.line, days_open: item.days_open })),
    count: live.length,
    total_minor: netMinor,
    oldest: live[0].date,
    brought_forward: broughtForward(live, answer),
    shop_total_minor: answer.total_minor,
    shop_count: answer.count,
    words: caveatWords(live, netMinor, answer, money, labels)
  };
}
/**
 * what is carried in from the months BEFORE the month of the as-at day: [{ month: 'YYYY-MM', amount_minor (the month's open net, never negative), side: 'cr'|'dr' }] oldest first, a month that nets to nil left out; null when nothing is carried (never []; the page draws nothing for null).
 * The ONE place this is worked out (the page used to add the items itself). Sums item.net_minor (open items only, credit minus debit), so a part-cleared park carries what is left.
 */
function broughtForward(live, answer) {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(answer.as_at || '')) ? String(answer.as_at).slice(0, 8) + '01' : null;
  if (!from) return null;
  const months = new Map();
  live.filter((item) => item.date < from).forEach((item) => { const ym = item.date.slice(0, 7); (months.get(ym) || months.set(ym, []).get(ym)).push(item); });
  const out = [...months.keys()].sort().map((ym) => ({ ym, net: MoneyOps.sumMinor(months.get(ym), answer.currency, (item) => item.net_minor) })).filter((m) => m.net !== 0)
    .map((m) => ({ month: m.ym, amount_minor: Math.abs(m.net), side: m.net > 0 ? 'cr' : 'dr' }));
  return out.length ? out : null;
}
/** the owner's sentence: this account's open items, then (only when other accounts also hold some) the shop-wide total as one context line */
function caveatWords(live, netMinor, answer, money, labels) {
  const code = (labels && labels.code) || '2900', tax = labels && labels.scheme ? labels.scheme + '/tax' : 'Tax', noun = live.length === 1 ? ' item' : ' items', context = live.length < answer.count ? ' Suspense holds ' + money(Math.abs(answer.total_minor)) + ' in all.' : '';
  return 'Includes ' + money(Math.abs(netMinor)) + ' of unreconciled items in suspense (' + code + '): ' + live.length + noun + ', oldest ' + require('./books-lock-note').dayWords(live[0].date) + '. Not yet classified; ' + tax + ' treatment not determined; results may change on classification.' + context;
}

/**
 * the rules of a clear, judged on the journal the person typed → null, or the refusal in words.
 * `answer` the items as at the journal's date · `parkNo` the park it clears · `suspenseNetMinor` the journal's own suspense lines, credit minus debit · `targets` the other ledgers it touches [{ code, role, parent_code }] · `blockedGroups` group codes whose ledgers may not be a target
 */
function clearCheck(answer, parkNo, suspenseNetMinor, targets, blockedGroups, money) { /* money: the formatter; null = the figure is left out of the words */
  const item = (answer.items || []).find((one) => one.entry_no === parkNo);
  if (!item) return 'There is no item ' + parkNo + ' in suspense to clear.';
  return amountRefusal(item, parkNo, suspenseNetMinor, money === null ? null : money || String) || targetRefusal(parkNo, targets, blockedGroups);
}
/** the item's own side of the rules: still open, the right direction, no more than is left → the refusal in words or null */
function amountRefusal(item, parkNo, suspenseNetMinor, money) {
  if (item.open_minor === 0) return 'Item ' + parkNo + ' in suspense is already cleared.';
  if (suspenseNetMinor === 0) return 'A clearing journal moves the amount out of suspense: put it on the suspense line.';
  if (Math.sign(suspenseNetMinor) === Math.sign(item.net_minor)) return 'Item ' + parkNo + ' is cleared the other way: the suspense line must be a ' + (item.side === 'cr' ? 'debit' : 'credit') + '.';
  if (Math.abs(suspenseNetMinor) > item.open_minor) return 'This clears more than is left in suspense for item ' + parkNo + (money ? ' (' + money(item.open_minor) + ' left)' : '') + '.';
  return null;
}
/** the target's side of the rules: never a suspense, bank, cash, card or upi ledger (or one under the bank and cash groups) → the refusal in words or null */
function targetRefusal(parkNo, targets, blockedGroups) {
  const forbidden = (targets || []).find((one) => BLOCKED_TARGET_ROLES.includes(one.role) || (blockedGroups || []).includes(String(one.parent_code)));
  if (forbidden) return 'Item ' + parkNo + ' cannot be cleared into ' + forbidden.code + ': a suspense item is explained as income, an expense, a payable or a receivable, never as another bank, cash or suspense account. If it is a move between your own accounts: re-open that month\'s sign-off if it is signed, reverse the entry that put it in Suspense, then answer the statement line again as a move between your accounts.';
  return null;
}

/**
 * a clearing journal's typed lines read through the chart → { suspenseNetMinor (credit minus debit on the suspense lines), targets: [{ code, role, parent_code, tax }] (every other ledger it touches) }.
 * `event.lines` are books-manual.givenLines: { account, dr, cr } in major units; the rules read them in minor units.
 */
function readLines(chart, event, decimals, currency) {
  const toMinor = (major) => Math.round(Number(major || 0) * Math.pow(10, decimals));
  const touched = event.lines.map((line) => ({ line, ledger: chart.byCode.get(String(line.account)) || chart.byRole.get(String(line.account)) }));
  const suspenseIds = new Set(suspenseLedgers(chart.chart).map((item) => String(item.account_id)));
  const onSuspense = (one) => one.ledger && suspenseIds.has(String(one.ledger.account_id));
  const parentOf = (ledger) => (ledger && ledger.parent_id && chart.byId.get(String(ledger.parent_id)) ? chart.byId.get(String(ledger.parent_id)).code : null);
  return {
    suspenseNetMinor: MoneyOps.sumMinor(touched.filter(onSuspense), currency, (one) => MoneyOps.diffMinor(toMinor(one.line.cr), toMinor(one.line.dr), currency)),
    targets: touched.filter((one) => !onSuspense(one)).map((one) => ({ code: one.ledger ? one.ledger.code : one.line.account, role: one.ledger && one.ledger.role, parent_code: parentOf(one.ledger), cost: !!(one.ledger && one.ledger.nature === 'expense'), tax: !!(one.ledger && /gst|vat|tax/i.test(String(one.ledger.role || ''))) }))
  };
}

/**
 * POST /entries with clears_suspense: <park entry_no> — stamp the event with its link to the park and answer { before, note }: `before(handle)` is the judgement and runs INSIDE the posting transaction (opts.before of postEntry), after a replay of the same client_ref was answered
 * and under a per-park lock, so two clears at once cannot both pass "at most what is left" and a replay never meets "already cleared". It throws the refusal in words (a 422); `note()` is the tax-return line to show after.
 * The remaining amount is read over ALL postings (a clear dated before another clear still sees it): the clear's own date only dates the entry.
 */
function clearGuard(entity, setting, body, event, door, hideFigure) {
  const Books = require('./books'), engines = require('./books-engines'), { refuse } = require('./books-period');
  const parkNo = String(body.clears_suspense).trim().slice(0, 60);
  /* `door` (the journal doors: ＋ Entry, the queue, a draft) = { ref, firm }: a narrower way than POST /entries, and its words carry no figure */
  const ref = (door && door.ref) || body.client_ref;
  if (!ref) throw Object.assign(refuse('Send a client_ref with a clearing journal, so a second tap cannot clear twice.'), { code: 'BOOKS_BAD_REQUEST' });
  if (door && isBankLineRef(body.client_ref)) throw refuse('A clearing journal has a client_ref of its own, never a statement line\'s. Nothing was posted.');
  event.source_ref = sourceRefOf('manual', clearRefOf(parkNo, ref));
  let taxed = false, bill = null, whole = null;
  /** the judgement, run inside the posting transaction under the park's lock */
  const before = async (handle) => {
    await require('./xact-lock').lockKeys(handle, entity, ['suspense|' + parkNo]);
    const chart = await Books.chartOf(handle, entity), answer = await itemsAsAt(handle, entity, chart.chart, LATEST_DAY, Books.curOf(setting));
    const blockedGroups = (Books.packOf(setting).groups || []).filter((group) => group.line === 'cash' || group.code === ROLE).map((group) => String(engines.groupCode(group)));
    const read = readLines(chart, event, require('./money').decimals(Books.curOf(setting)), Books.curOf(setting));
    const amountWords = door || hideFigure ? null : (minor) => require('./money-words').moneyWords(minor, Books.curOf(setting));
    const refusal = clearCheck(answer, parkNo, read.suspenseNetMinor, read.targets, blockedGroups, amountWords) || (door ? doorRefusal(answer, parkNo, event, read, door) : null);
    if (refusal) throw refuse(refusal + ' Nothing was posted.');
    taxed = read.targets.some((one) => one.tax);
    const item = answer.items.find((one) => one.entry_no === parkNo);
    bill = await openBillLike(handle, entity, setting, read, read.suspenseNetMinor);
    whole = await openBillLike(handle, entity, setting, read, require('./books-money-ops').signMinor(item.net_minor) === -1 ? item.open_minor : 0);
  };
  /* reader = readerOf(req): who is reading decides what is said of an open bill (billWords) */
  const note = (reader) => [taxed ? 'Tax return to review: this clears a suspense item into a tax ledger; the tax treatment is yours to confirm.' : null, billWords(bill, whole, reader)].filter(Boolean).join(' ') || null;
  return { before, note, bill: (reader) => billWords(bill, whole, reader) };
}

/** what the journal doors add to the rules of a clear: an item that came from a statement line, dated on or after it, and a firm never against a supplier's or customer's balance → the refusal in words or null */
function doorRefusal(answer, parkNo, event, read, door) {
  const item = answer.items.find((one) => one.entry_no === parkNo);
  if (!isBankLineRef(item.line)) return 'Item ' + parkNo + ' did not come from a bank statement line, so it is not cleared from here.';
  if (String(event.date) < item.date) return 'A clearing journal is dated on or after its item (' + item.date + ').';
  if (door.firm && read.targets.some((one) => require('./move-in-merge').CONTROL_ROLES.includes(one.role))) return 'Ask the owner, or their accountant, to settle it against the bill.';
  return null;
}

/** money paid out, cleared into a cost, while a supplier's bill of the same amount is open → that bill (name and figure), else null. The bills and the match are the bank line's own reader (bank-pay-needs) */
async function openBillLike(handle, entity, setting, read, amountMinor) {
  if (!(read.suspenseNetMinor > 0) || !(amountMinor > 0) || !read.targets.some((one) => one.cost)) return null;
  const currency = require('./books').curOf(setting);
  const [found] = await require('./bank-pay-needs').sameAmountBills(handle, entity, amountMinor, currency);
  if (!found) return null;
  const [party] = (await require('./books-store').parties(handle, entity, [found.party])) || [];
  return { amount: require('./money-words').moneyWords(found.open_minor, currency), supplier: (party && (party.nickname || party.name)) || 'a supplier' };
}
/**
 * the warning in words; never a refusal. A reader who sees costs and suppliers ('named') is matched on the amount typed; a firm that sees costs ('firm') only on the item's WHOLE open amount, without name or number,
 * so that trying amounts tells nothing; anybody else gets no word.
 */
function billWords(bill, whole, reader) {
  if (reader === 'firm') return whole ? 'A bill of the same amount is still open; ask the owner.' : null;
  if (reader !== 'named' || !bill) return null;
  return 'A bill of ' + bill.amount + ' from ' + bill.supplier + ' is still open. If this is that bill, settle it against the bill, or the cost counts twice.';
}

/** what this caller may be told of an open bill: null without cost sight (a grant carries its own), 'firm' under a grant that sees costs, 'named' for the business's own seats that see costs */
async function readerOf(req, entity) {
  if (await require('./cost').isCostBlind(req, entity)) return null;
  return req.acting_for_grant ? 'firm' : 'named';
}

/** who is offered a clear (a hint for the page only: every write is judged again): the owner, the business's accountant, a firm that may write journals; never an auditor */
function mayClear(req) {
  const { isOwner, isInHouseAccountant } = require('./owner');
  if (req.acting_for_grant) return !!req.identity && req.identity.acting_preset === 'adviser';
  return !!(isOwner(req) || isInHouseAccountant(req));
}

/** what a reviewer is shown beside a waiting clear: the item, how much of it is open, and the open-bill warning for this reader (`waiting` = { body, reader }) */
async function clearsOf(handle, entity, parkNo, currency, waiting) {
  const Books = require('./books');
  const answer = await itemsAsAt(handle, entity, (await Books.chartOf(handle, entity)).chart, LATEST_DAY, currency);
  const item = answer.items.find((one) => one.entry_no === parkNo);
  if (!item) return null;
  const warning = waiting && Array.isArray(waiting.body.lines) ? await billWarningOf(handle, entity, item, waiting) : null;
  return Object.assign({ entry_no: item.entry_no, date: item.date, open_minor: item.open_minor, currency }, warning ? { warning } : {});
}

/** the open-bill warning of a waiting journal, read the way its prepare read it; a journal that would now be refused shows none */
async function billWarningOf(handle, entity, item, waiting) {
  const Books = require('./books'), setting = await Books.settingOf(handle, entity), chart = await Books.chartOf(handle, entity);
  const lines = require('./books-manual').givenLines(waiting.body.lines, Books.curOf(setting));
  const read = readLines(chart, { lines }, require('./money').decimals(Books.curOf(setting)), Books.curOf(setting));
  const typed = await openBillLike(handle, entity, setting, read, read.suspenseNetMinor);
  const whole = await openBillLike(handle, entity, setting, read, require('./books-money-ops').signMinor(item.net_minor) === -1 ? item.open_minor : 0);
  return billWords(typed, whole, waiting.reader);
}

/** POST /entries: the options the one writer takes and the note to show — a clearing journal brings its judgement (clearGuard), any other journal may not name Suspense (refuseFreehand) → { opts, note() } */
function doorFor(entity, setting, body, event, guardOpts, hideFigure) {
  if (!body.clears_suspense) { refuseFreehand(setting, event.lines); return { opts: guardOpts, note: () => null }; }
  const clearing = clearGuard(entity, setting, body, event, null, hideFigure);
  return { opts: Object.assign({}, guardOpts, { before: clearing.before }), note: clearing.note };
}

/** the names a typed line or field may call the suspense ledger by: its role and the pack's own code (no read) */
function suspenseNames(setting) {
  const account = (require('./books').packOf(setting).ledgers || []).find((item) => item.role === ROLE);
  return [ROLE].concat(account ? [String(account.code)] : []);
}
/** a typed journal that names the suspense ledger without clears_suspense is refused: Suspense is entered by parking a statement line and left by a clearing journal, never keyed free-hand. Judged on the pack's own names, no read. */
function refuseFreehand(setting, lines) {
  const { refuse } = require('./books-period'), names = suspenseNames(setting);
  if ((lines || []).some((line) => names.includes(String(line.account)))) throw refuse('Suspense is not keyed by hand: park a bank line from its statement line, or clear an item with clears_suspense (the item\'s entry number). Nothing was posted.');
}
const EVENT_LEDGER_KEYS = ['ledger', 'code', 'paid_from', 'into', 'from', 'to', 'class', 'expense_class', 'income_class'];
/** POST /events and /preview: only the park (kind contra, judged by guardPark) may name the suspense ledger; any other kind that does, in a field or in typed lines, is refused — the same one rule as refuseFreehand */
function refuseEventInto(setting, kind, body, clearing) {
  const names = suspenseNames(setting), { refuse } = require('./books-period');
  /* clears_suspense is taken only by a journal at a door that will run the judgement (`clearing`); everywhere else it is refused, never dropped */
  if (body.clears_suspense != null && body.clears_suspense !== '' && !(clearing && kind === 'journal')) throw refuse('A suspense item is cleared by a journal written from the item. Nothing was posted.');
  if (kind === 'contra') return;
  if (EVENT_LEDGER_KEYS.some((key) => body[key] != null && names.includes(String(body[key]).trim()))) throw refuse('Suspense is not keyed by hand: only a bank line parked from its statement line goes into Suspense. Nothing was posted.');
  if (kind === 'journal' && Array.isArray(body.lines) && !body.clears_suspense) refuseFreehand(setting, body.lines.map((item) => ({ account: String((item && (item.account || item.code)) || '') })));
}

/** the entries among these ids that are a park with a live clear (a clear nobody reversed): reversing the park would leave the clear without its park → a Set of entry_id */
async function parksWithClears(db, entity, entryIds) {
  const ids = (entryIds || []).filter((item) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(item)));
  if (!ids.length) return new Set();
  /* the parks of the page are found FIRST, on their own (MATERIALIZED), and only they are searched for a clear: a page with no park (the usual Day book) never looks at another entry.
     As one EXISTS chain the planner ran the clear search for every entry on the page against every entry of the shop, before asking whether it was a park at all: past the 15 s statement timeout on a fresh shop (25 Dec). */
  const found = await db.query(
    `WITH parks AS MATERIALIZED (
       SELECT x.entry_id, x.entry_no FROM journal_entry x
        WHERE x.entity_id = $1 AND x.entry_id = ANY($2::uuid[])
          AND EXISTS (SELECT 1 FROM journal_line sl JOIN ledger_account sa ON sa.account_id = sl.account_id AND sa.entity_id = sl.entity_id WHERE sl.entity_id = x.entity_id AND sl.entry_id = x.entry_id AND sa.role = 'suspense'))
     SELECT p.entry_id AS entry_id FROM parks p
      WHERE EXISTS (SELECT 1 FROM journal_entry c WHERE c.entity_id = $1 AND c.source_ref LIKE '${CLEAR_LIKE}' AND left(c.source_ref, length('manual:suspense-clear:' || p.entry_no || ':')) = 'manual:suspense-clear:' || p.entry_no || ':'
              AND EXISTS (SELECT 1 FROM journal_line cl JOIN ledger_account ca ON ca.account_id = cl.account_id AND ca.entity_id = cl.entity_id WHERE cl.entity_id = c.entity_id AND cl.entry_id = c.entry_id AND ca.role = 'suspense')
              AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = c.entity_id AND r.reverses_entry_id = c.entry_id))`,
    [entity, ids]
  );
  return new Set(((found && found.rows) || []).map((row) => String(row.entry_id)));
}
/**
 * POST /entries/:id/reverse: the `before` of the reversal's transaction — takes the park's own lock (the one a clear takes), then asks the SAME question again (parksWithClears), so a clear that lands at the same moment cannot slip past the route's early check.
 */
function reverseGuard(entity, entryId) {
  return async (handle) => {
    const found = await handle.query('SELECT entry_no FROM journal_entry WHERE entity_id = $1 AND entry_id = $2', [entity, entryId]);
    if (((found && found.rows) || [])[0]) await require('./xact-lock').lockKeys(handle, entity, ['suspense|' + found.rows[0].entry_no]);
    if ((await parksWithClears(handle, entity, [entryId])).size) throw Object.assign(require('./books-period').refuse(PARK_HAS_CLEARS_WORDS), { code: 'SUSPENSE_HAS_CLEARS' });
  };
}
const PARK_HAS_CLEARS_WORDS = 'Part of this has been cleared out of Suspense. Clear or reverse the clearing first, then reverse this.';

/** the words a caveat needs from the shop, never typed: the suspense ledger's own code (from the chart) and the country's tax name (from the pack, read only when something is parked) */
async function labelsOf(handle, entity, chart) {
  const Books = require('./books'), ledger = suspenseLedgers(chart)[0], setting = await Books.settingOf(handle, entity);
  return { code: ledger ? String(ledger.code) : undefined, scheme: ((Books.packOf(setting).tax || {}).scheme) || undefined };
}
/** the caveat of a sign-off, read from the ledger as at the period end (never stored): null when the date is no date or nothing of this account is parked. `money` is the ONE api money formatter */
async function caveatAsAt(handle, entity, asAt, money, accountId, currency) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asAt || ''))) return null;
  const chart = (await require('./books').chartOf(handle, entity)).chart;
  const answer = await itemsAsAt(handle, entity, chart, asAt, currency);
  return caveatOf(answer, money, accountId, answer.count ? await labelsOf(handle, entity, chart) : undefined);
}

/**
 * the trial balance's bank lines, each with its own suspense_caveat as at the trial balance's day (the SAME reader as a sign-off's caveat: caveatOf over itemsAsAt; nothing is worked out twice).
 * Each item carries the day it was parked, so a page can say "brought forward from October" for the ones parked before the month it shows. One read for all the lines; `lines` is changed and answered.
 */
async function withCaveats(handle, entity, asAt, chart, lines, currency) {
  if (!Array.isArray(lines) || !lines.length) return lines;
  const money = (minor) => require('./money-words').moneyWords(minor, currency), answer = await itemsAsAt(handle, entity, chart, asAt, currency), labels = answer.count ? await labelsOf(handle, entity, chart) : undefined;
  lines.forEach((line) => { line.suspense_caveat = caveatOf(answer, money, line.account_id, labels); });
  return lines;
}

/** a page of the items for a list: the open ones first (partly cleared and open, oldest first), then the cleared; `limit` of them, with the whole count beside → { parked, items_total, page, limit } (the key is not `items`: the web's api() collapses a response with a top-level `items` array to the bare array and loses the totals) */
function pageOf(items, limit, page) {
  const at = Math.max(1, Number(page) || 1);
  const ordered = items.filter((item) => item.open_minor !== 0).concat(items.filter((item) => item.open_minor === 0));
  return { parked: ordered.slice((at - 1) * limit, at * limit), items_total: items.length, page: at, limit };
}

/**
 * the PARK door's guard (POST /events · /preview, kind contra, one side a suspense ledger): only from a statement line (client_ref bank:<fingerprint>-<n>) and never into a month the bank was signed off for.
 * The caller dates the entry on the statement line's own date. A contra between the usual four (cash · bank · upi · card) costs no read.
 */
async function guardPark(entity, contra, clientRef) {
  if (CASH_ROLES.includes(contra.from) && CASH_ROLES.includes(contra.to)) return;
  const Books = require('./books'), { withEntity } = require('../db'), { refuse } = require('./books-period');
  await withEntity(entity, async (handle) => {
    const chart = await Books.chartOf(handle, entity), find = (key) => chart.byCode.get(String(key)) || chart.byRole.get(String(key));
    const from = find(contra.from), to = find(contra.to), parked = [from, to].find((item) => item && item.role === ROLE);
    if (!parked) return;
    if (!isBankLineRef(clientRef)) throw refuse('Park a bank line from the statement line itself (send its client_ref, bank:<statement>-<line>); a free-hand entry into Suspense is not allowed. Nothing was posted.');
    const bank = [from, to].find((item) => item && item.role !== ROLE);
    const over = bank ? await require('./bank-rec-log').signedOver(handle, entity, [bank.account_id], contra.date) : [];
    if (over.length) throw refuse('The bank was signed off for ' + over[0].period_from + ' to ' + over[0].period_to + ' and this line is dated ' + contra.date + ' inside it. Re-open that sign-off first. Nothing was posted.');
  });
}

/** the clearing judgement of a queued journal, on this handle: it stamps the item's link on the event and refuses in words. EVERY caller of journalEvent runs it; a body that clears nothing passes untouched */
async function judgeClearing(handle, store, books, body, event, door) {
  if (!body.clears_suspense) return null;
  const clearing = clearGuard(store, books, body, event, door);
  await clearing.before(handle);
  return clearing;
}

/** a preview's look at a clear: the writer's own judgement, then the word this reader may be told (null where there is none) */
async function judgedNote(entity, clearing, reader) {
  await require('../db').withEntity(entity, (handle) => clearing.before(handle));
  return clearing.note(reader);
}

module.exports = { judgedNote, CLEAR_LIKE, judgeClearing, mayClear, readerOf, clearsOf, pageOf, reverseGuard, withCaveats, PARK_HAS_CLEARS_WORDS, parksWithClears, refuseEventInto, doorFor, caveatAsAt, guardPark, clearGuard, refuseFreehand, ROLE, parkOf, clearRefOf, isBankLineRef, suspenseLedgers, itemsOf, rowsOf, itemsAsAt, caveatOf, clearCheck, BLOCKED_TARGET_ROLES };
