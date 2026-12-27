'use strict';
// CALLED BY lib/books-risk-route.js (the read) - REQ-RISK-COMPLIANCE step 1
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/risk-view.js - Risk & Compliance: five kinds gathered from the reads that already own each figure. It adds no figure of its own (it only picks the earliest coming date); the answer is groups with counts and amounts, never a long list.
 * OWNS      the five kinds and their order (KINDS) · view() (state per check, items with a stable key, the summary) · mayRead() (the owner and the in-house accountant)
 * FLOW      reads { dues, cash, todo, returns, privacy } ──▶ each tried on its own ──▶ { as_of, currency, summary, kinds }
 * RULE      a check is looked | not_looked | failed. One that failed or was not looked at never reads as nothing: summary.next_date is null and summary.complete false.
 * OWNER     cb-compliance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { isOwner, isInHouseAccountant } = require('./owner');
const ShopClock = require('./shop-clock');
const Dues = require('./books-dues');
const Register = require('./compliance-register');
const { daysBetween } = require('./books-cashflow-days');
const { signMinor, diffMinor } = require('./books-money-ops');
const Late = require('./books-dues-late');

const KINDS = [['credit', 'Credit'], ['cash', 'Cash'], ['operations', 'Operations'], ['market', 'Market'], ['compliance', 'Compliance']];
const NAMES_UP_TO = 5; /* a kind with this many points or fewer names them; with more, only its groups travel */
const NOT_COUNTED = ['wages', 'super'];
const LATE_WORDS = { over_60: 'Over 60 days', '31_60': '31–60 days', up_to_30: '0–30 days' };

/** the owner and the shop's own accountant; never the counter, a key, or an outside firm acting under a grant */
const mayRead = (req) => (isOwner(req) || isInHouseAccountant(req)) && !req.acting_for_grant;

/** one point or group: the key says what it is about and the facts it was judged on, so a later acceptance falls when a fact changes */
const keyOf = (parts) => parts.join('|');
/** one group of late parties: the count and the money are the Dues engine's own (books-dues lateTotals) */
function group(kind, rule, rows, side, currency, words) {
  const total = Dues.lateTotals(rows, side, currency);
  return { key: keyOf([kind, rule, total.count, total.amount_minor]), rule, words, count: total.count, amount_minor: total.amount_minor };
}
const point = (kind, rule, row, screen) => ({ key: keyOf([kind, rule, row.party_id, row.late_minor, row.oldest_due]), /* the date: paid and late again with the same amount is a new point */ rule, who: row.name || null, amount_minor: row.late_minor, date: row.oldest_due || null, late: true, screen });

/** customers who pay late: a band counts who has a bill of its age (books-dues lateOnly, the Dues rule), the total each customer once; the band's money is every bill of that age, and its popup lists everyone with a bill of that age */
function creditPoints(dues, asOf, currency) {
  const late = Dues.lateRows(dues.rows, 'customer');
  const money = Late.bandMoney(Dues.agedTotals(dues.rows, ['debtors'], currency).customer, currency); /* the Dues page's own age figures, so Dues, How we are doing and this page say one amount */
  const groups = Object.keys(LATE_WORDS)
    .map((band) => {
      const count = Late.lateOnly(dues.rows, band).length; /* who its popup lists */
      return { key: keyOf(['credit', band, count, money[band]]), rule: band, words: LATE_WORDS[band], count, amount_minor: money[band] };
    })
    .filter((one) => one.count || one.amount_minor);
  const over = dues.rows.filter((row) => row.side !== 'supplier' && row.over_limit);
  if (over.length) groups.push({ key: keyOf(['credit', 'over_limit', over.length]), rule: 'over_limit', words: 'Over the credit limit', count: over.length });
  const total = Dues.lateTotals(dues.rows, 'customer', currency);
  const several = Late.inSeveralAges(dues.rows);
  return { amount: total.amount_minor, late_count: total.count /* customers late: the Dues engine's own count, never a sum of the bands */, several_ages: several || undefined, groups, points: late.map((row) => point('credit', 'late', row, 'dues')) };
}

/** suppliers we pay late, one per party */
function supplierPoints(dues, asOf, currency) {
  const late = Dues.lateRows(dues.rows, 'supplier');
  return { groups: late.length ? [group('cash', 'suppliers_late', dues.rows, 'supplier', currency, 'Suppliers we pay late')] : [], points: late.map((row) => point('cash', 'supplier_late', row, 'payables')) };
}

