'use strict';
// @guard
/**
 * tests/money-std-1219a.test.cjs — the bank lib sums and the exact-bill compare go through the books' money door (money-std 1219a, bank, api)
 *
 * OWNS      bank-status sumByCurrency (the unexplained amounts per currency add through addMinor, never across currencies) · booksFields books_now_minor (signed books figure + what moved) ·
 *           bank-pay-needs exactBillsOf (an open bill is offered only when its figure equals the line's, whole numbers only; the bank-open finder is stubbed)
 * CALLED BY CI (the api test run)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * UNIT      lib/bank-status.js · lib/bank-pay-needs.js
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
const { sumByCurrency, booksFields } = require('../lib/bank-status');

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
  await check('sumByCurrency adds per currency, the earliest period end kept: 1000 + 500 AUD = 1500, NZD apart', async () => {
    const out = sumByCurrency([{ currency: 'AUD', unexplained_minor: 1000, to: '2026-10-31' }, { currency: 'NZD', unexplained_minor: 7, to: '2026-09-30' }, { currency: 'AUD', unexplained_minor: 500, to: '2026-09-30' }]);
    assert.deepStrictEqual(out, [{ currency: 'AUD', unexplained_minor: 1500, to: '2026-09-30' }, { currency: 'NZD', unexplained_minor: 7, to: '2026-09-30' }]);
  });
  await check('sumByCurrency refuses a figure that is not a number (never reads it as 0)', async () => {
    assert.throws(() => sumByCurrency([{ currency: 'AUD', unexplained_minor: 'abc', to: null }]), (e) => e.code === 'MONEY_AMOUNT_INVALID');
  });
  await check('books_now_minor is the books figure signed plus what moved: 100000 + (-2500) = 97500; null when not read', async () => {
    const moved = booksFields({ currency: 'AUD', closing_books_minor: 100000, closing_bank_minor: 100000, difference_minor: 0, moved_minor: -2500 });
    assert.strictEqual(moved.books_now_minor, 97500);
    const none = booksFields({ currency: 'AUD', closing_books_minor: null, closing_bank_minor: 5, difference_minor: 0 });
    assert.strictEqual(none.books_now_minor, null);
  });
  console.log('\nmoney-std-1219a: ' + checks + ' checks passed');
})().catch((error) => { console.error('FAIL', error); process.exit(1); });
