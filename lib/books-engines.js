// @stage tested
// @stage-note [BOOKS v2] The ONE door from the server to the books engines v1.8.0 (CBPosting, CBAccountsPacks,
// @stage-note CBReceivables, CBLedger, CBBookPack) — and the translation between the tables' rows and the engines' shapes.
'use strict';
/**
 * OWNS      the one adapter between the books tables' rows and the engines' shapes (itemOf · itemRow · dues · the engine loaders)
 * CALLED BY lib/books.js, lib/books-store.js, lib/books-hooks.js, lib/books-manual.js, lib/books-payables.js, lib/books-cashflow.js, routes/books.js
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 * lib/books-engines.js — WHERE THE SERVER MEETS THE BOOKS ENGINES (SPEC-books-v2 §7.2; engines docs/CONTRACTS.md).
 *
 * ⭐ ONE ADAPTER. Every books caller asks this file, never an engine directly, so adopting v1.8.0 (tools/adopt.cjs →
 *   lib/posting.js, lib/accounts-packs.js, lib/receivables.js, lib/ledger.js, lib/bookpack.js) changes nothing else.
 * ⚠️⚠️ NEVER AN UNRELEASED ENGINE IN PRODUCTION. Only an ADOPTED copy (lib/<engine>.js, stamped, pinned in
 *   engines.lock.json) is loaded. The sibling working copy (../chitbridge-engines/src) is read ONLY with
 *   BOOKS_DEV_ENGINES=1 — a developer proving the wiring before the release exists. Without either the ledger refuses
 *   (BOOKS_ENGINE → 503 on a read; a post waits in books_outbox, named) rather than post by rules nobody released.
 * ⭐ NO SECOND COPY OF THE RULES: debits and credits (CBPosting), due dates, allocations, cheques and reversals of party
 *   items (CBReceivables), balances, statements, ageing, carryforward and controls (CBLedger), the pack (CBBookPack) —
 *   all theirs. What is here is only the mapping between a table row and an engine row.
 * OWNS       the engine door (load · inject · need) · the row ↔ engine mappings (lineOf · itemOf · itemRow · chartRows) · dues / netOpen — THE ONE
 *            DUE FIGURE every screen reads (R73/R75/R76) · interestMinor / limitView / earlyOffer — the terms' figures in money
 * CALLED BY  lib/books · books-cashflow · books-payables · books-period · books-recurring · books-hooks · party-fields · routes/books · routes/crm · tests
 * FLOW       items (party_item rows) → itemOf → netOpen (outstanding → fromItems → propose per party) → dues (ageing over the netted bills) → the route
 * CARD 16-finance/collections-and-dues
 */
const path = require('path');
const MoneyOps = require('./books-money-ops'); /* the engine's value-type operators: no sum of money is written here */

const FILES = { posting: 'posting', packs: 'accounts-packs', receivables: 'receivables', ledger: 'ledger', bookpack: 'bookpack', period: 'period' };
const NAMES = { posting: 'CBPosting', packs: 'CBAccountsPacks', receivables: 'CBReceivables', ledger: 'CBLedger', bookpack: 'CBBookPack', period: 'CBPeriod' };
const NEEDS = { posting: 'post', packs: 'withAccounts', receivables: 'confirmItems', ledger: 'balanceAsAt', bookpack: 'build', period: 'postingDate' };
const injected = {};
const loaded = {};