/** below zero TODAY: the drawer is the Operations row (cash_below_zero); the bank and drawer together below zero is a Cash point; never also a forecast point */
function belowNow(cash, asOf, currency) {
  const negative = (value) => signMinor(value, { blank: 'zero' }) === -1; /* blank = no figure */
  if (negative(cash.drawer_minor) && !negative(cash.bank_minor)) return { below_zero_now: true }; /* the drawer alone: the Operations row says it */
  const balanceShort = diffMinor(0, cash.opening_minor, currency); /* always said as a positive sum */
  const today = cash.shortfall && cash.shortfall.date === asOf ? cash.shortfall.short_minor : null;
  const counted = today !== null && signMinor(diffMinor(today, balanceShort, currency)) !== 0;
  const amount = counted ? today : balanceShort;
  const words = counted ? 'Short today, counting what is due today' : 'Below zero today';
  const below = { key: keyOf(['cash', 'below_now', asOf, amount]), rule: 'below_now', words, amount_minor: amount, screen: 'overview' };
  return { below_zero_now: true, groups: [Object.assign({ count: 1 }, below)], points: [below] };
}
function cashPoints(cash, asOf, currency) {
  if (signMinor(cash.opening_minor, { blank: 'zero' }) === -1) return belowNow(cash, asOf, currency); /* blank = no opening balance yet */
  const short = cash.shortfall;
  if (!short) return {};
  const one = { key: keyOf(['cash', 'short', short.date, short.short_minor]), rule: 'short', amount_minor: short.short_minor, date: short.date, screen: 'overview' };
  return { short: { minor: short.short_minor, date: short.date, window_days: cash.days }, groups: [Object.assign({ words: 'Cash short', count: 1 }, one)], points: [one] };
}

/** one To do row, by name; a row about a day (cash below zero) says the day */
const todoRow = (kind, words) => (rows) => {
  const row = rows.find((one) => one.kind === kind);
  if (!row) return {};
  const day = row.items && row.items[0] && row.items[0].date;
  const one = Object.assign({ key: keyOf(['operations', kind, day || row.count]), rule: kind, words, screen: row.action && row.action.screen }, day ? { date: day } : { count: row.count });
  return { groups: [one], points: [one] };
};

/** no amount on a return: ACC-588 / ACC-589 are open, the point shows without one */
function returnPoints(read, asOf) {
  const points = read.overdue.map((one) => ({ key: keyOf(['compliance', 'return_overdue', one.period, one.due]), rule: 'return_overdue', form: one.form, label: one.label, period: one.period, date: one.due, days_late: one.days_late, late: true, screen: 'gstclose' }));
  return {
    next: read.next ? { date: read.next.due, what: 'return', form: read.next.form, label: read.next.label, period: read.next.period, days_left: daysBetween(asOf, read.next.due) } : null,
    groups: points.length ? [{ key: keyOf(['compliance', 'return_overdue', points.length]), rule: 'return_overdue', words: 'Returns late', count: points.length }] : [],
    points
  };
}

function privacyPoints(read) {
  const dated = read.requests.map((one) => ({ id: one.request_id, late: one.late, day: one.due_at ? ShopClock.bizDay(one.due_at, read.zone) : null })).filter((one) => one.day);
  return {
    groups: read.total ? [{ key: keyOf(['compliance', 'privacy_request', read.total, read.late]), rule: 'privacy_request', words: 'Privacy requests open', count: read.total }] : [],
    points: dated.map((one) => ({ key: keyOf(['compliance', 'privacy_request', one.id, one.day]), rule: 'privacy_request', date: one.day, late: !!one.late, screen: 'privacy' }))
  };
}

function paperPoints(dues) {
  if (dues.noTaxInvoice === null) throw new Error('the tax-invoice flag could not be read');
  if (!dues.noTaxInvoice) return {};
  const one = { key: keyOf(['compliance', 'no_tax_invoice', dues.noTaxInvoice]), rule: 'no_tax_invoice', words: 'Supplier bills with no tax invoice', count: dues.noTaxInvoice, screen: 'payables' };
  return { groups: [one], points: [one] };
}

/** every check: [kind, check, the read it needs (null = no check exists), what makes a point]. The unusual bank patterns are the page's (web bgpFlags, on the open statement), so they are not here. */
const CHECKS = [
  ['credit', 'customers_late', 'dues', creditPoints],
  ['cash', 'forecast', 'cash', cashPoints],
  ['cash', 'suppliers_late', 'dues', supplierPoints],
  ['operations', 'cash_below_zero', 'todo', todoRow('cash_below_zero', 'Cash on hand went below zero')],
  ['operations', 'bank_unexplained', 'todo', todoRow('bank_unexplained', 'Bank difference not explained')],
  ['market', 'prices', null, null],
  ['compliance', 'returns', 'returns', returnPoints],
  ['compliance', 'privacy', 'privacy', privacyPoints],
  ['compliance', 'tax_invoices', 'dues', paperPoints],
  ['compliance', 'own_papers', null, null]
];
/** the checks the summary's next date and shortfall rest on; privacy requests have no screen yet, so the summary never names one */
const SUMMARY_CHECKS = ['customers_late', 'forecast', 'suppliers_late', 'returns'];

