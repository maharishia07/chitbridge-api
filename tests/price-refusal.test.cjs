// @guard
// @type: unit
/**
 * price-refusal.test.cjs - UNIT 09-counter/price-refusal: the sentence that refuses a price typed at the counter (lib/price-refusal.js), as units, no database.
 *  - rule: a number of zero or more is fine (null); a negative or a word keeps its frozen sentence.
 *  - refusal path: a blank or a non-number the catalogue's own check refuses is refused in words, never taken as 0 (CTR-168).
 *  - fail-closed: nothing typed (undefined, NaN) is refused, never read as a price.
 * Offline, no database.
 */
'use strict';
const path = require('path');
const { priceRefusal } = require(path.join(__dirname, '..', 'lib', 'price-refusal.js'));
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const FROZEN = 'price must be a number, zero or more';
ok('rule: 120 typed as "120" is fine', priceRefusal(120, '120') === null);
ok('rule: zero is a price', priceRefusal(0, '0') === null);
ok('rule: a negative keeps the frozen sentence', priceRefusal(-5, '-5') === FROZEN);
ok('rule: a word (NaN) keeps the frozen sentence', priceRefusal(NaN, 'abc') === FROZEN);
ok('refusal path: a blank typed price is refused in words, not read as 0', typeof priceRefusal(0, '') === 'string' && priceRefusal(0, '').length > 0);
ok('fail-closed: nothing typed (undefined, NaN) is refused', priceRefusal(undefined, undefined) === FROZEN && priceRefusal(NaN, undefined) === FROZEN);
console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