function tryRequire(p) {
  try {
    return require(p);
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).indexOf(path.basename(p)) >= 0) return null;
    throw e;
  }
}
/** the engine, or null: injected (tests) → adopted lib copy → the dev sibling, only when asked for by name */
function load(name) {
  if (Object.prototype.hasOwnProperty.call(injected, name)) return injected[name];
  if (Object.prototype.hasOwnProperty.call(loaded, name)) return loaded[name].engine;
  const file = FILES[name];
  let engine = tryRequire(path.join(__dirname, file)),
    from = 'adopted';
  /* an adopted copy of an OLDER release (v1.7.0 has no withAccounts / confirmItems) is not the one these rows need */
  if (engine && typeof engine[NEEDS[name]] !== 'function') {
    engine = null;
  }
  if (!engine && process.env.BOOKS_DEV_ENGINES === '1') {
    engine = tryRequire(path.join(__dirname, '..', '..', 'chitbridge-engines', 'src', file));
    from = 'dev';
    if (engine && typeof engine[NEEDS[name]] !== 'function') engine = null;
  }
  loaded[name] = { engine, from: engine ? from : null };
  return engine;
}
function inject(name, mod) {
  injected[name] = mod;
}
function reset() {
  for (const k of Object.keys(injected)) delete injected[k];
  for (const k of Object.keys(loaded)) delete loaded[k];
}
/** what the health screen says about the engines — never guessed */
function status() {
  const out = {};
  for (const n of Object.keys(FILES)) {
    const m = load(n);
    out[n] = Object.prototype.hasOwnProperty.call(injected, n) ? (m ? 'injected' : 'missing') : m ? loaded[n].from : 'missing';
  }
  return out;
}
function need(name) {
  const m = load(name);
  if (!m) {
    const e = new Error('The ledger engines are not installed on this server yet (' + NAMES[name] + ', engines v1.8.0 not adopted).');
    e.code = 'BOOKS_ENGINE';
    throw e;
  }
  return m;
}
const posting = () => need('posting');
/**
 * ⭐ CS2 (2026-10-13): accounts-packs is the engines' FACADE over the registry since v1.21.0 (adopted here at v1.42.0): packFor('AU') is the Australia pack,
 * packFor('AE') the UAE's — never India's with a `fallback` flag nobody read (what enable() seeded for every non-Indian shop under v1.20.0). The books core
 * still adopted at v1.20.0 (posting · ledger · bookpack · period) reads a pack's year as `fy_start_month`; a registered pack states it ONCE, in
 * `fiscalYear.startMonth` (regulation refuses a contradiction), so THIS door fills the legacy twin for a pack that lacks it — one place, never a copy of the year.
 */
function withLegacyYear(p) {
  if (!p || p.fy_start_month || !(p.fiscalYear && p.fiscalYear.startMonth)) return p;
  return Object.assign({}, p, { fy_start_month: p.fiscalYear.startMonth });
}
let packsDoor = null; /* { raw, mod } — rebuilt when the engine behind it changes (inject / reset) */
function packs() {
  const m = need('packs');
  if (packsDoor && packsDoor.raw === m) return packsDoor.mod;
  const mod = Object.assign({}, m, { packFor: (c) => withLegacyYear(m.packFor(c)) });
  packsDoor = { raw: m, mod };
  return mod;
}
const receivables = () => need('receivables');
const ledger = () => need('ledger');
const bookpack = () => need('bookpack');
const period = () => need('period'); /* v1.20.0: the month lock and the year close — the ONE rule (postingDate, yearClose) */

/**
 * ⭐ readDate(v) — THE ONE READER OF A DATE (a `date` column, or a 'YYYY-MM-DD…' string) → 'YYYY-MM-DD'.
 * ⚠️⚠️ A Date HERE IS A `date` COLUMN, AND node-pg BUILDS IT AT LOCAL MIDNIGHT (pg-types 1082 → new Date(y, m, d)). So it is
 *   read back with the LOCAL getters — the same calendar day in every zone. It used toISOString(), which is the day BEFORE
 *   east of UTC: production (UTC) was right by accident, and a run in India dated a reversal the day before its original
 *   and moved a sale INTO a locked month, in insert-only rows (critic M8, 2026-09-30; tests/books-dates-tz.test.cjs runs
 *   the writer under Asia/Kolkata and UTC and holds them equal).
 * ⚠️ A MOMENT (created_at, enabled_at — timestamptz) is NOT read with this: its day depends on the shop, not the server —
 *   lib/books-hooks dayOf(ts, country).
 */
