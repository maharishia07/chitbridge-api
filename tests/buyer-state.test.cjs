/**
 * buyer-state.test.cjs — the ONE order of a buyer's state under a state-split pack (ACC-524, the owner 11 Dec 2026).
 * HAND FIGURES: the number's first two digits win ('29AAAAA0000A1Z5' = 29 even when the list says 27); with no number the list's state counts as a code ('27'), a one-digit code ('9' = '09'),
 * or a state's name ('Karnataka' = 29, spaces ignored); a code that is no state ('99', 'XX') or nothing is no state; the identity row's own state is the last resort; nothing known = null,
 * which the keyed invoice refuses (PARTY_STATE_MISSING) instead of taxing inside the shop's state.
 * Run: node tests/buyer-state.test.cjs (pure; no database)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/buyer-state.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
const { buyerStateOf, placeOfSupplyOf } = require('../lib/buyer-state');

assert.strictEqual(buyerStateOf({ number: '29AAAAA0000A1Z5', listed: '27' }), '29', 'the number wins over the list');
assert.strictEqual(buyerStateOf({ listed: '27' }), '27', 'no number: the list');
assert.strictEqual(buyerStateOf({ listed: '9' }), '09', 'a one-digit code is padded');
assert.strictEqual(buyerStateOf({ listed: ' Karnataka ' }), '29', "the state's name, spaces ignored");
assert.strictEqual(buyerStateOf({ listed: '99' }), null, "'99' is no state");
assert.strictEqual(buyerStateOf({ listed: 'XX' }), null, "'XX' is no state");
assert.strictEqual(buyerStateOf({ listed: '' }), null, 'an empty list state is no state');
assert.strictEqual(buyerStateOf({ listed: null, identity: '33' }), '33', "the identity row's own state is the last resort");
assert.strictEqual(buyerStateOf({ number: 'not a number', listed: '29', identity: '33' }), '29', 'a number with no state digits falls to the list');
assert.strictEqual(buyerStateOf({}), null, 'nothing known is null: the keyed invoice refuses, never guesses');
/* IN place of supply on money in (Athi 13 Dec 2026), shop in Tamil Nadu (33): the buyer's state, else the shop's tagged assumed, else null (waits) */
const shop = { shopState: '33' };
assert.deepStrictEqual(placeOfSupplyOf({ number: '33AAAAA0000A1Z5', ...shop }), { state: '33', source: 'customer', assumed: false }, '(1) customer in TN: from the number, not assumed');
assert.deepStrictEqual(placeOfSupplyOf({ number: '29AAAAA0000A1Z5', ...shop }), { state: '29', source: 'customer', assumed: false }, '(2) customer in Karnataka: IGST side');
assert.deepStrictEqual(placeOfSupplyOf({ listed: 'Karnataka', ...shop }), { state: '29', source: 'customer', assumed: false }, 'a stored state name counts as the customer');
assert.deepStrictEqual(placeOfSupplyOf({ ...shop }), { state: '33', source: 'shop', assumed: true }, "(3) no customer state: the shop's, assumed");
assert.strictEqual(placeOfSupplyOf({}), null, '(4) no customer and no shop state: null, the line waits');
assert.strictEqual(placeOfSupplyOf({ number: '99AAAAA0000A1Z5', ...shop }), null, 'a number naming no state waits, never swapped for the shop');
assert.strictEqual(placeOfSupplyOf({ listed: 'XX', ...shop }), null, 'a stored junk state waits');
assert.deepStrictEqual(placeOfSupplyOf({ given: '27', number: '29AAAAA0000A1Z5', ...shop }), { state: '27', source: 'given', assumed: false }, 'a given place overrides');
assert.strictEqual(placeOfSupplyOf({ shopState: '99' }), null, 'a shop state that is no state is none');
assert.strictEqual(placeOfSupplyOf({ given: '99', ...shop }), null, 'a NAMED place that is no state waits, never swapped for the shop');
console.log('ok  buyer-state: 20 checks');
