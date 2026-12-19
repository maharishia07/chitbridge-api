'use strict';
/**
 * lib/books-same-amount.js — two stored or sent minor figures compared through the books' money door
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      sameAmount(first, second, currency) · notAbove(figure, ceiling, currency): the equal and the at-most test of two minor figures, each in one named currency
 * CALLED BY lib/books-action.js (sameTotals, the adviser cap) · lib/books-event-guard.js (sameBody) · lib/books-cash-docs.js (waitsOnPayment)
 * FLOW      two figures + a currency ──▶ whole-number check ──▶ books-money-ops diffMinor ──▶ isZeroMinor / signMinor
 * CARD      14-accounting/README
 * CUR-1 D0: no currency, or a figure that is not a whole number, is NOT comparable (false), never read as the shop's and never thrown.
 */
const moneyOps = require('./books-money-ops');

const whole = (value) => Number.isSafeInteger(Number(value));
/** true when both figures are whole numbers of the named currency and are equal */
const sameAmount = (first, second, currency) => !!currency && whole(first) && whole(second) && moneyOps.isZeroMinor(moneyOps.diffMinor(Number(first), Number(second), currency));
/** true when the figure is whole and not above the ceiling (also whole), in the named currency */
const notAbove = (figure, ceiling, currency) => !!currency && whole(figure) && whole(ceiling) && moneyOps.signMinor(moneyOps.diffMinor(Number(figure), Number(ceiling), currency)) <= 0;
module.exports = { sameAmount, notAbove };
