/**
 * books-dues.js — who owes whom, by age: the ONE dues read (REQ-MIS-SHOWCASE critic finding 8, A2).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      lateFromRows + lateOfCustomers (FW2-03: the customers' LATE money, the Dues needs.customer, read by Home and the To do) · controlTotals (the books' standing owed/owing) · receivableBills + foldByParty (the counter's per-customer balances) · read(handle, e, opts) (the parties' netted dues, ageing, needs, terms and payables inside the caller's handle) · agedTotals · sideGroups (the plain list's To collect / Advance paid / To pay heads) · owesNow + owingParties (the one "still owes") · pageExtras · termsFigures · termsReaders · earlyOfferRow · withBalanceWords
 * CALLED BY routes/books.js GET /dues · (the owner's overview read, A3)
 * FLOW      handle + request → each side's netted items → ageing + needs → one row per party (books-dues-rows) → names → both-sides netting → FX → payables → rows, biggest first
 * CARD      16-finance/receivables-and-payables
 * ⭐ MOVED, NOT COPIED: this is the body GET /dues ran in its route; what it answers is unchanged (tests/books-dues-core.test.cjs). The seat rule (forReader) stays with the caller.
 */
'use strict';
const SideItems = require('./books-side-items');
const Books = require('./books');
const Engines = require('./books-engines');
const MoneyOps = require('./books-money-ops');
const Store = require('./books-store');
const Needs = require('./books-needs');
const Rows = require('./books-dues-rows');
const BillBands = require('./books-bill-bands');
const PageLimit = require('./page-limit');
const PayPattern = require('./books-pay-pattern');
const { onList, overdueOn, lateRows, lateTotals, lateBandOf, lateOnly, lateHead, askRefusal } = require('./books-dues-late');

/**
 * ONE-FIGURE RC10 (28 Nov, drift exit): the books' standing "owed to you" / "you owe" is read in THIS file and nowhere else — docs/one-figure/dues-control.json guards it.
 * controlTotals = the two control accounts' net (the ledger is the books' truth; the party list is checked against it by controlOf, the difference SHOWN, never recomputed away).
 * → { to_collect_minor (debit balance of debtors, 0 when the shop has none), to_pay_minor (credit balance of creditors, as a positive) }. The Home Finance card reads it.
 */
/** the net (Dr +) of each side's "not named" ledgers: { creditors, debtors } — the ledgers come from books-unnamed-owed, the net read stays HERE (the one reader of the standing) */
async function unnamedNets(handle, e, chart, currency, day) {
  const ledgers = require('./books-unnamed-owed').holdingLedgersOf(chart),
    out = { creditors: 0, debtors: 0 };
  for (const side of Object.keys(out)) for (const held of await ledgerNets(handle, e, ledgers[side], day)) out[side] = MoneyOps.addMinor(out[side], held.net, held.ledger.currency || currency); /* a moved-in ledger keeps the shop's own currency (null on the row) */
  return out;
}
/** the net (Dr +) of each ledger of a list → [{ ledger, net }] — the one read of a ledger's standing (move-in's open-list door reads it too) */
async function ledgerNets(handle, e, ledgers, day) {
  const out = [];
  for (const ledger of ledgers) out.push({ ledger, net: Number(await Store.accountNet(handle, e, ledger.account_id, day)) });
  return out;
}
async function controlTotals(handle, e, currency, day) { /* `day` = the shop's today: the same figure as the trial balance and the Dues page on it */
  const chart = (await Store.accounts(handle, e)) || [];
  const netOf = async (role) => {
    const account = chart.find((item) => item.role === role);
    return account ? Store.accountNet(handle, e, account.account_id, day) : 0;
  };
  const unnamed = await unnamedNets(handle, e, chart, currency, day); /* what the old books did not name a party for: part of the books' standing, shown apart on the page */
  return { to_collect_minor: (await netOf('debtors')) + unnamed.debtors, to_pay_minor: -((await netOf('creditors')) + unnamed.creditors), unnamed_to_collect_minor: unnamed.debtors, unnamed_to_pay_minor: -unnamed.creditors };
}

/**
 * the shop's open RECEIVABLE bills, one row per (party, bill) — the counter's snapshot reads it for each customer's balance and open bills (MOVED from routes/till.js readDues, text unchanged).
 * A balance is the SUM(amount_minor) of the party's items, the same sum the dues list nets per party (netting moves money between bills, never between parties). Ordered oldest due first; `limit` cuts, the caller says so.
 * ⚠️ Receivable side only (a party who is also a supplier has payable rows that must not be added to what they owe); disputed = the LATEST dispute row (the table is insert-only).
 */
