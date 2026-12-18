'use strict';
/**
 * lib/books-money-ops.js — the sums, differences and whole-unit roundings the books files need, over MINOR-UNIT rows, each carrying its currency.
 *
 * OWNS      sumMinor · diffMinor · signMinor · isZeroMinor · addMinor · roundMinor · percentMinor · majorToMinor (a thin door onto the engine's value-type operators: lib/money.js plusMoney · minusMoney · timesMoney)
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
  /* HC-1: only a number, a bigint or a plain decimal text is a figure; Number() alone read [] and false as 0, true as 1, '0x10' as 16, [5] as 5 */
  const readable = typeof value === 'number' || typeof value === 'bigint' || (typeof value === 'string' && /^\s*[+-]?\d+(\.\d+)?\s*$/.test(value));
  const figure = readable ? Number(value) : NaN;
  if (!Number.isFinite(figure)) throw Object.assign(new Error('A books figure is not a number (' + String(value).slice(0, 20) + '); it is not read as 0. Nothing was added.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 });
  return figure;
}

/** a major-unit amount in whole minor units of its currency: the engine's ONE rounder (money.toMinor, 15 significant digits then half away from zero), a blank reads 0 (never null into a sum) */
function majorToMinor(amount, currency) {
  const minor = Money.toMinor(minorOf(amount), currency);
  return minor === null ? 0 : minor;
}

/** the rows' amounts added, in one currency (the engine's plusMoney) → whole minor units */
function sumMinor(list, currency, pick) {
  let total = Money.makeMinor(0, currency);
  (list || []).forEach((item) => {
    /* HC-2: a row that names its own currency is read in it, so a second currency refuses (409 MONEY_CURRENCY_MISMATCH) instead of being added as if it were the books' own */
    const own = item && typeof item === 'object' && typeof item.currency === 'string' && item.currency ? item.currency : currency;
    total = Money.plusMoney(total, Money.makeMinor(minorOf(pick ? pick(item) : item), own));
  });
  return total.amount_minor;
}
/** a − b in minor units, same currency (the engine's minusMoney) */
function diffMinor(first, second, currency) {
  return Money.minusMoney(Money.makeMinor(minorOf(first), currency), Money.makeMinor(minorOf(second), currency)).amount_minor;
}
/**
 * signMinor(x[, opts]) → 1, 0 or -1 and isZeroMinor(x[, opts]) → yes or no: THE one zero/sign test of a raw `*_minor` field (tests/money-zero-test-ratchet). Same names and meaning as engines src/money.js (its #253):
 * no currency (a sign needs none), a whole number only, a blank REFUSES unless the caller says { blank: 'zero' } on a known line. Becomes a call to the engine's own once the api pins it.
 */
function signMinor(value, opts) {
  const blank = value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
  const figure = blank && !(opts && opts.blank === 'zero') ? NaN : minorOf(value);
  if (!Number.isSafeInteger(figure)) throw Object.assign(new Error('A books figure is blank or not a whole number (' + String(value).slice(0, 20) + '); its sign is not guessed.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 });
  return Math.sign(figure) + 0;
}
const isZeroMinor = (value, opts) => signMinor(value, opts) === 0;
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

module.exports = { majorToMinor, sumMinor, diffMinor, signMinor, isZeroMinor, addMinor, roundMinor, percentMinor };
