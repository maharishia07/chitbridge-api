'use strict';
/**
 * lib/books-money-ops.js — the sums, differences and whole-unit roundings the books files need, over MINOR-UNIT rows, each carrying its currency.
 *
 * OWNS      sumMinor · diffMinor · signMinor · isZeroMinor · addMinor · roundMinor · percentMinor (a thin door onto the engine's value-type operators: lib/money.js plusMoney · minusMoney · timesMoney)
 * CALLED BY lib/books.js · books-opening · books-period · books-party-bills · books-evidence · books-statement-notes · books-return-split · books-report-period · books-store · routes/books.js
 * FLOW      a list of rows + the books' currency ──▶ makeMinor per amount ──▶ plusMoney / minusMoney / timesMoney (a second currency REFUSES, 409) ──▶ a whole minor integer
 * CARD      14-accounting/README
 *
 * ⭐ CUR-1 / ACC-206: no books file adds, subtracts or rounds a money figure itself; it asks here, and the engine does the arithmetic. Nothing is calculated here: each
 * function is one engine operator applied along a list (money.js is ADOPTED, never edited here). `pick` reads one row's minor amount (default: the row is the amount).
 * A blank (null, undefined or empty text) reads as 0, as the hand sums did; any other non-number REFUSES (MONEY_AMOUNT_INVALID), never reads 0; a figure that is not a whole minor unit is refused by the engine (MONEY_AMOUNT_INVALID), never silently rounded.
 */
const Money = require('./money');

/** MONEY-01 A19 (Athi: a value, or a blank on a KNOWN line reads 0; anything else refuses): null · undefined · '' read 0; a figure reads as itself (bigint text included); text that is not a number, NaN, Infinity REFUSE with the engine's own code */
function minorOf(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return 0;
  const figure = Number(value);
  if (!Number.isFinite(figure)) throw Object.assign(new Error('A books figure is not a number (' + String(value).slice(0, 20) + '); it is not read as 0. Nothing was added.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 });
  return figure;
}

/** the rows' amounts added, in one currency (the engine's plusMoney) → whole minor units */
function sumMinor(list, currency, pick) {
  let total = Money.makeMinor(0, currency);
  (list || []).forEach((item) => {
    total = Money.plusMoney(total, Money.makeMinor(minorOf(pick ? pick(item) : item), currency));
  });
  return total.amount_minor;
}
/** a − b in minor units, same currency (the engine's minusMoney) */
function diffMinor(first, second, currency) {
  return Money.minusMoney(Money.makeMinor(minorOf(first), currency), Money.makeMinor(minorOf(second), currency)).amount_minor;
}
/** which side of nil a minor amount is on: 1, 0 or -1 (a sign needs no currency; blank reads 0, a non-number refuses, as every figure here). THE one zero/sign test of a raw `*_minor` field (tests/money-zero-test-ratchet) */
function signMinor(value) {
  return Math.sign(minorOf(value)) || 0;
}
/** is a minor amount nil (signMinor, asked as a yes or no) */
const isZeroMinor = (value) => signMinor(value) === 0;
/** a + b in minor units, same currency (the engine's plusMoney) */
function addMinor(first, second, currency) {
  return Money.plusMoney(Money.makeMinor(minorOf(first), currency), Money.makeMinor(minorOf(second), currency)).amount_minor;
}
/** a figure to WHOLE minor units, half away from zero, read at 15 significant digits (the engine's timesMoney by one) */
function roundMinor(value, currency) {
  return Money.timesMoney(Money.makeMinor(1, currency), minorOf(value)).amount_minor;
}

/** a rate percent of an amount, to WHOLE minor units, half away from zero (the engine's timesMoney by rate x 0.01; the rate is the pack's, a figure in percent) */
function percentMinor(value, rate, currency) {
  return Money.timesMoney(Money.makeMinor(minorOf(value), currency), Number(rate) * 0.01).amount_minor;
}

module.exports = { sumMinor, diffMinor, signMinor, isZeroMinor, addMinor, roundMinor, percentMinor };