async function receivableBills(handle, e, limit) {
  return handle.query(
    `SELECT party_id, against_ref, SUM(amount_minor)::bigint AS balance_minor,
                    MIN(due_date) FILTER (WHERE ref_kind = 'bill') AS due_date,
                    MIN(doc_date) FILTER (WHERE ref_kind = 'bill') AS doc_date,
                    COALESCE((array_agg(status ORDER BY item_id DESC) FILTER (WHERE status IN ('disputed', 'undisputed')))[1] = 'disputed', false) AS disputed
               FROM party_item
              WHERE entity_id = $1 AND side = 'receivable'
              GROUP BY party_id, against_ref
             HAVING SUM(amount_minor) <> 0
              ORDER BY MIN(due_date) FILTER (WHERE ref_kind = 'bill') NULLS LAST, against_ref
              LIMIT $2`,
    [e, limit]
  );
}
/** the open bills of each party, folded: { party_id → { balance_minor, open_bills[] } } (a bill is listed only while it is owed) — MOVED from routes/till.js foldDues */
function foldByParty(rows) {
  const owed = {};
  for (const due of rows) {
    const key = String(due.party_id),
      mine = owed[key] || (owed[key] = { balance_minor: 0, open_bills: [] });
    mine.balance_minor += Number(due.balance_minor) || 0;
    if (Number(due.balance_minor) > 0)
      mine.open_bills.push({
        ref: due.against_ref,
        balance_minor: Number(due.balance_minor),
        /* ⚠️ `date` columns, read by the ledger's ONE date reader — toISOString() was the day before, east of UTC (critic M8) */
        due_date: Engines.ymd(due.due_date),
        date: Engines.ymd(due.doc_date),
        disputed: !!due.disputed
      });
  }
  return owed;
}

/**
 * R76: the early-pay offer the customer's TERMS make, in money, on the oldest netted bill still inside its window — books-engines.earlyOffer
 * (CBReceivables.earlyDiscount on what is owed). null = no offer in the terms, or none still valid; `words` are the shopkeeper's line.
 */
function earlyOfferRow(docs, asOf, currency, early) {
  const money = (minor) => require('../lib/bill-privacy').money(minor, currency);
  const open = (docs || []).filter((doc) => doc.outstanding_minor > 0 && !doc.disputed).sort((first, second) => String(first.date || '').localeCompare(String(second.date || '')));
  for (const doc of open) {
    const offer = Engines.earlyOffer({ date: doc.date, open_minor: doc.outstanding_minor }, asOf, currency, early);
    if (offer && offer.valid) return Object.assign(offer, { ref: doc.ref, words: 'Pays ' + money(offer.pay_minor) + ' by ' + Books.dateWords(offer.by) + ' · saves ' + money(offer.save_minor) });
  }
  return null;
}
/** FIN-R1 + R76: the figures a customer's TERMS put on a Collections row — interest SHOWN (never posted), its state code, and the early-pay offer */
function termsFigures(docs, asOf, currency, effective) {
  return {
    interest_minor: Engines.interestMinor(docs, asOf, currency, effective && effective.interest.value),
    interest_state: Engines.interestState(effective),
    early: earlyOfferRow(docs, asOf, currency, effective && effective.early.value)
  };
}
/**
 * FIN-R1 + FIN-72: the two readers of a customer's terms (null terms = not the Collections read): effOf(party) → what applies (own, else the shop's, else not set; null for a party
 * with no list row), and followOpt — the credit days a bill with NO due date is aged by in the follow-up view (the same resolver: own, else the shop's; a party with no list row has the shop's).
 */
function termsReaders(financeTerms, terms, supplierTerms) {
  const effOf = (pid) => {
    const ownTerms = terms && terms.by_party.get(String(pid));
    return ownTerms ? financeTerms.resolve(terms.shop, ownTerms) : null;
  };
  const creditDaysOf = (pid) => financeTerms.resolve(terms.shop, terms.by_party.get(String(pid)) || {}).credit_days.value;
  const supplierDaysOf = (pid) => financeTerms.resolve(supplierTerms.shop, supplierTerms.by_party.get(String(pid)) || {}).credit_days.value;
  return { effOf, followOpt: terms ? { creditDaysOf } : null, supplierOpt: supplierTerms ? { creditDaysOf: supplierDaysOf } : null }; /* ACC-412: a supplier's bill without a due date takes its own days, else the shop's */
}
/** W21: the aged table's total row per side, the SAME followTotal over the SAME follow_up (days past due: not_due · d0_30 · d31_60 · d61_90 · d90_plus); a side not asked for is null, never a zero */
function agedTotals(rows, sides, cur, notItemised) {
  const one = (want, role) => {
    if (!sides.includes(role)) return null;
    const mine = rows.map((row) => (row.side === 'both' && row.sides ? row.sides[want] : row.side === want ? row : null)).filter(Boolean); /* a both-sides party counts on each list with that list's own figure, so each total ties to its control ledger */
    const named = MoneyOps.sumMinor(mine, cur, (row) => row.balance_minor), /* the Total column's figure: the rows' balances, signed as the rows are (a supplier's is negative) */
      held = (notItemised && notItemised[role]) || 0; /* A0-5: the opening balance the old books named no party for (unnamedNets, the card's own reader), signed like the rows, 0 when none, never missing */
    return Object.assign(Engines.followTotal(mine), { balance_minor: named, not_itemised_minor: held, books_minor: MoneyOps.addMinor(named, held, cur) }); /* books_minor = named + not itemised: the figure that ties to the books' creditors / debtors group (when tb_control differs_minor is 0) */
  };
  return { customer: one('customer', 'debtors'), supplier: one('supplier', 'creditors') };
}
/**
 * CRM-PARTY-MONEY: the head over exactly the rows passed (a filtered CRM list), the books' own sum (MoneyOps.sumMinor, as agedTotals): AR and AP gross per control account, never netted into one number.
 * rows = party rows carrying the named figures; SIGNED halves are summed as they are (a customer advance and a supplier prepayment are negative and stay in the head), a null half (side not read) adds nothing; > 0 is only for the counts. → { owes_us_minor, we_owe_minor, count_customers, count_suppliers }
 */