/** one read run once, however many checks ask it */
function once(reads) {
  const held = new Map();
  return (name) => {
    if (!held.has(name)) held.set(name, Promise.resolve().then(reads[name]));
    return held.get(name);
  };
}

/** one check run on its read: looked, not_looked (no read exists, or it examines nothing for this shop) or failed (logged); never an error to the caller */
async function runCheck([kind, key, need, make], read, facts) {
  if (!need) return { kind, key, state: 'not_looked' };
  try {
    const found = await read(need);
    if (found === null) return { kind, key, state: 'not_looked' }; /* the read examines nothing for this shop (a country whose return the books do not follow): never "nothing late" */
    return Object.assign({ kind, key, state: 'looked' }, make(found, facts.asOf, facts.currency));
  } catch (err) {
    facts.report(err);
    return { kind, key, state: 'failed' };
  }
}

/** failed beats everything; a kind with one check that ran is looked (its checks say which did not) */
const stateOf = (checks) => (checks.some((one) => one.state === 'failed') ? 'failed' : checks.some((one) => one.state === 'looked') ? 'looked' : 'not_looked');

/** one of the five parts as answered: its state, its checks, its groups, its points and its amount */
function kindOf([key, label], checks) {
  const ofKind = checks.filter((one) => one.kind === key);
  const points = ofKind.flatMap((one) => one.points || []);
  const amount = ofKind.find((one) => one.amount !== undefined);
  return Object.assign(
    { key, label, state: stateOf(ofKind), checks: ofKind.map((one) => ({ key: one.key, state: one.state })), groups: ofKind.flatMap((one) => one.groups || []), items: points.length > NAMES_UP_TO ? [] : points },
    amount ? { amount_minor: amount.amount, late_count: amount.late_count } : {},
    amount && amount.several_ages ? { several_ages: amount.several_ages } : {},
    key === 'cash' ? { not_counted: NOT_COUNTED } : {}
  );
}

/** the next date, the shortfall, and whether every read they rest on was made. No count of late things: it would add up four lists and open none of them */
function summaryOf(checks) {
  const needed = checks.filter((one) => SUMMARY_CHECKS.includes(one.key));
  const complete = needed.every((one) => one.state === 'looked');
  const short = checks.find((one) => one.short);
  const returns = needed.find((one) => one.key === 'returns');
  const next = (returns && returns.next) || null; /* a due day does not vanish because another read failed; `complete` says that one did */
  return {
    next_date: next ? next.date : null,
    next,
    short: short ? short.short : null,
    below_zero_now: checks.some((one) => one.below_zero_now),
    not_counted: NOT_COUNTED,
    complete,
    accepted: null
  };
}

/** the bank page's own answer to "what does the statement leave unexplained" (bank-rec-log unexplained), passed on line by line; nothing is added again */
async function bankLines(read, report) {
  try {
    const held = await read('bank');
    return { state: 'looked', signed_off: held.count, lines: held.by_currency, words: held.words };
  } catch (err) {
    report(err);
    return { state: 'failed', signed_off: null, lines: [], words: null };
  }
}

/** view({ asOf, currency, reads, report }) → the answer; report(err) logs a failed read */
async function view({ asOf, currency, zone, reads, report, list }) {
  const read = once(reads);
  const checks = [];
  for (const check of CHECKS) checks.push(await runCheck(check, read, { asOf, currency, report })); /* one at a time: a small database pool is not asked for five connections at once */
  const kinds = KINDS.map((kind) => kindOf(kind, checks));
  const shopDay = (moment, zone) => ShopClock.bizDay(moment, zone);
  /* the list and its reads (the papers, the entries with no receipt) only when the part that shows it is open: a page without it asks nothing more than before */
  if (list) Object.assign(kinds.find((one) => one.key === 'compliance'), await Register.register(read, { asOf, currency, zone, day: shopDay, report }));
  if (reads.bank) Object.assign(kinds.find((one) => one.key === 'cash'), { bank: await bankLines(read, report) });
  return { as_of: asOf, currency, summary: summaryOf(checks), kinds };
}

module.exports = { view, mayRead, KINDS };
