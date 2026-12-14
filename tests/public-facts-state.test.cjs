/**
 * public-facts-state.test.cjs — the state a counterparty sees for an entity is the one buyer-state reads off the GSTIN (STD 2b, 13 Dec 2026).
 * HAND FIGURES: '27AAAAA0000A1Z5' opens with 27 (state_code '27', its name from GST_STATES); typed lower-case with spaces it is the same number, upper-cased; a number that does not open
 * with two digits ('XX…', 'AB27…') shows no state; no row, or a row with neither a number nor a country, shows nothing at all (null).
 * Run: node tests/public-facts-state.test.cjs (pure; no database)
 * CARD      21-compliance-attestation-and-trade/know-your-business
 * UNIT      lib/public-facts.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
const { factsOf, GST_STATES } = require('../lib/public-facts');
const { stateOfGstin } = require('../lib/buyer-state');

const typed = factsOf({ gstn: ' 27aaaaa0000a1z5 ', country: 'in' });
assert.strictEqual(typed.gstin, '27AAAAA0000A1Z5', 'the number is trimmed and upper-cased');
assert.strictEqual(typed.state_code, '27', 'hand figure: the first two digits');
assert.strictEqual(typed.state, GST_STATES['27'], 'the state is named from its code');
assert.strictEqual(typed.state_code, stateOfGstin(typed.gstin), 'the card shows what the one helper reads');

assert.strictEqual(factsOf({ gstn: 'XX1234567890123', country: 'IN' }).state_code, null, 'letters where the digits belong: no state');
assert.strictEqual(factsOf({ gstn: 'XX1234567890123', country: 'IN' }).state, null, 'no code, no state name');
assert.strictEqual(factsOf({ gstn: 'AB27AAAAA0000A1Z5', country: 'IN' }).state_code, null, 'digits not at the front: no state');
assert.strictEqual(factsOf({ country: 'in' }).state_code, null, 'no number: no state, the country still shows');
assert.strictEqual(factsOf(null), null, 'no row: nothing is known');
assert.strictEqual(factsOf({}), null, 'a row with no number and no country shows nothing');
console.log('public-facts-state: ok · 10 checks');
