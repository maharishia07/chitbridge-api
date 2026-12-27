/**
 * books-dues-rows.js — the per-party row of the dues read: build it from one side's ageing, merge a party's two sides into one row (split out of books-dues.js, behaviour unchanged).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      openDocsByParty · partyRow(ctx, role, partyId, dues, docs, needs) · mergeSides(into, other, effectiveTerms, withTerms, currency) · mergeForeign(rows, foreignBalances, currency)
 * CALLED BY lib/books-dues.js read (the one dues read)
 * FLOW      one side's netted dues + needs → partyRow → the lookup of rows → mergeSides folds a party on both lists into one row → mergeForeign adds the foreign-currency balances
 * CARD      16-finance/receivables-and-payables
 */
'use strict';
const Books = require('./books');
const Engines = require('./books-engines');
const BillBands = require('./books-bill-bands');
const MoneyOps = require('./books-money-ops');
const Needs = require('./books-needs');

/** PERF1: each party's open documents, grouped ONCE — the filter over every document ran once per party (251 × 15k at 100k lines) */
function openDocsByParty(byRef) {
  const docsOf = new Map();
  Object.keys(byRef).forEach((ref) => {
    const doc = byRef[ref];
    if (!(doc.outstanding_minor > 0)) return;
    const partyId = String(doc.party);
    if (!docsOf.has(partyId)) docsOf.set(partyId, []);
    docsOf.get(partyId).push(doc);
  });
  return docsOf;
}

/** the oldest due date (else document date) among a party's open documents; null when it has none */
function oldestDueOf(docs, creditDaysOf) {
  return (
    docs
      .map((doc) => Engines.dueOf(doc, creditDaysOf(doc.party)).due_date) /* ACC-412: the ONE due-date reader, fed the days the side's ageing uses (the netted docs are raw: no due date is filled yet) */
      .filter(Boolean)
      .sort()[0] || null
  );
}

/** ADDITIVE keep: web main still reads p.buckets (cap-books.js); the SAME ageing as before, filled from the dues' ageing, signed by side */
function bucketsOf(aged, sign) {
  const buckets = {};
  Object.keys(aged.undisputed || {}).forEach((key) => {
    buckets[key] = sign * ((aged.undisputed[key] || 0) + ((aged.disputed || {})[key] || 0));
  });
  return buckets;
}

/** a party that owes nothing and holds nothing open: no open amount, no open document, nothing aged (E15) */
const isSettled = (open, docs, aged) => open === 0 && !docs.length && !Number(aged.total_minor || 0);
/** FIN-15: what this party paid on account that no bill took (netOpen's unapplied_by_party, the ONE figure), in minor units; 0 when none */
function advanceOf(dues, partyId) {
  const unapplied = (dues.open && dues.open.unapplied_by_party) || {};
  return Number(unapplied[partyId] || 0);
}
/** only the customers-who-owe page (GET /dues?list=1) asks for the days per age: no other answer gains a key */
const listsCustomers = (ctx, role) => role === 'debtors' && !!(ctx.req && ctx.req.query && ctx.req.query.list === '1');
/** this party's days per late age and open bill count, by the one ageing per bill, from the documents already read */
const lateDaysOf = (ctx, docs) => BillBands.lateDaysByAge(docs, Engines.billBands(docs, ctx.asOf, ctx.ageOpts('debtors').creditDaysOf, 'receivable'));

/**
 * one party's row on one side, or null when the party owes nothing and holds nothing open (E15: all bills settled is not a row of Who owes whom).
 * ctx: { currency }; role 'debtors' | 'creditors'; dues = books-engines dues(); needs = the side's partyNeeds() read.
 */
