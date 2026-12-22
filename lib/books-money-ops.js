'use strict';
/**
 * lib/books-money-ops.js — the sums, differences and whole-unit roundings the books files need, over MINOR-UNIT rows, each carrying its currency.
 *
 * OWNS      totalsByCurrency (9zz25: the per-currency split, below) · sumMinor · diffMinor · signMinor · isZeroMinor · addMinor · roundMinor · percentMinor · ratioMinor (a BigInt ratio, half away from zero) · majorToMinor (a thin door onto the engine's value-type operators: lib/money.js plusMoney · minusMoney · timesMoney)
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

/**
 * ratioMinor(numerator, denominator) → whole minor units of numerator / denominator, ONE rounding, half AWAY from zero (on the magnitude, the engine's D1 rule), exact in BigInt, and the WHOLE answer is exact only up to Number.MAX_SAFE_INTEGER: a larger result REFUSES (MONEY_AMOUNT_INVALID).
 * THE one BigInt ratio rounder of the api (pay-calc earnings, move-in's FX home figure): a second copy is refused by tests/ratio-rounder-ratchet.test.cjs. Whole numbers only (number, bigint or digit text); a zero denominator or a fraction REFUSES (MONEY_AMOUNT_INVALID).
 */
function ratioMinor(numerator, denominator) {
  const whole = (value) => (typeof value === 'bigint' ? value : Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value)) ? BigInt(value) : null);
  const top = whole(numerator), bottom = whole(denominator);
  if (top === null || bottom === null || bottom === 0n) throw Object.assign(new Error('A ratio needs whole numbers and a denominator that is not zero; nothing was rounded.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 });
  const negative = top < 0n !== bottom < 0n, magnitude = (value) => (value < 0n ? -value : value);
  const out = (2n * magnitude(top) + magnitude(bottom)) / (2n * magnitude(bottom));
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(new Error('A ratio this large cannot be held exactly as a whole minor figure; nothing was rounded.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 }); /* the result is a JS number: exact only up to 2^53-1, so a larger one REFUSES, never rounds in silence */
  return Number(negative && out !== 0n ? -out : out);
}

const NOT_COMPARABLE_CAP = 10;
/**
 * 9zz25 (Athi, 19 Dec 2026, ATHI-DECISIONS 16): a total over rows in more than one currency is SPLIT PER CURRENCY, one total each, never a cross-currency sum; a row with no currency stays not comparable and is listed apart.
 * THE books-door wrapper over the engine's money.js summarise (it DELEGATES the per-currency adding; it never adds itself): rows → { by_currency: [{ currency, minor, n }] (the FIELDS.md array shape, biggest first, DISPLAY order only), no_currency, unpriced,
 * not_comparable: { count, rows: [{ id, reason: 'no_currency' | 'not_whole' }] (first 10, the full count beside) } }. pickValue(row) is the row's minor figure, currencyOf(row) its OWN currency (never the shop's), idOf(row) what the auditor can open.
 * no currency → not comparable (listed, money left OUT); a currency with a null/undefined value → unpriced (counted, not listed, adds nothing); a figure that is not a safe whole number → not comparable (listed). Invariant: rows = Σ by_currency.n + unpriced + not_comparable.count.
 * ⚠️ NOT a drop-in for sumMinor on books LINES: sumMinor reads a blank as 0 (A19), this reads a blank on a priced row as "not known" (unpriced). No scalar logic here: each caller keeps its own single-figure rule (a scalar only when exactly one currency, else null).
 * NAMED EXCLUSIONS (never call this there; they stay on the books' own currency and a second currency stays a refusal until Athi decides): tax returns, GST/BAS boxes, lodged, filed, sealed and signed-off figures
 * (lib/books-period*.js, books-return*.js, books-cashflow-return.js, bank-rec-signoff.js, tax-lines.js). Queued: the minor-unit variant of summarise belongs in the engine at the next engines adopt.
 */
function totalsByCurrency(rows, pickValue, currencyOf, idOf) {
  const refs = [], priced = [];
  let noCurrency = 0, unpriced = 0;
  (rows || []).forEach((row, index) => {
    const currency = currencyOf(row), id = idOf ? idOf(row) : index, value = pickValue(row);
    if (!currency) { noCurrency++; refs.push({ id, reason: 'no_currency' }); return; }
    if (value === null || value === undefined) { unpriced++; return; }
    if (!Number.isSafeInteger(value)) { refs.push({ id, reason: 'not_whole' }); return; }
    priced.push({ currency, value });
  });
  const by_currency = Money.summarise(priced).by_currency.map((bucket) => ({ currency: bucket.currency, minor: bucket.total, n: bucket.chits }));
  if (by_currency.some((bucket) => !Number.isSafeInteger(bucket.minor))) throw Object.assign(new Error('A per-currency total is not a safe whole number; it is not shown.'), { code: 'MONEY_AMOUNT_INVALID', status: 422 });
  return { by_currency, no_currency: noCurrency, unpriced, not_comparable: { count: refs.length, rows: refs.slice(0, NOT_COMPARABLE_CAP) } };
}

/** the ONE currency the rows themselves carry (CUR-1 D0: the document's, never the shop's) — a text, or null when there are no rows, one has no currency, or they differ */
function sharedCurrency(rows, currencyOf) {
  const seen = new Set((rows || []).map((row) => (currencyOf ? currencyOf(row) : row && row.currency) || ''));
  return seen.size === 1 && !seen.has('') ? [...seen][0] : null;
}
module.exports = { ratioMinor, sharedCurrency, totalsByCurrency, majorToMinor, sumMinor, diffMinor, signMinor, isZeroMinor, addMinor, roundMinor, percentMinor };
