'use strict';
// CALLED BY lib/books-risk-route.js (the read) - REQ-RISK-COMPLIANCE step 1
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/risk-view.js - Risk & Compliance: five kinds gathered from the reads that already own each figure. It adds no figure but the late count and the earliest coming date; the answer is groups with counts and amounts, never a long list.
 * OWNS      the five kinds and their order (KINDS) · view() (state per check, items with a stable key, the summary) · mayRead() (the owner and the in-house accountant)
 * FLOW      reads { dues, cash, todo, returns, privacy } ──▶ each tried on its own ──▶ { as_of, currency, summary, kinds }
 * RULE      a check is looked | not_looked | failed. A failed one never reads as nothing: summary.late is null and summary.complete false.
 * OWNER     cb-compliance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { isOwner, isInHouseAccountant } = require('./owner');
const Dues = require('./books-dues');
const MoneyOps = require('./books-money-ops');

const KINDS = [['credit', 'Credit'], ['cash', 'Cash'], ['operations', 'Operations'], ['market', 'Market'], ['compliance', 'Compliance']];
const NAMES_UP_TO = 5; /* a kind with this many points or fewer names them; with more, only its groups travel */
const NOT_COUNTED = ['wages', 'super'];
const LATE_WORDS = { over_60: 'Oldest bill over 60 days late', '31_60': 'Oldest bill 31 to 60 days late', up_to_30: 'Oldest bill up to 30 days late' };

/** the owner's own login: never a key, a co-assist or a firm reading under a grant */
/** the owner and the shop's own accountant; never the counter, a key, or an outside firm acting under a grant */
const mayRead = (req) => (isOwner(req) || isInHouseAccountant(req)) && !req.acting_for_grant;

/** one point or group: the key says what it is about and the facts it was judged on, so a later acceptance falls when a fact changes */
const keyOf = (parts) => parts.join('|');
/** the late parties of one list, biggest first, each with `late_minor`: that list's own late money (books-dues overdueOn) */
const lateOf = (rows, side) => rows.map((row) => Object.assign({}, row, { late_minor: Dues.overdueOn(row, side) })).filter((row) => row.late_minor > 0).sort((a, b) => b.late_minor - a.late_minor);
const sumOf = (rows, currency) => MoneyOps.sumMinor(rows, currency, (row) => row.late_minor);

function group(kind, rule, rows, currency, words) {
  const amount = sumOf(rows, currency);
  return { key: keyOf([kind, rule, rows.length, amount]), rule, words, count: rows.length, amount_minor: amount };
}
const point = (kind, rule, row, screen) => ({ key: keyOf([kind, rule, row.party_id, row.late_minor]), rule, who: row.name || null, amount_minor: row.late_minor, late: true, screen });

/** customers who pay late, one per party, each in the band of his oldest late bill (books-dues lateBandOf: the Dues list's own ?late= filter) */
function creditPoints(dues, asOf, currency) {
  const late = lateOf(dues.rows, 'customer');
  const groups = Object.keys(LATE_WORDS)
    .map((band) => group('credit', band, late.filter((row) => Dues.lateBandOf(row) === band), currency, LATE_WORDS[band]))
    .filter((one) => one.count);
  if (late.length > NAMES_UP_TO) groups.push(group('credit', 'largest', late.slice(0, NAMES_UP_TO), currency, NAMES_UP_TO + ' largest'));
  const over = dues.rows.filter((row) => row.side !== 'supplier' && row.over_limit);
  if (over.length) groups.push({ key: keyOf(['credit', 'over_limit', over.length]), rule: 'over_limit', words: 'Over the credit limit', count: over.length });
  return { late: late.length, amount: sumOf(late, currency), groups, points: late.map((row) => point('credit', 'late', row, 'dues')) };
}

/** suppliers we pay late, one per party */
function supplierPoints(dues, asOf, currency) {
  const late = lateOf(dues.rows, 'supplier');
  return { late: late.length, groups: late.length ? [group('cash', 'suppliers_late', late, currency, 'Suppliers we pay late')] : [], points: late.map((row) => point('cash', 'supplier_late', row, 'payables')) };
}

/** below zero TODAY is the Operations row (cash_below_zero), never also a forecast point */
function cashPoints(cash) {
  if (Number(cash.opening_minor) < 0) return { below_zero_now: true };
  const short = cash.shortfall;
  if (!short) return {};
  const one = { key: keyOf(['cash', 'short', short.date, short.short_minor]), rule: 'short', amount_minor: short.short_minor, date: short.date, screen: 'overview' };
  return { short: { minor: short.short_minor, date: short.date, window_days: cash.days }, groups: [Object.assign({ words: 'Cash short', count: 1 }, one)], points: [one] };
}

/** one To do row, by name */
const todoRow = (kind, words) => (rows) => {
  const row = rows.find((one) => one.kind === kind);
  if (!row) return {};
  const one = { key: keyOf(['operations', kind, row.count]), rule: kind, words, count: row.count, screen: row.action && row.action.screen };
  return { groups: [one], points: [one] };
};