function totalsOf(rows, cur) {
  const signed = (key) => MoneyOps.sumMinor(rows.filter((row) => row[key] != null), cur, (row) => row[key]); /* the SIGNED halves, nulls skipped, NO clamping: an advance (negative) stays in the head */
  return {
    owes_us_minor: signed('owes_us_minor'),
    we_owe_minor: signed('we_owe_minor'),
    count_customers: rows.filter((row) => Number(row.owes_us_minor) > 0).length,
    count_suppliers: rows.filter((row) => Number(row.we_owe_minor) > 0).length
  };
}
/** the ONE meaning of "still owes" for a customer's half: it holds a positive balance or a disputed amount (groupTotals' Collections heads and the pay-pattern owing filter both ask it, nobody restates it) */
function owesNow(row) {
  return MoneyOps.signMinor(row.balance_minor) === 1 || MoneyOps.signMinor(row.disputed_minor, { blank: 'zero' }) === 1; /* blank = nothing is disputed */
}
/** does this merged row's CUSTOMER half still owe (owesNow on that half)? a supplier-only row never does */
function owesAsCustomer(row) {
  const half = onList(row, 'customer');
  return !!half && owesNow(half);
}
/** the flag every /dues row carries for the web (`owes_now`), set by the one test above, filtered list or not */
const withOwesNow = (row) => Object.assign(row, { owes_now: owesAsCustomer(row) });
/** the pay-pattern list's filter (GET /dues?owing=1): only the parties whose customer half still owes, the read's own order kept; a supplier-only row, a settled or overpaid customer is not listed */
function owingParties(rows) {
  return rows.filter(owesAsCustomer);
}
/**
 * PG-1: the finance screens' GROUP HEADS over the WHOLE set, so the browser never adds a page: { key → { count, total_minor } }, every key present (an empty group is 0, never missing).
 * view 'collect' (Collections): customer half kept while it owes or is disputed; `over` when over its limit, else `coll`; the figure is the balance.
 * view 'pay' (Payables): supplier rows with bills or a hold; the key is the row's payable.group, the figure its payable.total_minor.
 */
function groupTotals(rows, currency, view) {
  const keys = view === 'pay' ? ['overdue', 'msme', 'week', 'later'] : ['over', 'coll'];
  const seen = rows.map((row) => onList(row, view === 'pay' ? 'supplier' : 'customer')).filter(Boolean).filter((row) => (view === 'pay' ? !!((row.payable && row.payable.bills && row.payable.bills.length) || Number(row.disputed_minor)) : owesNow(row)));
  const keyOf = (row) => (view === 'pay' ? (row.payable && row.payable.group) || 'later' : row.over_limit ? 'over' : 'coll');
  const figureOf = (row) => (view === 'pay' ? Number((row.payable && row.payable.total_minor) || 0) : Number(row.balance_minor || 0));
  const out = {};
  keys.forEach((key) => {
    const mine = seen.filter((row) => keyOf(row) === key);
    out[key] = { count: mine.length, total_minor: MoneyOps.sumMinor(mine, currency, figureOf) };
  });
  return out;
}
/** the page's needs per side over the WHOLE set: a side not asked for is null, never a zero (MOVED from the route, text unchanged) */
function needsBySide(rows, sides) {
  return {
    customer: sides.includes('debtors') ? Needs.sumNeeds(rows.map((row) => onList(row, 'customer')).filter(Boolean)) : null, /* each list's own half: a both-sides party's two are never added */
    supplier: sides.includes('creditors') ? Needs.sumNeeds(rows.map((row) => onList(row, 'supplier')).filter(Boolean)) : null
  };
}
/**
 * FW2-03: what customers owe that is LATE, said by the Dues page's own needs.customer: lateFromRows is needsBySide over the rows of ONE read, lateOfCustomers is that read. Home's Finance card and the To do row take it from here and add nothing up.
 * → { needs (needs.customer: overdue, overdue_minor, parties, bills…), rows (the customer rows with something overdue, biggest late first) }
 */