function partyRow(ctx, role, partyId, dues, docs, needs) {
  const sign = role === 'creditors' ? -1 : 1;
  const aged = dues.ageing.by_party[partyId] || { undisputed: {}, disputed: {}, total_minor: 0 };
  const open = Number((dues.outstanding.by_party || {})[partyId] || 0);
  if (isSettled(open, docs, aged)) return null;
  const disputed = MoneyOps.sumMinor(Object.keys(aged.disputed || {}), ctx.currency, (key) => aged.disputed[key]);
  const row = {
    party_id: partyId,
    side: role === 'creditors' ? 'supplier' : 'customer',
    balance_minor: sign * open,
    oldest_due: oldestDueOf(docs, ctx.ageOpts(role).creditDaysOf),
    disputed_minor: sign * disputed,
    advance_minor: advanceOf(dues, partyId), /* FIN-15: paid on account, no bill took it (netOpen's unapplied_by_party, the ONE figure): a magnitude; the shop's advance to a supplier on that side */
    buckets: bucketsOf(aged, sign)
  };
  row.follow_up = Engines.followRow(dues.follow, partyId); /* W15-94: the ONE ageing — days past due, both sides, every read */
  row.needs = Object.assign(Needs.empty(), needs.by_party.get(String(partyId)) || {});
  if (listsCustomers(ctx, role)) Object.assign(row, lateDaysOf(ctx, docs));
  return row;
}

/** one list's own figures of a party, a copy taken before the net folds into the row (sides.customer / sides.supplier of a both-sides row) */
function sideHalf(row) {
  return { balance_minor: row.balance_minor, disputed_minor: row.disputed_minor, oldest_due: row.oldest_due, buckets: Object.assign({}, row.buckets), follow_up: row.follow_up, needs: row.needs && Object.assign({}, row.needs) /* each list's own late money: the merged needs add both lists */ };
}

/** a party on both lists nets: what they owe you less what you owe them (the customer half is what the follow-up ages) */
function mergeSides(into, other, effective, withTerms, currency) {
  into.sides = Object.assign(into.sides || {}, { [into.side]: sideHalf(into) }, { [other.side]: sideHalf(other) }); /* each list's own figure BEFORE the net (the aged tables and their totals read these; the net is only the CRM's one number) */
  into.balance_minor = MoneyOps.addMinor(into.balance_minor, other.balance_minor, currency);
  into.disputed_minor = MoneyOps.addMinor(into.disputed_minor, other.disputed_minor, currency);
  into.advance_minor = MoneyOps.addMinor(into.advance_minor, other.advance_minor, currency);
  Object.keys(other.needs).forEach((key) => (into.needs[key] = (into.needs[key] || 0) + other.needs[key])); /* what needs you on either list */
  into.side = 'both';
  if (other.side === 'customer') into.follow_up = other.follow_up; /* a both-sides row ages what the customer half owes (as before) */
  into.oldest_due = [into.oldest_due, other.oldest_due].filter(Boolean).sort()[0] || null;
  Object.keys(other.buckets).forEach((key) => {
    into.buckets[key] = (into.buckets[key] || 0) + other.buckets[key];
  });
  if (withTerms) mergeTerms(into, other, effective, currency);
}

/** the customer terms' figures of a both-sides row: interest adds (SHOWN, never posted), the limit view is read again on the netted row */
function mergeTerms(into, other, effective, currency) {
  if (other.interest_minor != null) {
    into.interest_minor = MoneyOps.addMinor(into.interest_minor || 0, other.interest_minor, currency);
    into.interest_state = other.interest_state;
  }
  Object.assign(into, Engines.limitView(effective, into, currency));
}

/** FX1: a party with a foreign-currency balance shows it beside the books' figure — "USD 1,000 · ₹83,250"; rows = Map(party_id → row) */
function mergeForeign(rows, foreignBalances, currency) {
  for (const line of foreignBalances) {
    const row = rows.get(line.party_id);
    if (!row) continue;
    const have = (row.foreign = row.foreign || []).find((item) => item.currency === line.txn_currency);
    if (have) {
      have.balance_minor = MoneyOps.addMinor(have.balance_minor, line.txn_minor, line.txn_currency);
      have.carried_minor = MoneyOps.addMinor(have.carried_minor, line.fn_minor, currency);
    } else row.foreign.push({ currency: line.txn_currency, balance_minor: line.txn_minor, carried_minor: line.fn_minor });
  }
}

module.exports = { oldestDueOf, openDocsByParty, partyRow, mergeSides, mergeForeign };