function readDate(date) {
  if (!date) return null;
  if (date instanceof Date) {
    if (isNaN(date.getTime())) return null;
    const p = (n) => (n < 10 ? '0' : '') + n;
    return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate());
  }
  return String(date).slice(0, 10);
}
/**
 * addDays(day, k) → the calendar day k days from `day` (a date column or 'YYYY-MM-DD'), as 'YYYY-MM-DD' — day arithmetic on the UTC
 * calendar, so the same answer in every zone. ⭐ T2-NATDEF: the one copy; books, books-cashflow, crm-calls and crm-followups typed it privately.
 */
function addDays(day, k) {
  const d = readDate(day);
  return d ? new Date(Date.parse(d + 'T00:00:00Z') + Number(k || 0) * 86400000).toISOString().slice(0, 10) : null;
}
/** addYears(day, n) → the same calendar day n years on, as 'YYYY-MM-DD'; 29 Feb into a common year is 28 Feb (MONEY-01 A22). The one copy: books-pack (retention) and books-action-personal (retain_until) both read it. */
function addYears(day, n) {
  const later = String(Number(day.slice(0, 4)) + n) + day.slice(4, 10);
  return later.slice(5) === '02-29' && !addDays(later.slice(0, 8) + '28', 1).endsWith('-29') ? later.slice(0, 8) + '28' : later;
}
/** daysIn(year, month) → the days in that calendar month (month 1-12), leap years counted */
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
/** isMonthEnd(day) → true when `day` is the last day of its month (28 Feb in a common year, 29 Feb in a leap year, 31 Jan, 30 Apr...) */
function isMonthEnd(day) {
  const d = readDate(day);
  return !!d && Number(d.slice(8, 10)) === daysIn(Number(d.slice(0, 4)), Number(d.slice(5, 7)));
}
/**
 * addMonths(day, n) → the calendar day n months on, as 'YYYY-MM-DD'. A MONTH-END STAYS MONTH-END (31 Jan → 28/29 Feb → 31 Mar, 31 Mar → 30 Apr, as Xero and MYOB pay calendars treat "last day of the month");
 * any other day stays that day, clamped into a shorter month (30 Jan → 28/29 Feb). Only the date is known, so a 28th paid in February reads as month-end: the caller labels the result expected.
 */
function addMonths(day, n) {
  const d = readDate(day);
  if (!d) return null;
  const total = Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1 + Number(n), year = Math.floor(total / 12), month = (total % 12) + 1, last = daysIn(year, month);
  const dom = isMonthEnd(d) ? last : Math.min(Number(d.slice(8, 10)), last);
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(dom).padStart(2, '0');
}
const num = (v) => (v == null ? 0 : Number(v));

/* ═══ the chart ═══════════════════════════════════════════════════════════════════════════════════════════════ */
/** a group's code in a shop's chart: 'G' + the first number of its range — never collides with a ledger's 4 digits */
const groupCode = (g) => 'G' + (g.range ? g.range[0] : g.code);

/** a ledger's Tally group, from either pack shape (India `tally_group`, AU / AE `group_name`) */
const tallyGroupOf = (account) => (account ? account.tally_group || account.group_name || null : null);
/** a ledger's statement line, from either pack shape (India `sch3_line`, AU / AE `line_label`) */
const sch3LineOf = (account) => (account ? account.sch3_line || account.line_label || null : null);
/** a ledger's SAF-T grouping: the pack's own category:code, else NATURE:line, else none */
function saftGroupingOf(account) {
  if (!account) return null;
  if (account.saft) return account.saft.category + ':' + account.saft.code;
  return account.line ? String(account.nature || '').toUpperCase() + ':' + account.line : null;
}
/**
 * chartRows(pack) → the rows a shop's chart is seeded with: groups (parents first), then the ledgers and the expense /
 * income classes, each naming its group's key. Read from the pack's own data (CBAccountsPacks.accountOf for mappings).
 */
