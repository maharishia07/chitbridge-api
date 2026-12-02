// @guard
// @type: unit
/**
 * price-refusal.test.cjs - UNIT 09-counter/price-refusal: the sentence that refuses a price typed at the counter (lib/price-refusal.js; the route runs the catalogue check and passes its answer), as units, no database.
 *  - rule: a number of zero or more is fine (null); a negative or a word keeps its frozen sentence.
 *  - refusal path: what the catalogue's own check refuses (a blank, a non-number) is refused in its words, never taken as 0 (CTR-168).
 *  - fail-closed: nothing typed (undefined, NaN) is refused, never read as a price.
 * Offline, no database.
 */
'use strict';
const path = require('path');
const { priceRefusal, isUsablePrice } = require(path.join(__dirname, '..', 'lib', 'price-refusal.js'));
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const FROZEN = 'price must be a number, zero or more';
ok('rule: 120 with no catalogue complaint is fine', priceRefusal(120, null) === null);
ok('rule: zero is a price', priceRefusal(0, null) === null && isUsablePrice(0));
ok('rule: a negative keeps the frozen sentence', priceRefusal(-5, null) === FROZEN && !isUsablePrice(-5));
ok('rule: a word (NaN) keeps the frozen sentence', priceRefusal(NaN, null) === FROZEN && !isUsablePrice(NaN));
ok('refusal path: the catalogue refusing a blank is passed through in its words, never read as 0', priceRefusal(0, 'Price is required') === 'Price is required');
ok('fail-closed: nothing typed (undefined, NaN) is refused', priceRefusal(undefined, undefined) === FROZEN && priceRefusal(NaN, undefined) === FROZEN);
console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