const lateFromRows = (rows) => needsBySide(rows, ['debtors']).customer;
async function lateOfCustomers(handle, e, req, asOf, partyNames) {
  const { rows } = await read(handle, e, { req, fin: false, pay: false, sides: ['debtors'], asOf, partyNames: partyNames || (async () => new Map()) });
  return { needs: lateFromRows(rows), rows: lateRows(rows, 'customer') }; /* the one rule for late, biggest first */
}
/** the rows the list shows: all of them, with ?owing=1 only who still owes (owingParties), with ?late= only who is late in that band */
function listOf(rows, query) {
  return lateOnly(query.owing === '1' ? owingParties(rows) : rows, query.late);
}
/** which plain-list head a merged row sits under (the web's To collect / Advance paid / To pay): a supplier row is To pay, or Advance paid when the shop has paid ahead (positive); a customer row is To collect, or customers paid ahead (cadv) when overpaid; a both-sides row follows its net's sign */
function sideKeyOf(row) {
  if (row.side === 'supplier') return MoneyOps.signMinor(row.balance_minor) === 1 ? 'adv' : 'pay';
  if (row.side === 'customer') return MoneyOps.signMinor(row.balance_minor) === -1 ? 'cadv' : 'rcv'; /* a customer who paid ahead is owed BY the shop: his own head, not counted among those who owe (DUES-CREDIT-SIDE-1) */
  return MoneyOps.signMinor(row.balance_minor) === -1 ? 'pay' : 'rcv';
}
/**
 * the plain /dues list's GROUP HEADS over the WHOLE set, so the browser never adds rows: { rcv, cadv, adv, pay } each { count, total_minor } (the rows' own signed balances, MoneyOps.sumMinor), every key present, an empty group 0.
 * The four nets add up to the answer's total_minor (tests/books-dues-units.test.cjs, hand cases). A both-sides row sits whole under ONE head by its net's sign, so these counts can differ from aged_totals/groups, which split it by halves: never cross-compare them.
 */
function sideGroups(rows, currency) {
  const out = {};
  ['rcv', 'cadv', 'adv', 'pay'].forEach((key) => {
    const mine = rows.filter((row) => sideKeyOf(row) === key);
    out[key] = { count: mine.length, total_minor: MoneyOps.sumMinor(mine, currency, (row) => Number(row.balance_minor || 0)) };
  });
  return out;
}
/**
 * FIN-250: owed · paid ahead · net of ONE side for the page's line, from that side's two HEADS (a party that is both sits whole under one head, as the reader sees the groups), never from total_minor, which holds both sides.
 * → { customer, supplier }, each { owed_minor, paid_ahead_minor, net_minor } in the side's own sense (net = owed - paid ahead: customers owing the shop, the shop owing suppliers; below zero when more is paid ahead), null for a side not read.
 */
function sideNets(groups, sides, currency) {
  const one = (role, owedKey, paidKey, sense) => {
    if (!sides.includes(role)) return null;
    const turned = (minor) => (sense > 0 ? minor : 0 - minor); /* sum-ok: the side's own sense, a sign only */
    const owed = groups[owedKey].total_minor, paid = groups[paidKey].total_minor;
    return { owed_minor: turned(owed), paid_ahead_minor: 0 - turned(paid), net_minor: turned(MoneyOps.addMinor(owed, paid, currency)) };
  };
  return { customer: one('debtors', 'rcv', 'cadv', 1), supplier: one('creditors', 'pay', 'adv', -1) };
}
/**
 * FIN-250, one name one figure: what a side OWES with nobody's money paid ahead taken off ("Customers owe you" 1,000.00, not the 900.00 net): the books' standing for that side (controlTotals, the not-named ledgers inside it)
 * with the side's paid ahead put back. side = one of sideNets(); no side read → nothing is added, so the reader says nothing.
 */
function owedApart(standingMinor, side, currency) {
  return side ? { owed_minor: MoneyOps.addMinor(standingMinor, side.paid_ahead_minor, currency), paid_ahead_minor: side.paid_ahead_minor } : {};
}
/**
 * PG-1: ONE page of the party rows (the whole set was built, netted and totalled first: every total beside the page is the whole set's). pg = the route's page-limit.firstPageOf (limit 1-200, default 100); after = the row offset to
 * start at (a whole number), else the page's own offset → { parties, total, limit, more, next } — `next` is the ?after= of the following page, null on the last (the till's shape, page-limit.peek). The caller sorts first (read: |balance|, party_id, side).
 */
function pageOfParties(rows, pg, after) {
  const start = after != null ? Number(after) : pg.offset;
  const cut = PageLimit.peek(rows.slice(start, start + pg.limit + 1), pg.limit, () => String(start + pg.limit));
  return { parties: cut.rows, total: rows.length, limit: pg.limit, more: cut.more, next: cut.next };
}

/** what sits beside the parties on the page: the Payables total (F4) and, on a Collections read, the follow-up total (FIN-72: what customers owe, by days late — a supplier row adds nothing) — nothing else is added */
function pageExtras(collections, payables, rows, sides, cur, notItemised) {
  return Object.assign({}, payables ? { payables, groups: groupTotals(rows, cur, 'pay') } : collections ? { groups: groupTotals(rows, cur, 'collect') } : {}, collections ? { follow_up_total: Engines.followTotal(rows.filter((row) => row.side !== 'supplier')) } : {}, { aged_totals: agedTotals(rows, sides, cur, notItemised), side_groups: sideGroups(rows, cur), side_net: sideNets(sideGroups(rows, cur), sides, cur) });
}
/** FIN-60: a /dues row with its standing in words, the payment outcome's own function (Books.owesWords; + they owe you) — said once the rows are netted */
const withBalanceWords = (currency) => (row) => Object.assign(row, { balance_words: Books.owesWords(row.balance_minor, currency) });