function chartRows(pack) {
  const accountPacks = packs(),
    chartPack = pack || {};
  const groups = (chartPack.groups || []).slice().sort((first, second) => (first.parent ? 1 : 0) - (second.parent ? 1 : 0));
  /* CS2: a group's statement line is `sch3` on India's rows and `line` on Australia's and the UAE's (the pack's own key into its `sch3` table) — read either, one column */
  const lineKey = (g) => g.sch3 || g.line || '';
  const out = groups.map((item) => ({
    code: groupCode(item),
    key: item.code,
    name: item.name,
    is_group: true,
    nature: item.nature,
    role: null,
    parent: item.parent || null,
    tally_group: item.name,
    sch3_line: chartPack.sch3 && chartPack.sch3[lineKey(item)] ? chartPack.sch3[lineKey(item)].label : null,
    saft_grouping: item.nature.toUpperCase() + ':' + lineKey(item)
  }));
  const seen = {};
  [].concat(chartPack.ledgers || [], chartPack.expense_classes || [], chartPack.income_classes || []).forEach((item) => {
    if (seen[item.code] || item.shop) return;
    seen[item.code] = 1;
    const account = accountPacks.accountOf(chartPack, item.role || item.code);
    /* accountOf hands back the pack's OWN extras: India `tally_group · sch3_line · saft`; AU / AE `group_name · line · line_label` — the same three columns are filled from either */
    out.push({
      code: item.code,
      key: item.role,
      name: item.name,
      is_group: false,
      nature: account ? account.nature : null,
      role: item.role || null,
      parent: item.group,
      tally_group: tallyGroupOf(account),
      sch3_line: sch3LineOf(account),
      saft_grouping: saftGroupingOf(account)
    });
  });
  return out;
}
/** the ledgers a SHOP added (role null), as CBAccountsPacks.withAccounts wants them: { code, name, group (the pack key) } */
function shopAccounts(pack, chart) {
  const gKey = new Map((pack.groups || []).map((item) => [groupCode(item), item.code]));
  const gCode = new Map((chart || []).filter((item) => item.is_group).map((item) => [String(item.account_id), item.code]));
  return (chart || [])
    .filter((item) => !item.role && !item.is_group && item.active !== false && !(pack.retired || []).some((r) => String(r.code) === String(item.code))) /* F-66: a code the pack moved is the pack's, not a shop-added ledger */
    .map((item) => ({ code: String(item.code), name: item.name, group: gKey.get(gCode.get(String(item.parent_id))) }))
    .filter((item) => item.group);
}
/** the pack plus this shop's own ledgers (a clash is refused by the engine, never merged) */
function packWith(pack, chart) {
  const own = shopAccounts(pack, chart);
  return own.length ? packs().withAccounts(pack, own) : pack;
}

