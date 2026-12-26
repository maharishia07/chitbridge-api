'use strict';
// CALLED BY lib/books-dues (which gives these on to the Dues door and lib/risk-view)
// @stage-note [BOOKS · DUES] who is late on one list
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/books-dues-late.js - who is late on one list of the Dues rows, how much, and in which age band. Its own file so that books-dues does not grow.
 * OWNS      bandMoney · PAGE_BANDS · pageBandOf · oneTotal · onList (PG-1) · overdueOn · lateRows · lateTotals · lateBandOf · lateOnly · lateHead · askRefusal (the two refusals of the list's question)
 * FLOW      Dues rows (lib/books-dues read) ──▶ one list's own half ──▶ late rows · count and total · band ──▶ GET /dues?late= and lib/risk-view
 * OWNER     cb-finance
 * RISK      money (a read)
 */
const MoneyOps = require('./books-money-ops');
const { ledger, followKeys } = require('./books-engines'); /* the engine's own buckets and its follow-up keys */

/** the bands the Dues page filters and titles by: the engine's first three, and everything older as one */
const PAGE_BANDS = followKeys().slice(0, 3).concat('over60');
const pageBandOf = (worst) => {
  const at = followKeys().indexOf(worst);
  return at >= 1 && at < 3 ? PAGE_BANDS[at] : at >= 3 ? PAGE_BANDS[3] : PAGE_BANDS[1];
};
/** one total of the rows' money in the shop's currency; null when a second currency or a figure that cannot be added is among them, never a part of one */
const oneTotal = (rows, pick, currency) => {
  const split = MoneyOps.totalsByCurrency(rows, pick, (row) => row.currency || currency);
  const one = split.by_currency.length < 2 && !split.not_comparable.count && (split.by_currency[0] || { currency, minor: 0 });
  return one && one.currency === currency ? one.minor : null;
};
/** the age boxes of one list (books-dues agedTotals' own figures) as the three late bands: money by each bill's own age */
const bandMoney = (boxes, currency) => ({ over_60: MoneyOps.addMinor(boxes.d61_90, boxes.d90_plus, currency), '31_60': boxes.d31_60, up_to_30: boxes.d0_30 });
/** PG-1: a party's row as it stands on ONE list (J-F-02): a both-sides row takes that list's own half (the same halves agedTotals reads); a row of another side is not on this list. */
function onList(row, want) {
  if (row.side === 'both' && row.sides && row.sides[want]) return Object.assign({}, row, row.sides[want], { side: want });
  return row.side === want ? row : null;
}
/** what is late of one party on ONE list ('customer' | 'supplier'): a both-sides row answers with that list's own half, never the two added */
const overdueOn = (row, side) => {
  const half = onList(row, side);
  return (half && half.needs && half.needs.overdue_minor) || 0;
};
const isLate = (row, side) => MoneyOps.signMinor(overdueOn(row, side), { blank: 'zero' }) === 1; /* blank = nothing is late */
/** the late parties of one list, the most late money first, each with `late_minor`: that list's own late money */
const lateRows = (rows, side) => rows.filter((row) => isLate(row, side)).map((row) => Object.assign({}, onList(row, side), { late_minor: overdueOn(row, side) })).sort((first, second) => second.late_minor - first.late_minor);
/** how many are late on one list and their late money together: the ONE count and total (the Dues head and Risk & Compliance both ask it). A second currency gives no total, never a part of one. */
const lateTotals = (rows, side, currency) => {
  const late = lateRows(rows, side);
  return { count: late.length, amount_minor: oneTotal(late, (row) => row.late_minor, currency) };
};
/** the age band of a late party's OLDEST late bill, by the day its follow-up bucket starts (the engine's AGE_FOLLOWUP): null when nothing of his is late. The one rule of ?late= and of Risk & Compliance's groups. */
function lateBandOf(row) {
  if (!isLate(row, 'customer')) return null;
  const worst = row.follow_up && row.follow_up.worst;
  const bucket = ledger().AGE_FOLLOWUP.find(([key]) => key === worst);
  const from = (bucket && bucket[1][0]) || 0;
  if (from >= 61) return 'over_60';
  return from >= 31 ? '31_60' : 'up_to_30';
}
/** ?late=any|over_60|31_60|up_to_30 → the customer rows late in that band; no ?late leaves the rows as they are */
function lateOnly(rows, late) {
  if (!late) return rows;
  return rows.filter((row) => {
    const band = lateBandOf(row);
    return !!band && (late === 'any' || band === late);
  });
}
/** the head of a ?late= list: how many matched (with the search) and everything they have late, over ALL of them, never the page shown */
function lateHead(rows, query, currency, hidden) {
  if (!query.late) return {};
  if (hidden) return { late_count: null, late_total_minor: null }; /* a seat without costs: hidden wherever total_minor is */
  const total = lateTotals(rows, 'customer', currency);
  return { late_count: total.count, late_total_minor: total.amount_minor };
}
/** what is wrong with the list's question, in the words said to the person, or null */
function askRefusal(sides, query, withFinance) {
  if (!sides) return 'Pick customer or supplier.';
  if (!query.late) return null;
  if (query.side === 'supplier') return 'The late filter is for customers.'; /* never 'nobody is late' for a list it does not look at */
  return withFinance ? null : 'The late filter needs the finance view.';
}

module.exports = { bandMoney, PAGE_BANDS, pageBandOf, oneTotal, onList, overdueOn, lateRows, lateTotals, lateBandOf, lateOnly, lateHead, askRefusal };
