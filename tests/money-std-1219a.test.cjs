'use strict';
// @guard
/**
 * tests/money-std-1219a.test.cjs — the exact-bill compare goes through the books' money door (money-std 1219a, bank, api)
 *
 * OWNS      bank-status sumByCurrency (per currency through addMinor; a row with NO currency is never added, CUR-1 D0) · booksFields books_now_minor (signed + moved, null with no currency) · unexplainedOf (a no-currency row reads not_comparable) ·
 *           bank-pay-needs exactBillsOf (an open bill is offered only when its figure equals the line's, whole numbers only; the bank-open finder is stubbed)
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
const { sumByCurrency, booksFields } = require('../lib/bank-status');
const { unexplainedOf } = require('../lib/bank-rec-log');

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
  await check('sumByCurrency adds per currency, earliest period end kept: 1000 + 500 AUD = 1500, NZD apart', async () => {
    const out = sumByCurrency([{ currency: 'AUD', unexplained_minor: 1000, to: '2026-10-31' }, { currency: 'NZD', unexplained_minor: 7, to: '2026-09-30' }, { currency: 'AUD', unexplained_minor: 500, to: '2026-09-30' }]);
    assert.deepStrictEqual(out, [{ currency: 'AUD', unexplained_minor: 1500, to: '2026-09-30' }, { currency: 'NZD', unexplained_minor: 7, to: '2026-09-30' }]);
  });
  await check('a row with NO currency is never added into a bucket (CUR-1 D0), and a non-number figure refuses', async () => {
    assert.deepStrictEqual(sumByCurrency([{ currency: null, unexplained_minor: 900, to: null }, { currency: 'AUD', unexplained_minor: 100, to: null }]), [{ currency: 'AUD', unexplained_minor: 100, to: null }]);
    assert.deepStrictEqual(sumByCurrency([{ currency: '', unexplained_minor: 900, to: null }]), []);
    assert.throws(() => sumByCurrency([{ currency: 'AUD', unexplained_minor: 'abc', to: null }]), (e) => e.code === 'MONEY_AMOUNT_INVALID');
  });
  await check('books_now_minor: 100000 + (-2500) = 97500; null when the books figure is not read or the row has no currency', async () => {
    assert.strictEqual(booksFields({ currency: 'AUD', closing_books_minor: 100000, closing_bank_minor: 100000, difference_minor: 0, moved_minor: -2500 }).books_now_minor, 97500);
    assert.strictEqual(booksFields({ currency: 'AUD', closing_books_minor: null, closing_bank_minor: 5, difference_minor: 0 }).books_now_minor, null);
    assert.strictEqual(booksFields({ currency: null, closing_books_minor: 100000, closing_bank_minor: 100000, difference_minor: 0, moved_minor: -2500 }).books_now_minor, null);
  });
  await check('unexplainedOf: a sign-off row with no currency reads not_comparable, adds no figure; with a currency the difference stands', async () => {
    const none = unexplainedOf([{ account_id: 'a', currency: null, difference_minor: 700, closing_bank_minor: 1, closing_books_minor: 1, period_to: '2026-10-31' }]);
    assert.strictEqual(none.status, 'not_comparable'); assert.strictEqual(none.unexplained_minor, null); assert.deepStrictEqual(none.by_currency, []);
    const has = unexplainedOf([{ account_id: 'a', currency: 'AUD', difference_minor: 700, closing_bank_minor: 1, closing_books_minor: 1, period_to: '2026-10-31' }]);
    assert.strictEqual(has.status, 'not_reconciled'); assert.strictEqual(has.unexplained_minor, 700);
  });
  console.log('\nmoney-std-1219a: ' + checks + ' checks passed');
})().catch((error) => { console.error('FAIL', error); process.exitCode = 1; });
