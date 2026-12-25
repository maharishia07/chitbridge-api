'use strict';
// CALLED BY lib/books-risk-route.js (the read) - REQ-RISK-COMPLIANCE step 1
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/risk-view.js - Risk & Compliance: five kinds gathered from the reads that already own each figure. It adds no figure but the late count and the earliest coming date.
 * OWNS      the five kinds and their order (KINDS) · view() (state per check, items with a stable key, the summary) · ownerOnly() (step 1: the owner alone)
 * FLOW      reads { dues, cash, todo, returns, privacy } ──▶ each tried on its own ──▶ { as_of, currency, summary, kinds }
 * RULE      a check is looked | not_looked | failed. A failed one never reads as nothing: summary.late is null and summary.complete false.
 * OWNER     cb-compliance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { isOwner } = require('./owner');

const KINDS = [['credit', 'Credit'], ['cash', 'Cash'], ['operations', 'Operations'], ['market', 'Market'], ['compliance', 'Compliance']];
const SHOWN = 5;
const NOT_COUNTED = ['wages', 'super'];

/** the owner's own login: never a key, a co-assist or a firm reading under a grant */
const ownerOnly = (req) => isOwner(req) && !req.acting_for_grant;

/** one item: the key says what it is about and the facts it was judged on, so a later acceptance falls when a fact changes */
function item(kind, rule, subject, facts, rest) {
  return Object.assign({ key: [kind, rule, subject].concat(facts).join('|'), rule }, rest);
}

function creditItems(dues) {
  const customers = dues.rows.filter((row) => row.side !== 'supplier');
  const late = customers.filter((row) => Number(row.needs && row.needs.overdue_minor) > 0).sort((a, b) => Number(b.needs.overdue_minor) - Number(a.needs.overdue_minor));
  const over = customers.filter((row) => row.over_limit);
  return {
    late: late.length,
    items: late.map((row) => item('credit', 'late', row.party_id, [row.needs.overdue_minor], { who: row.name || null, amount_minor: row.needs.overdue_minor, late: true, screen: 'dues' }))
      .concat(over.map((row) => item('credit', 'over_limit', row.party_id, [row.balance_minor, row.credit_limit_minor], { who: row.name || null, amount_minor: row.balance_minor, limit_minor: row.credit_limit_minor, screen: 'dues' })))
  };
}

function cashItems(cash) {
  const short = cash.shortfall;
  if (!short) return { items: [] };
  return { short: { minor: short.short_minor, date: short.date, window_days: cash.days }, items: [item('cash', 'short', short.date, [short.short_minor], { amount_minor: short.short_minor, date: short.date, screen: 'overview' })] };
}

const OPERATIONS_ROWS = ['cash_below_zero', 'bank_unexplained'];
function operationsItems(rows) {
  return { items: rows.filter((row) => OPERATIONS_ROWS.includes(row.kind)).map((row) => item('operations', row.kind, 'shop', [row.count], { words: row.words, screen: row.action && row.action.screen })) };
}

/** no amount on a return: ACC-588 / ACC-589 are open, the point shows without one */
function returnItems(read) {
  return {
    late: read.overdue.length,
    next: read.next ? read.next.due : null,
    items: read.overdue.map((one) => item('compliance', 'return_overdue', one.period, [one.due], { form: one.form, label: one.label, date: one.due, days_late: one.days_late, late: true, screen: 'gstclose' }))
  };
}

function privacyItems(read, asOf) {
  const dated = read.requests.map((one) => ({ id: one.request_id, day: String(one.due_at || '').slice(0, 10) })).filter((one) => one.day);
  const coming = dated.map((one) => one.day).filter((day) => day >= asOf).sort();
  return {
    late: read.late,
    next: coming[0] || null,
    items: dated.map((one) => item('compliance', 'privacy_request', one.id, [one.day], { date: one.day, late: one.day < asOf, screen: 'privacy' }))
  };
}

const supplierPapers = (dues) => ({
  items: dues.noTaxInvoice ? [item('compliance', 'no_tax_invoice', 'shop', [dues.noTaxInvoice], { count: dues.noTaxInvoice, screen: 'payables' })] : []
});

/** every check: [kind, key, the read it needs (null = no check exists), how its items are made] */
const CHECKS = [
  ['credit', 'customers', 'dues', creditItems],
  ['cash', 'forecast', 'cash', cashItems],
  ['operations', 'books', 'todo', operationsItems],
  ['operations', 'bank_patterns', null, null],
  ['market', 'prices', null, null],
  ['compliance', 'returns', 'returns', returnItems],
  ['compliance', 'privacy', 'privacy', privacyItems],
  ['compliance', 'tax_invoices', 'dues', supplierPapers],
  ['compliance', 'own_papers', null, null]
];
/** the checks the summary's late count, next date and shortfall rest on */
const SUMMARY_CHECKS = ['customers', 'forecast', 'returns', 'privacy'];

/** one read run once, however many checks ask it */
function once(reads) {
  const held = new Map();
  return (name) => {
    if (!held.has(name)) held.set(name, Promise.resolve().then(reads[name]));
    return held.get(name);
  };
}

async function runCheck([kind, key, need, make], read, asOf, report) {
  if (!need) return { kind, key, state: 'not_looked', items: [] };
  try {
    return Object.assign({ kind, key, state: 'looked', items: [] }, make(await read(need), asOf));
  } catch (err) {
    report(err);
    return { kind, key, state: 'failed', items: [] };
  }
}

/** failed beats everything; a kind with one check that ran is looked (its checks say which did not) */
const stateOf = (checks) => (checks.some((one) => one.state === 'failed') ? 'failed' : checks.some((one) => one.state === 'looked') ? 'looked' : 'not_looked');

function kindOf([key, label], checks) {
  const own = checks.filter((one) => one.kind === key);
  const items = own.flatMap((one) => one.items);
  return Object.assign(
    { key, label, state: stateOf(own), checks: own.map((one) => ({ key: one.key, state: one.state })), items: items.slice(0, SHOWN), more: Math.max(0, items.length - SHOWN) },
    key === 'cash' ? { not_counted: NOT_COUNTED } : {}
  );
}

function summaryOf(checks) {
  const needed = checks.filter((one) => SUMMARY_CHECKS.includes(one.key));
  const complete = needed.every((one) => one.state === 'looked');
  const short = checks.find((one) => one.short);
  return {
    late: complete ? needed.reduce((sum, one) => sum + (one.late || 0), 0) : null,
    next_date: complete ? needed.map((one) => one.next).filter(Boolean).sort()[0] || null : null,
    short: short ? short.short : null,
    complete,
    accepted: null
  };
}

/** view({ asOf, currency, reads, report }) → the answer; report(err) logs a failed read */
async function view({ asOf, currency, reads, report }) {
  const read = once(reads);
  const checks = [];
  for (const check of CHECKS) checks.push(await runCheck(check, read, asOf, report)); /* one at a time: a small database pool is not asked for five connections at once */
  return { as_of: asOf, currency, summary: summaryOf(checks), kinds: KINDS.map((kind) => kindOf(kind, checks)) };
}

module.exports = { view, ownerOnly, KINDS };