/** no amount on a return: ACC-588 / ACC-589 are open, the point shows without one */
function returnPoints(read) {
  const points = read.overdue.map((one) => ({ key: keyOf(['compliance', 'return_overdue', one.period, one.due]), rule: 'return_overdue', form: one.form, label: one.label, date: one.due, days_late: one.days_late, late: true, screen: 'gstclose' }));
  return {
    late: points.length,
    next: read.next ? read.next.due : null,
    groups: points.length ? [{ key: keyOf(['compliance', 'return_overdue', points.length]), rule: 'return_overdue', words: 'Returns late', count: points.length }] : [],
    points
  };
}

function privacyPoints(read, asOf) {
  const dated = read.requests.map((one) => ({ id: one.request_id, day: String(one.due_at || '').slice(0, 10) })).filter((one) => one.day);
  const coming = dated.map((one) => one.day).filter((day) => day >= asOf).sort();
  return {
    late: read.late,
    next: coming[0] || null,
    groups: read.total ? [{ key: keyOf(['compliance', 'privacy_request', read.total, read.late]), rule: 'privacy_request', words: 'Privacy requests open', count: read.total }] : [],
    points: dated.map((one) => ({ key: keyOf(['compliance', 'privacy_request', one.id, one.day]), rule: 'privacy_request', date: one.day, late: one.day < asOf, screen: 'privacy' }))
  };
}

function paperPoints(dues) {
  if (!dues.noTaxInvoice) return {};
  const one = { key: keyOf(['compliance', 'no_tax_invoice', dues.noTaxInvoice]), rule: 'no_tax_invoice', words: 'Supplier bills with no tax invoice', count: dues.noTaxInvoice, screen: 'payables' };
  return { groups: [one], points: [one] };
}

/** every check: [kind, check, the read it needs (null = no check exists), what makes a point]. The unusual bank patterns are the page's (web bgpFlags, on the open statement), so they are not here. */
const CHECKS = [
  ['credit', 'customers_late', 'dues', creditPoints],
  ['cash', 'forecast', 'cash', cashPoints],
  ['cash', 'suppliers_late', 'dues', supplierPoints],
  ['operations', 'cash_below_zero', 'todo', todoRow('cash_below_zero', 'Cash below zero')],
  ['operations', 'bank_unexplained', 'todo', todoRow('bank_unexplained', 'Bank difference not explained')],
  ['market', 'prices', null, null],
  ['compliance', 'returns', 'returns', returnPoints],
  ['compliance', 'privacy', 'privacy', privacyPoints],
  ['compliance', 'tax_invoices', 'dues', paperPoints],
  ['compliance', 'own_papers', null, null]
];
/** the checks the summary's late count, next date and shortfall rest on */
const SUMMARY_CHECKS = ['customers_late', 'forecast', 'suppliers_late', 'returns', 'privacy'];

/** one read run once, however many checks ask it */
function once(reads) {
  const held = new Map();
  return (name) => {
    if (!held.has(name)) held.set(name, Promise.resolve().then(reads[name]));
    return held.get(name);
  };
}

async function runCheck([kind, key, need, make], read, facts) {
  if (!need) return { kind, key, state: 'not_looked' };
  try {
    return Object.assign({ kind, key, state: 'looked' }, make(await read(need), facts.asOf, facts.currency));
  } catch (err) {
    facts.report(err);
    return { kind, key, state: 'failed' };
  }
}

/** failed beats everything; a kind with one check that ran is looked (its checks say which did not) */
const stateOf = (checks) => (checks.some((one) => one.state === 'failed') ? 'failed' : checks.some((one) => one.state === 'looked') ? 'looked' : 'not_looked');

function kindOf([key, label], checks) {
  const own = checks.filter((one) => one.kind === key);
  const points = own.flatMap((one) => one.points || []);
  const amount = own.find((one) => one.amount !== undefined);
  return Object.assign(
    { key, label, state: stateOf(own), checks: own.map((one) => ({ key: one.key, state: one.state })), groups: own.flatMap((one) => one.groups || []), items: points.length > NAMES_UP_TO ? [] : points },
    amount ? { amount_minor: amount.amount } : {},
    key === 'cash' ? { not_counted: NOT_COUNTED } : {}
  );
}

/** late counts people and duties: a late customer or supplier once however many bills, each late return, each late privacy request */
function summaryOf(checks) {
  const needed = checks.filter((one) => SUMMARY_CHECKS.includes(one.key));
  const complete = needed.every((one) => one.state === 'looked');
  const short = checks.find((one) => one.short);
  return {
    late: complete ? needed.reduce((sum, one) => sum + (one.late || 0), 0) : null,
    next_date: complete ? needed.map((one) => one.next).filter(Boolean).sort()[0] || null : null,
    short: short ? short.short : null,
    below_zero_now: checks.some((one) => one.below_zero_now),
    not_counted: NOT_COUNTED,
    complete,
    accepted: null
  };
}

/** view({ asOf, currency, reads, report }) → the answer; report(err) logs a failed read */
async function view({ asOf, currency, reads, report }) {
  const read = once(reads);
  const checks = [];
  for (const check of CHECKS) checks.push(await runCheck(check, read, { asOf, currency, report })); /* one at a time: a small database pool is not asked for five connections at once */
  return { as_of: asOf, currency, summary: summaryOf(checks), kinds: KINDS.map((kind) => kindOf(kind, checks)) };
}

module.exports = { view, mayRead, KINDS };