/* ═══ rows ↔ engine shapes ════════════════════════════════════════════════════════════════════════════════════ */
/** a stored journal line (joined to its entry and ledger) → CBLedger's line */
function lineOf(row) {
  return {
    entry_id: row.entry_id,
    jv_no: row.entry_no,
    line_no: row.line_no,
    date: readDate(row.posting_date),
    fiscal_year: row.fiscal_year,
    period: Number(row.period),
    is_opening: !!row.is_opening,
    code: String(row.code),
    party: row.party_id || null,
    dr_minor: num(row.dr_minor),
    cr_minor: num(row.cr_minor),
    currency: row.currency,
    ref: row.source_ref || null,
    narration: row.narration || null
  };
}
/** a stored monthly balance row → CBLedger's balance row */
function balanceOf(r, ZERO) {
  return {
    fiscal_year: r.fiscal_year,
    period: Number(r.period),
    code: String(r.code),
    party: r.party_key && r.party_key !== ZERO ? r.party_key : null,
    dr_minor: num(r.dr_minor),
    cr_minor: num(r.cr_minor)
  };
}
/** a stored party_item → CBReceivables' party item */
function itemOf(row) {
  const partyItem = {
    item_id: row.item_id,
    entry_id: row.entry_id || null,
    party: row.party_id,
    side: row.side,
    ref_kind: row.ref_kind,
    ref: row.ref,
    against_ref: row.against_ref,
    amount_minor: num(row.amount_minor),
    currency: row.currency,
    date: readDate(row.doc_date),
    due_date: readDate(row.due_date),
    kind: row.kind || undefined,
    status: row.status || undefined,
    created_at: row.created_at
  };
  if (row.pending_minor != null) partyItem.pending_minor = num(row.pending_minor);
  if (row.payment_id) partyItem.payment_id = row.payment_id; /* M26: which payment settled a bill — the duplicate rule's W4 reads it */
  if (row.reverses != null) partyItem.reverses = row.reverses;
  if (row.reverses_kind) partyItem.reverses_kind = row.reverses_kind;
  if (row.note) partyItem.note = String(row.note); /* R106: the document's own word ("₹250 short against their ₹2,940") — books-payables.billNotes reads it */
  return partyItem;
}
/** a value, or null when it is empty (undefined, '', 0) */
const orNull = (value) => value || null;
/** a CBReceivables row → the columns insertItems writes */
function itemRow(x, account_id, extra) {
  const e = extra || {};
  return {
    party_id: x.party,
    account_id,
    side: x.side || 'receivable',
    ref: String(x.ref),
    against_ref: String(x.against_ref),
    ref_kind: x.ref_kind,
    kind: orNull(x.kind),
    amount_minor: num(x.amount_minor),
    pending_minor: x.pending_minor != null ? num(x.pending_minor) : null,
    currency: x.currency || e.currency,
    due_date: orNull(x.due_date),
    doc_date: orNull(x.date || e.date),
    status: orNull(x.status),
    reverses: x.reverses != null ? String(x.reverses) : null,
    reverses_kind: orNull(x.reverses_kind),
    entry_id: orNull(e.entry_id),
    payment_id: orNull(e.payment_id),
    note: orNull(e.note || require('./books-item-stamp').current()),
    created_by: orNull(e.by)
  };
}

/** minor units ↔ the engine's amounts (money.decimals for the currency) — the seam, as interestMinor crosses it */
function minorScale(currency) {
  const Money = require('./money');
  return Math.pow(10, Money.decimals ? Money.decimals(currency) : 2);
}
/** a credit's money still on account (a receipt never allocated), when it may reduce a bill (usable: cleared, undisputed, not void) */
function unappliedOf(credit, byRef, Receivables) {
  const doc = byRef[credit.id];
  if (!doc || !(doc.outstanding_minor < 0) || !Receivables.usable(credit).ok) return 0;
  return -doc.outstanding_minor;
}
/** fromItems' debits · credits · allocations, grouped per party (an allocation sits with its credit's party) — one pass, never a filter per party */
function perParty(view) {
  const groups = Object.create(null),
    creditParty = Object.create(null);
  const groupOf = (party) => groups[party] || (groups[party] = { debits: [], credits: [], allocations: [] });
  view.debits.forEach((debit) => groupOf(String(debit.party)).debits.push(debit));
  view.credits.forEach((credit) => {
    creditParty[credit.id] = String(credit.party);
    groupOf(creditParty[credit.id]).credits.push(credit);
  });
  view.allocations.forEach((alloc) => {
    if (creditParty[alloc.credit]) groupOf(creditParty[alloc.credit]).allocations.push(alloc);
  });
  return groups;
}
/**
 * one party's receipts on account, proposed against its open bills — CBReceivables.propose with ONE stand-in credit for all it has unapplied
 * (the engine's oldest-due-first rule, as books-cashflow covers a held cheque). → { cover: { bill → minor }, extra: virtual allocations, left: minor on account }
 */
