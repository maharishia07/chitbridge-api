'use strict';
/**
 * books-hooks-money.js — major-unit figures added and subtracted through minor units (a part of books-hooks.js, split out to keep its size row)
 * OWNER     cb-accounting
 * RISK      money (every figure here is posted)
 * OWNS      addMinors · diffMinors (minor integers through books-money-ops) · sumMajor · diffMajor (major-unit figures: toMinor each, add, fromMinor back)
 * CALLED BY lib/books-hooks.js (the by-rate, tender, refund and round-off sums)
 * FLOW      major figures on the currency's grain ──▶ books-cashflow.toMinor ──▶ books-money-ops sumMinor / diffMinor ──▶ books-cashflow.fromMinor
 * CARD      14-accounting/README
 */
const MONEY = require('./money');
const MoneyOps = require('./books-money-ops'); /* CUR-1: the sums over minor units, each carrying its currency */
const cashflow = () => require('./books-cashflow'); /* lazy: it reads this module's neighbours */
const toMinor = (major, currency) => cashflow().toMinor(Number(major) || 0, currency);
const fromMinor = (minor, currency) => cashflow().fromMinor(minor, currency);

/** minor figures added through the value type (books-money-ops); no ISO currency stated (T2-NATDEF: none → null, never INR; a code off the list is refused by the value type) means no value type to carry, so those chits keep the plain integer sum */
function addMinors(minors, currency) {
  if (MONEY.isIsoCurrency(currency)) return MoneyOps.sumMinor(minors, currency);
  return minors.reduce((total, minor) => total + minor, 0); // sum-ok: no ISO currency stated, so no money value exists; the integer minor sum of the 2-decimal default, as before
}
/** a − b in minor units through the value type (the same no-currency rule as addMinors) */
function diffMinors(first, second, currency) {
  if (MONEY.isIsoCurrency(currency)) return MoneyOps.diffMinor(first, second, currency);
  return first - second; // sum-ok: no ISO currency stated, so no money value exists; the integer minor difference, as before
}
/** major-unit figures (each already on the currency's grain) added: toMinor each, add as minor units, back to major — the same figure roundMoney(sum) gave, with no float sum */
const sumMajor = (values, currency) => fromMinor(addMinors(values.map((value) => toMinor(value, currency)), currency), currency);
/** first − second in major units, through minor units (see sumMajor) */
const diffMajor = (first, second, currency) => fromMinor(diffMinors(toMinor(first, currency), toMinor(second, currency), currency), currency);

module.exports = { addMinors, diffMinors, sumMajor, diffMajor, fromMinor };
