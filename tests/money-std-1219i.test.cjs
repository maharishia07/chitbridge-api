'use strict';
// @guard
/**
 * tests/money-std-1219i.test.cjs — the stored-vs-sent amount compares of an action and a payment replay go through the books' money door (money-std 1219i, books, api)
 *
 * OWNS      books-action sameTotals (the prepared pair against the confirmed pair: equal passes, one minor unit apart or another currency or NO currency refuses PREVIEW_TOTAL_DIFFERS) ·
 *           books-event-guard sameBody (the stored payment and the sent body agree on amount in the payment's currency; text, fraction or missing amounts and no currency are not the same, never thrown)
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-same-amount.js · lib/books-action.js · lib/books-event-guard.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const { sameTotals } = require('../lib/books-action');
const { sameBody } = require('../lib/books-event-guard');
const { sameAmount, notAbove } = require('../lib/books-same-amount');
const refused = (fn) => { try { fn(); return null; } catch (error) { return error.code || error.refused || 'refused'; } };

check('sameTotals: 118000 AUD against 118000 AUD passes', () => assert.strictEqual(refused(() => sameTotals({ total_minor: 118000, currency: 'AUD' }, { total_minor: 118000, currency: 'AUD' }, 'x')), null));
check('sameTotals: one minor unit apart refuses PREVIEW_TOTAL_DIFFERS', () => assert.strictEqual(refused(() => sameTotals({ total_minor: 118000, currency: 'AUD' }, { total_minor: 118001, currency: 'AUD' }, 'x')), 'PREVIEW_TOTAL_DIFFERS'));
check('sameTotals: the same figure in another currency refuses', () => assert.strictEqual(refused(() => sameTotals({ total_minor: 5, currency: 'AUD' }, { total_minor: 5, currency: 'NZD' }, 'x')), 'PREVIEW_TOTAL_DIFFERS'));
check('sameTotals: no currency on either side is not comparable and refuses (CUR-1 D0)', () => assert.strictEqual(refused(() => sameTotals({ total_minor: 5 }, { total_minor: 5 }, 'x')), 'PREVIEW_TOTAL_DIFFERS'));
const stored = { party_id: 'P1', direction: 'out', currency: 'AUD', mode: 'bank', amount_minor: 88000 };
check('sameBody: the same body agrees; the amount one unit off does not', () => {
  assert.strictEqual(sameBody({ party_id: 'P1', direction: 'out', currency: 'AUD', mode: 'bank', amount_minor: 88000 }, stored), true);
  assert.strictEqual(sameBody({ party_id: 'P1', direction: 'out', currency: 'AUD', mode: 'bank', amount_minor: 88001 }, stored), false);
});
check('sameBody: a bigint text amount from the row agrees with the number sent; a body that names no currency is read in the stored payment\'s', () => {
  assert.strictEqual(sameBody({ party_id: 'P1', direction: 'out', mode: 'bank', amount_minor: 88000 }, Object.assign({}, stored, { amount_minor: '88000' })), true);
});
check('sameBody: a text or fractional or missing sent amount is not the same, and does not throw; no currency on either side is not comparable', () => {
  assert.strictEqual(sameBody({ amount_minor: 'abc' }, stored), false);
  assert.strictEqual(sameBody({ amount_minor: 880.5 }, stored), false);
  assert.strictEqual(sameBody({}, stored), false);
  assert.strictEqual(sameBody({ amount_minor: 5 }, { amount_minor: 5 }), false);
});
check('sameAmount / notAbove: equal and at-most in one currency; at the cap passes, one unit above does not; no currency, text and fractions are false and never throw', () => {
  assert.strictEqual(sameAmount(100, 100, 'AUD'), true); assert.strictEqual(sameAmount(100, '100', 'AUD'), true); assert.strictEqual(sameAmount(100, 101, 'AUD'), false);
  assert.strictEqual(notAbove(5000, 5000, 'AUD'), true); assert.strictEqual(notAbove(5001, 5000, 'AUD'), false); assert.strictEqual(notAbove(4999, 5000, 'AUD'), true);
  for (const bad of [[100, 100, ''], [100, 100, null], ['x', 100, 'AUD'], [1.5, 1.5, 'AUD'], [undefined, undefined, 'AUD']]) { assert.strictEqual(sameAmount(...bad), false); assert.strictEqual(notAbove(...bad), false); }
});
console.log('\nmoney-std-1219i: ' + checks + ' checks passed');