function coverByReceipts(party, group, byRef, Receivables, currency) {
  const scale = minorScale(currency),
    none = { cover: Object.create(null), extra: [], left: 0 };
  const unapplied = MoneyOps.sumMinor(group.credits, currency, (credit) => unappliedOf(credit, byRef, Receivables));
  if (!(unapplied > 0)) return none;
  const latest = group.credits.map((credit) => credit.date || '').sort().pop() || null;
  const standIn = { id: 'unapplied:' + party, kind: 'payment', party, date: latest, amount: unapplied / scale, currency };
  const proposal = Receivables.propose(group.debits, standIn, { credits: group.credits, allocations: group.allocations });
  if (!proposal.ok) return none;
  const cover = Object.create(null),
    extra = [];
  proposal.allocations.forEach((alloc) => {
    cover[alloc.debit] = (cover[alloc.debit] || 0) + MoneyOps.majorToMinor(alloc.amount, currency);
    extra.push({ credit: standIn.id, debit: alloc.debit, amount: alloc.amount });
  });
  return { cover, extra, left: MoneyOps.majorToMinor(proposal.on_account, currency) };
}
/**
 * ⭐⭐ netOpen(items) — THE ONE DUE FIGURE (walk R73/R75/R76, 24 Oct: Remind said ₹4,490, the Cash view counted ₹4,490 and the age bucket held
 * ₹4,490 for a customer who owed ₹490 — a cleared cheque sat on account, netted in the party's balance but never against the bill).
 * A bill's due = what it still needs after its allocations AND the party's receipts that were never allocated (cash on account, a cheque that
 * cleared and was left unapplied). The netting is the engine's own proposal (coverByReceipts) — never a second rule. Nothing is written: the
 * books still show the receipt on account until the owner allocates it; this is what Remind, the Cash position and the age buckets READ.
 * → { by_ref: the open bills (kind 'bill') with outstanding_minor = what is left, covered_minor = what the receipts cover;
 *     view: fromItems' { debits, credits, allocations } with the virtual allocations appended (a caller proposing a held cheque starts from it);
 *     unapplied_by_party: { party → minor } what stays on account once every bill is covered (an advance, not a due) }
 */
function netOpen(items) {
  const Receivables = receivables();
  const rows = (items || []).filter(Boolean);
  const out = { by_ref: Object.create(null), view: { debits: [], credits: [], allocations: [] }, unapplied_by_party: Object.create(null) };
  if (!rows.length) return out;
  const outstanding = Receivables.outstanding(rows),
    view = Receivables.fromItems(rows),
    currency = outstanding.currency || view.currency;
  const cover = Object.create(null);
  let extra = [];
  const groups = perParty(view);
  Object.keys(groups).forEach((party) => {
    const covered = coverByReceipts(party, groups[party], outstanding.by_ref, Receivables, currency);
    Object.assign(cover, covered.cover);
    extra = extra.concat(covered.extra);
    if (covered.left > 0) out.unapplied_by_party[party] = covered.left;
  });
  Object.keys(outstanding.by_ref).forEach((ref) => {
    const bill = outstanding.by_ref[ref];
    if (bill.kind !== 'bill' || !(bill.outstanding_minor > 0)) return;
    const covered = cover[ref] || 0;
    out.by_ref[ref] = Object.assign({}, bill, { outstanding_minor: MoneyOps.diffMinor(bill.outstanding_minor, covered, currency), covered_minor: covered });
  });
  out.view = { currency: view.currency, debits: view.debits, credits: view.credits, allocations: view.allocations.concat(extra) };
  return out;
}

/** openDocs(items) → { outstanding, open }: the party items' documents and their NETTED open bills — the one pair dues() answers from; a reader that needs only the bills (no ageing, so no country pack) asks for it here, never re-nets */
function openDocs(items) {
  const rows = (items || []).filter(Boolean);
  return { outstanding: receivables().outstanding(rows), open: netOpen(rows) };
}
/**
 * outstanding per document (the engine's — by_party IS each party's balance, the figure the Collections list shows), then Schedule III ageing
 * (receivable six buckets, payable five) over the NETTED bills (netOpen): a receipt on account no longer ages the bill it will settle.
 * `open` is netOpen's answer — the route reads a party's open documents and its oldest due from it.
 * ⭐ FIN-72 · W15-94: with opt.creditDaysOf (party id → days, or null) the answer — either side — also carries `follow`: the same netted documents aged in DAYS past due (followUp). That is THE ageing every screen reads (Receivables, Payables, the Day book's overdue chip, Collections, Practice health); the pack's month buckets stay for the statutory report.
 */
