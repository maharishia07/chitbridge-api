'use strict';
// @guard
/**
 * tests/money-std-1219a.test.cjs — the exact-bill compare goes through the books' money door (money-std 1219a, bank, api)
 *
 * OWNS      bank-pay-needs exactBillsOf (an open bill is offered only when its figure equals the line's, whole numbers only; the bank-open finder is stubbed)
 * CALLED BY CI (the api test run)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * UNIT      lib/bank-pay-needs.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert');
let checks = 0;
const check = async (what, fn) => { await fn(); checks++; console.log('   ok   ' + what); };

const openPath = require.resolve('../lib/bank-open');
const bills = [{ ref: 'B1', party: 'P1', open_minor: 88000, currency: 'AUD' }, { ref: 'B2', party: 'P1', open_minor: 88001, currency: 'AUD' }, { ref: 'B3', party: 'P2', open_minor: 88000, currency: 'AUD' }];
require.cache[openPath] = { id: openPath, filename: openPath, loaded: true, exports: { openOf: async () => bills } };
const { exactBillsOf } = require('../lib/bank-pay-needs');

(async () => {
  await check('one open bill of the party for exactly 880.00 is found, the other party and the 880.01 bill are not', async () => {
    assert.deepStrictEqual(await exactBillsOf(null, 'E', 'P1', 88000, 'AUD'), [{ ref: 'B1', open_minor: 88000 }]);
  });
  await check('no bill is for 880.02', async () => assert.deepStrictEqual(await exactBillsOf(null, 'E', 'P1', 88002, 'AUD'), []));
  await check('an amount that is text, has a fraction or is missing is no match (as before) and does not throw', async () => {
    assert.deepStrictEqual(await exactBillsOf(null, 'E', 'P1', '88000', 'AUD'), []);
    assert.deepStrictEqual(await exactBillsOf(null, 'E', 'P1', 880.5, 'AUD'), []);
    assert.deepStrictEqual(await exactBillsOf(null, 'E', 'P1', undefined, 'AUD'), []);
  });
  console.log('\nmoney-std-1219a: ' + checks + ' checks passed');
})().catch((error) => { console.error('FAIL', error); process.exitCode = 1; });