/** the shop's chart account of one role (debtors | creditors); undefined when the books have none */
const accountOf = (chart, role) => chart.find((account) => account.role === role);

/**
 * FIN-new-1 (decided by practice: Xero, QuickBooks and SAP age by document date): "as at asOf" is every document DATED on or before asOf, and every payment dated on or before it —
 * the row's own day (party_item.doc_date), never the moment it was recorded. A row with no document date falls back to the shop's day of its recording (one moment compared, PERF1).
 */
function asOfFilter(asOf, shopSetting) {
  const cutoff = Date.parse(require('../lib/books-hooks').dayBounds(asOf, shopSetting).to);
  return (item) => (item.date ? String(item.date) <= asOf : new Date(item.created_at).getTime() < cutoff);
}

/** FIN-R1 + W15-94: the customer terms are read on EVERY dues read (not only Collections), so a bill with no due date ages by the same credit days on every screen */
async function termsOf(handle, e, sides) {
  const FinanceTerms = require('../lib/finance-terms');
  const terms = sides.includes('debtors') ? await FinanceTerms.customerTerms(handle, e) : null;
  const supplier = sides.includes('creditors') ? await FinanceTerms.supplierTerms(handle, e) : null;
  return termsReaders(FinanceTerms, terms, supplier);
}

/** GROWTH5Y: "as at today" reads the OPEN documents only (a paid bill and its receipts are not read); a past day reads every row, as a bill paid since was open then */
async function sideItems(handle, e, ctx, account) {
  const rows = await SideItems.read(handle, e, ctx.books, ctx.asOf, account.account_id, true, ctx.partyIds, !!ctx.pattern && account.role === 'debtors'); /* a pay pattern reads the settled bills too */
  return rows.map(Engines.itemOf).filter(ctx.onOrBefore);
}

/** W15-114: who needs you, and why — ONE read per side (lib/books-needs: the flag, the open marks, the bill's own age), the party's counts beside its balance */
async function needsOfSide(handle, e, ctx, role, items, dues, docsOf) {
  const { req } = ctx;
  const entryOfRef = new Map(items.filter((item) => item.ref === item.against_ref && item.entry_id).map((item) => [String(item.ref), item.entry_id]));
  const everyDoc = [...docsOf.values()].reduce((all, docs) => all.concat(docs), []);
  const billAge = Engines.billBands(everyDoc, ctx.asOf, ctx.ageOpts(role).creditDaysOf, role === 'creditors' ? 'payable' : 'receivable');
  const flagged = everyDoc.map((doc) => ({
    ref: doc.ref, party: doc.party, entry_id: entryOfRef.get(String(doc.ref)) || null, owed_minor: doc.outstanding_minor, disputed: !!((dues.outstanding.by_ref[doc.ref] || doc).disputed),
    no_terms: !!(billAge[doc.ref] && billAge[doc.ref].no_terms), days_overdue: billAge[doc.ref] ? billAge[doc.ref].days_late : null, overdue: !!(billAge[doc.ref] && billAge[doc.ref].overdue)
  }));
  return Needs.partyNeeds(handle, e, req, { pack: Books.packOf(req.books), cur: ctx.currency, supplier: role === 'creditors' }, flagged);
}

/** Journey 11: how each customer pays, from the same netted documents the rows read (only when asked, never the supplier side: a cost figure); null otherwise */
function patternsOfSide(ctx, role, dues) {
  return ctx.pattern && role === 'debtors' ? PayPattern.patternsOf(dues, { asOf: ctx.asOf, creditDaysOf: ctx.ageOpts(role).creditDaysOf, side: 'receivable', openByRef: dues.open.by_ref }) : null;
}

/** the party's pattern on its row (a party with no bill has the empty one: no_history); nothing when no pattern was asked */
function withPattern(row, pattern, partyId) {
  if (pattern) row.pattern = pattern.get(String(partyId)) || PayPattern.patternOf([], []);
}