function dues(items, asOf, side, opt) {
  const Receivables = receivables(),
    Ledger = ledger();
  /* CTRY-94: the ageing buckets are the SHOP'S pack's (handed in as opt.pack) — the engine no longer ages as India when none is said */
  const ageOpt = opt && opt.pack ? { pack: opt.pack } : undefined;
  const rows = (items || []).filter(Boolean);
  if (!rows.length) return { outstanding: { by_ref: {}, by_party: {}, total_minor: 0 }, ageing: Ledger.ageing([], asOf, side, ageOpt), open: netOpen([]) };
  const { outstanding, open } = openDocs(rows);
  const docs = Object.keys(open.by_ref)
    .map((ref) => open.by_ref[ref])
    .filter((bill) => bill.outstanding_minor > 0)
    .concat(
      Object.keys(open.unapplied_by_party).map((party) => ({ ref: 'unapplied:' + party, party, date: asOf, outstanding_minor: -open.unapplied_by_party[party] }))
    );
  const answer = { outstanding, ageing: Ledger.ageing(docs, asOf, side, ageOpt), open };
  if (opt && opt.creditDaysOf) answer.follow = followUp(docs, asOf, opt.creditDaysOf, side);
  return answer;
}

/**
 * ⭐ FIN-72 · the follow-up documents: a bill with its own due date keeps it; one with none gets date + the party's credit days (own, else the shop's —
 * CBReceivables.dueDate, the one reader); with no credit days anywhere it ages from its bill date and is marked `no_terms` (the screen says so). Never mutates.
 * The books writer stores due = bill date when no terms are known (lib/books.js credit_days 0), so such a bill is also `no_terms` (SIT 6 Nov: the note was unreachable).
 */
function followDocs(docs, creditDaysOf) {
  return docs.map((doc) => {
    if (!(doc.outstanding_minor > 0)) return doc;
    const due = module.exports.dueOf(doc, creditDaysOf(doc.party)); /* ACC-412: the ONE due-date reader */
    return Object.assign({}, doc, { due_date: due.due_date }, due.no_terms ? { no_terms: true } : null);
  });
}

/**
 * ⭐ FIN-72 · the SAME netted documents aged in DAYS PAST DUE (CBLedger.ageing, set 'followup' — engines v1.76.0: not_due · d0_30 · d31_60 · d61_90 · d90_plus,
 * due today = d0_30). → { ageing (the engine's answer), no_terms_by_party: { party → minor aged from the bill date for want of credit days } }.
 */
function followUp(docs, asOf, creditDaysOf, side) {
  const list = followDocs(docs, creditDaysOf),
    noTerms = Object.create(null);
  list.forEach((doc) => {
    if (doc.no_terms) noTerms[doc.party] = (noTerms[doc.party] || 0) + doc.outstanding_minor;
  });
  return { ageing: ledger().ageing(list, asOf, side === 'payable' ? 'payable' : 'receivable', { set: 'followup' }), no_terms_by_party: noTerms };
}

const { followKeys, followRow, followTotal } = require('./books-follow-rows')(ledger); /* lib/books-follow-rows: the follow-up bucket rows */
/** do the terms carry an early-payment offer: a pct and a number of days, both above 0 */
function hasEarlyTerms(terms) {
  return !!terms && Number(terms.pct) > 0 && Number(terms.within_days) > 0;
}
/**
 * ⭐ earlyOffer(bill, asOf, currency, early) — the early-pay discount on what a bill still needs, in money: CBReceivables.earlyDiscount (pct % off when
 * paid within within_days of the bill's date) on open_minor; `by` = the last day it holds. ONE helper for both sides: Payables (the supplier's offer
 * to us, books-payables) and Collections (our terms to the customer, routes/books.js /dues?finance=1). null when the terms carry no offer.
 * → { pct, within_days, by, valid, save_minor, pay_minor } — words are the caller's (each side speaks to a different person).
 */