/** one side's rows into the lookup (key partyId|role); returns the side's items (the creditors' are the payables' input) */
async function readSide(handle, e, ctx, role, account, lookup) {
  const items = await sideItems(handle, e, ctx, account);
  const dues = Engines.dues(items, ctx.asOf, role === 'creditors' ? 'payable' : 'receivable', Object.assign({ pack: Books.packOf(ctx.books) }, ctx.ageOpts(role)));
  const docsOf = Rows.openDocsByParty(dues.open.by_ref || {}); /* the NETTED bills — the one due figure */ ctx.openDocs = require('./books-credit-calendar').billsFor(ctx, role, docsOf, ctx.openDocs);
  const needs = ctx.needsOf ? await ctx.needsOf(handle, e, ctx, role, items, dues, docsOf) : { by_party: new Map() }; /* CRM asks for no marks: an empty needs map */
  if (ctx.named) ctx.late[role] = lateOfSide(ctx, role, docsOf);
  ctx.listTotal[role] = MoneyOps.sumMinor(Object.values(dues.outstanding.by_party || {}), ctx.currency, (open) => Number(open || 0)) * (role === 'creditors' ? -1 : 1); /* the side's own list total, signed as the rows are */
  const pattern = patternsOfSide(ctx, role, dues);
  const partyIds = Object.keys(dues.ageing.by_party || {}).concat(Object.keys(dues.outstanding.by_party || {}));
  partyIds.forEach((partyId) => {
    if (ctx.wanted && !ctx.wanted.has(String(partyId))) return; /* a linked party read only to keep an allocation whole */
    if (lookup.has(partyId + '|' + role)) return;
    const docs = docsOf.get(String(partyId)) || [];
    const row = Rows.partyRow(ctx, role, partyId, dues, docs, needs);
    if (!row) return;
    if (ctx.fin && role === 'debtors') Object.assign(row, termsFigures(docs, ctx.asOf, ctx.currency, ctx.effOf(partyId)));
    withPattern(row, pattern, partyId);
    lookup.set(partyId + '|' + role, row);
  });
  return items;
}

/** CRM-PARTY-MONEY: each party's oldest REAL due day and no-terms flag on one side, the books' own bill bands (the /dues and party-bills reader), one pass for the side */
function lateOfSide(ctx, role, docsOf) {
  const docs = [...docsOf.values()].flat();
  const side = role === 'creditors' ? 'payable' : 'receivable';
  return BillBands.lateByParty(docs, Engines.billBands(docs, ctx.asOf, ctx.ageOpts(role).creditDaysOf, side));
}

/** one row per party: a party on both lists nets (what they owe you less what you owe them) */
function onePerParty(lookup, names, ctx) {
  const rows = new Map();
  for (const row of lookup.values()) {
    const party = names.get(String(row.party_id)) || {};
    const have = rows.get(row.party_id);
    if (!have) rows.set(row.party_id, Object.assign({ party_no: party.party_no || null, name: party.nickname || party.name || null }, row, ctx.fin ? Engines.limitView(ctx.effOf(row.party_id), row, ctx.currency) : {}));
    else Rows.mergeSides(have, row, ctx.fin ? ctx.effOf(row.party_id) : null, ctx.fin, ctx.currency);
  }
  return rows;
}

/** FX1: the foreign-currency balances beside the books' figure (b392; one grouped read; absent before b392 and for a party with none) */
async function addForeign(handle, e, ctx, chart, rows) {
  if (!(await Store.fxLinesReady())) return;
  const ids = ctx.sides.map((role) => (accountOf(chart, role) || {}).account_id).filter(Boolean);
  const foreign = ids.length ? await Store.foreignBalances(handle, e, { asOf: ctx.asOf, functional: ctx.currency, account_ids: ids }) : [];
  Rows.mergeForeign(rows, foreign, ctx.currency);
}

/** the payables total and each party's payable standing (F4); returns { total_minor } and sets row.payable */
async function addPayables(handle, e, ctx, chart, rows, names, payableItems) {
  const BooksPayables = require('../lib/books-payables');
  const more = await BooksPayables.read(handle, e);
  const billNos = await require('./books-bill-ref').shownRefs(handle, e, payableItems); /* FIN-173: every bill's number in two reads (not one per row), the ONE reader debit notes use */
  const view = BooksPayables.view({
    asOf: ctx.asOf,
    currency: ctx.currency,
    country: ctx.req.books && ctx.req.books.country,
    payable_items: payableItems,
    bill_nos: billNos,
    creditDaysOf: ctx.ageOpts('creditors').creditDaysOf, /* the suppliers' days Dues ages by: one reader for Payables and Who owes whom */
    cheques: more.cheques,
    names,
    msme: more.msme,
    terms: more.terms,
    chart
  });
  for (const row of rows.values()) row.payable = view.by_party[String(row.party_id)] || null;
  return { total_minor: view.total_minor, held_minor: view.held_minor, held_bills: view.held_bills, sets: view.sets };
}

/**
 * ⭐ DRIFT 8 · the HELD (disputed) payable bills, { minor, bills } or null when the creditors were not read: the Payables page's total leaves them out and the Overview's To pay counts them,
 * so both say the held line beside the figure. ONE reader (books-payables.heldFrom over datedSide('out')): the Payables view's own answer when it was built, else the same reader on the same items (the cheques read once).
 */
async function heldPayables(handle, e, ctx, payables, payableItems) {
  if (payables) return { minor: payables.held_minor, bills: payables.held_bills };
  const BooksPayables = require('../lib/books-payables');
  return BooksPayables.heldOf({ asOf: ctx.asOf, currency: ctx.currency, payable_items: payableItems, creditDaysOf: ctx.ageOpts('creditors').creditDaysOf, cheques: await BooksPayables.chequesHeld(handle, e) });
}

/**
 * FC-M10: each side's list total beside the trial balance's debtors / creditors control (the ONE trial-balance calculation, Books.trialBalance), the difference named:
 * { customer, supplier } each { list_minor, tb_minor, differs_minor } signed as the rows are (a supplier's is negative); differs_minor = list less trial balance, 0 = agrees; a side not asked for is null.
 */
async function controlOf(handle, e, ctx, chart) {
  const trialBal = await Books.trialBalance(handle, e, ctx.asOf),
    unnamed = await unnamedNets(handle, e, chart, ctx.currency, ctx.asOf);
  const balanceOf = (role) => {
    const account = ctx.sides.includes(role) && accountOf(chart, role);
    if (!account) return null;
    const row = (trialBal.rows || []).find((line) => String(line.code) === String(account.code)) || {};
    const tbMinor = MoneyOps.diffMinor(row.debit_minor, row.credit_minor, ctx.currency); /* a debtor's balance is a debit, a creditor's a credit: the rows' own sign */
    const listMinor = ctx.listTotal[role] || 0;
    return { code: account.code /* NOPR9 R5#14: the control account a party figure opens its ledger on (GET /ledger/:code?party=), so no screen guesses a chart code */, list_minor: listMinor, tb_minor: tbMinor, differs_minor: MoneyOps.diffMinor(listMinor, tbMinor, ctx.currency), unnamed_minor: unnamed[role] || 0 /* signed like tb_minor (a supplier's is negative): not in list, not in differs */ };
  };
  return { customer: balanceOf('debtors'), supplier: balanceOf('creditors') };
}

/** the CUSTOMER half's disputed part of a merged party row (DISP-G1): null when the customers were not read, 0 when the party has no customer half */
function customerDisputed(row, ctx) {
  if (!ctx.sides.includes('debtors')) return null; /* the customers were not read: unknown, never 0 */
  if (row.sides && row.sides.customer) return row.sides.customer.disputed_minor;
  return row.side === 'customer' ? row.disputed_minor : 0;
}
/**
 * CRM-PARTY-MONEY: the named figures of one merged party row, made HERE and nowhere else (the CRM, the customers/suppliers panes and the group head read them, never add):
 * owes_us_minor (the customer half, SIGNED: an advance is negative), we_owe_minor (minus the supplier half), net_minor (the merged balance_minor, not recomputed), net_label (Books.owesWords),
 * and each side's oldest real due day + no-terms flag. A side the reader read and found settled is 0; a side it did not read is null. Only when ctx.named; GET /dues never carries them.
 */
function figuresOf(row, ctx) {
  const half = (role, name) => (!ctx.sides.includes(role) ? null : row.sides && row.sides[name] ? row.sides[name].balance_minor : row.side === name ? row.balance_minor : 0);
  const customer = half('debtors', 'customer'),
    supplier = half('creditors', 'supplier');
  const late = (role) => (ctx.late[role] && ctx.late[role].get(String(row.party_id))) || { oldest_due: null, no_terms: false };
  const cLate = late('debtors'),
    sLate = late('creditors');
  return Object.assign(row, {
    owes_us_minor: customer,
    we_owe_minor: supplier === null ? null : -supplier || 0,
    net_minor: row.balance_minor,
    net_label: Books.owesWords(row.balance_minor, ctx.currency),
    customer_oldest_due: cLate.oldest_due,
    customer_no_terms: !!cLate.no_terms,
    customer_oldest_days: cLate.oldest_days || null, /* the days of that oldest late bill (books-bill-bands), so no screen counts days itself */
    supplier_oldest_due: sLate.oldest_due,
    supplier_no_terms: !!sLate.no_terms,
    customer_disputed_minor: customerDisputed(row, ctx) /* DISP-G1: the customer half's disputed part, the figure /dues shows, never the merged one */
  });
}

/**
 * ⭐ THE PER-PARTY CORE of the dues read (CRM-PARTY-MONEY): each side's netted items → ageing → one row per party, a party on both lists merged, foreign balances added. Takes the shop's `books`
 * setting, never a request. opts: { books, asOf, sides, partyIds (narrow the read to these parties), partyNames(handle, e, ids) → Map, needsOf (the marks reader, or null), named (add the named figures) }.
 * `read` below calls it with the marks reader; the CRM calls it with none. → { rows: Map party_id → row, chart, ctx, payableItems, names }
 */
async function partyDues(handle, e, opts) {
  const { sides, asOf, books } = opts;
  const chart = await Store.accounts(handle, e);
  const readers = await termsOf(handle, e, sides);
  const noDays = { creditDaysOf: () => null }; /* a supplier's bill is aged by its own due date (the books write one), never by the shop's customer terms */
  const ctx = {
    req: opts.req, books, fin: opts.fin, sides, asOf, effOf: readers.effOf, currency: Books.curOf(books), onOrBefore: asOfFilter(asOf, books), needsOf: opts.needsOf || null,
    partyIds: opts.partyIds || null, wanted: opts.partyIds ? new Set(opts.partyIds.map(String)) : null, named: !!opts.named, pattern: !!opts.pattern, byDay: !!opts.byDay, late: {},
    ageOpts: (role) => (role === 'debtors' ? readers.followOpt || noDays : readers.supplierOpt || noDays), listTotal: {}
  };
  const lookup = new Map();
  let payableItems = [];
  for (const role of sides) {
    const account = accountOf(chart, role);
    if (!account) continue;
    const items = await readSide(handle, e, ctx, role, account, lookup);
    if (role === 'creditors') payableItems = items;
  }
  /* the names of the parties with dues — PERF1: only those, read from the shop's own lists (never the platform's identities) */
  const names = await opts.partyNames(handle, e, Array.from(lookup.values()).map((item) => item.party_id).concat(payableItems.map((item) => item.party)));
  const rows = onePerParty(lookup, names, ctx);
  await addForeign(handle, e, ctx, chart, rows);
  if (ctx.named) for (const row of rows.values()) figuresOf(row, ctx);
  return { rows, chart, ctx, payableItems, names };
}