function earlyOffer(bill, asOf, currency, early) {
  const terms = early || null;
  if (!hasEarlyTerms(terms) || !bill || !bill.date) return null;
  const scale = minorScale(currency),
    open = Number(bill.open_minor || 0);
  const discount = receivables().earlyDiscount({ date: bill.date, amount: open / scale, currency }, asOf, {
    on: true,
    pct: Number(terms.pct),
    within_days: Number(terms.within_days),
    currency
  });
  const save = discount && discount.eligible ? MoneyOps.majorToMinor(discount.amount, currency) : 0;
  return {
    pct: Number(terms.pct),
    within_days: Number(terms.within_days),
    by: addDays(bill.date, Number(terms.within_days)),
    valid: !!(discount && discount.eligible) && save > 0,
    save_minor: save,
    pay_minor: open - save
  };
}

/**
 * CB Finance · Collections — the interest a customer's overdue bills have earned, SHOWN and never posted (decision: interest is show-only).
 * One calculation: receivables.interestDue (major decimals in and out — converted here at the seam). The rate is the customer's TERMS
 * (lib/finance-terms.resolve: the party's own, else the shop default — set in CB Finance › Terms); never a constant (T1-FINREW FIN-R1).
 * `interest` = the resolved { on, rate_pct, grace_days } — rate_pct is % A YEAR (the Terms tab's "Rate % a year"); the engine takes a
 * month's rate, so rate_pm = rate_pct / 12. No terms, or interest off → null: nothing is guessed, the screen says "Not set" / "Off".
 */
function interestMinor(docs, asOf, currency, interest) {
  const terms = interest || null;
  if (!terms || terms.on !== true || !(Number(terms.rate_pct) > 0)) return null;
  const opt = { currency, on: true, rate_pm: Number(terms.rate_pct) / 12, grace_days: Number(terms.grace_days) || 0 }; /* sum-ok: an interest rate per month (rate percent over 12), a rate not a figure */
  const Receivables = receivables(),
    scale = minorScale(currency);
  let total = 0;
  (docs || []).forEach((item) => {
    const due = Receivables.interestDue({ balance: item.outstanding_minor / scale, due: item.due_date || item.date, currency }, asOf, opt);
    if (due && due.amount > 0) total = MoneyOps.addMinor(total, MoneyOps.majorToMinor(due.amount, currency), currency);
  });
  return total;
}
/** the code the screen branches on for interest: 'on' · 'off' (terms say off) · 'not_set' (no terms anywhere) */
function interestState(eff) {
  const i = eff && eff.interest;
  return !i || !i.value ? 'not_set' : i.value.on === true && Number(i.value.rate_pct) > 0 ? 'on' : 'off';
}
/**
 * the limit a customer has and whether the balance is over it — the resolved terms' limit (the party's own, else the shop default;
 * lib/finance-terms.limitCheck decides "over"); credit_limit_from: 'party' · 'shop' · null (not set). last_remind has no store yet (F5).
 */
function limitView(eff, r, currency) {
  const lim = eff && eff.credit_limit_minor ? eff.credit_limit_minor : { value: null, from: null };
  const c = require('./finance-terms').limitCheck(lim.value, r.balance_minor, 0, currency);
  return {
    credit_limit_minor: lim.value == null ? null : Number(lim.value),
    credit_limit_from: lim.value == null ? null : lim.from,
    over_limit: c.over,
    last_remind: null
  };
}

module.exports = {
  load,
  inject,
  reset,
  status,
  posting,
  packs,
  receivables,
  ledger,
  bookpack,
  period,
  chartRows,
  shopAccounts,
  packWith,
  interestMinor,
  interestState,
  limitView,
  groupCode,
  lineOf,
  balanceOf,
  itemOf,
  itemRow,
  dues,
  followRow,
  followTotal,
  followDocs, followKeys,
  dueOf: (doc, days) => require('./books-due').dueOf(doc, days, receivables().dueDate), /* ACC-412: the ONE due-date reader (lib/books-due) */
  billBands: (...asked) => require('./books-bill-bands').billBands(...asked), /* lib/books-bill-bands: the per-bill ageing */
  netOpen,
  openDocs,
  earlyOffer,
  ymd: readDate,
  addDays,
  addYears,
  addMonths,
  isMonthEnd,
  NAMES
};