/**
 * read(handle, e, opts) → { rows, payables, held, tbControl } — opts: { control (FC-M10: add the trial-balance control), req (the request: the shop's books, its clock, the marks door), fin, pay, sides (['debtors'] | ['creditors'] | both), asOf, partyNames(handle, e, ids) → Map }.
 * One read inside the caller's handle; the rows are the page's parties, the biggest first.
 */
async function read(handle, e, opts) {
  const { req, sides, asOf, partyNames } = opts;
  const { fin: withFinance, pay: withPayables } = opts;
  let debtorItems = [];
  const needsOf = (...args) => {
    if (args[3] === 'debtors') debtorItems = args[4]; /* the customers' open items, kept for a search by bill number */
    return needsOfSide(...args);
  };
  const { rows, chart, ctx, payableItems, names } = await partyDues(handle, e, { req, books: req.books, fin: withFinance, sides, asOf, partyNames, needsOf, pattern: opts.pattern, byDay: opts.byDay });
  if (opts.billSearch || opts.billNos) await require('./dues-list-read').addBillNos(handle, e, rows, { debtorItems, payableItems, asked: opts.billNos });
  const payables = withPayables ? await addPayables(handle, e, ctx, chart, rows, names, payableItems) : null;
  const held = sides.includes('creditors') ? await heldPayables(handle, e, ctx, payables, payableItems) : null;
  const shown = Array.from(rows.values()).map(withBalanceWords(ctx.currency)).map(withOwesNow);
  /* AC-F-02: a party whose document a locked month moved says so on its row, in the entry's own words (one sentence for every view) */
  const moved = await Store.movedByLock(handle, e);
  if (moved.length) shown.forEach((row) => { const hit = moved.find((item) => item.party_id && String(item.party_id) === String(row.party_id)); if (hit) row.posting_note = hit.entry_no + ' · ' + hit.words; });
  const tbControl = opts.control ? await controlOf(handle, e, ctx, chart) : undefined;
  const notItemised = await unnamedNets(handle, e, chart, ctx.currency, ctx.asOf); /* A0-5: the ageing total names what the old books left unnamed, from the one reader the card uses */
  return { calendar: require('./books-credit-calendar').forDues(opts.byDay, ctx, asOf, names, ctx.openDocs), notItemised, rows: require('../lib/upi-waiting').quietRows(shown, e, withFinance).sort((first, second) => Math.abs(second.balance_minor) - Math.abs(first.balance_minor) || String(first.party_id).localeCompare(String(second.party_id)) || String(first.side).localeCompare(String(second.side))), payables, held, tbControl };
}
/** the sides a GET /dues asks for: the one named, else both; null for a word that is neither */
const sidesOf = (side) => (side === 'customer' ? ['debtors'] : side === 'supplier' ? ['creditors'] : side ? null : ['debtors', 'creditors']);
/** CB Finance · Payables (F4): the finance view of the supplier side */
const isPayables = (withFinance, side) => withFinance && side === 'supplier';
/**
 * ?finance=1 (CB Finance · Collections) adds credit_limit_minor · credit_limit_from · over_limit · interest_minor · interest_state · last_remind. Owner only, the server decides.
 * The limit and the interest rate are the customer's TERMS (FIN-R1): own, else the shop default, else not set: credit_limit_from null / interest_state 'not_set' (interest_minor null)
 * is the code the screen paints "Not set" from.
 */
/** the 403 a seat gets that may not see ?finance=1 (the owner's or the accountant's): in the words of the side asked */
function financeRefusal(side) {
  const no = side === 'supplier' ? "Only the owner or the shop's accountant may see what you owe." : "Only the owner or the shop's accountant may see collections.";
  return { status: 403, code: 'OWNER_ONLY', detail: no, legacy: { error: no, message: no } };
}
module.exports = { ledgerNets, unnamedNets, sidesOf, isPayables, financeRefusal, pageOfParties, groupTotals, sideGroups, sideNets, owedApart, owesNow, owesAsCustomer, withOwesNow, owingParties, listOf, needsBySide, lateFromRows, lateOfCustomers, onList, lateBandOf, lateHead, lateRows, lateTotals, askRefusal, overdueOn, read, partyDues, figuresOf, totalsOf, controlTotals, receivableBills, foldByParty, agedTotals, pageExtras, controlOf, termsFigures, termsReaders, earlyOfferRow, withBalanceWords };
