'use strict';
// @guard
/**
 * tests/books-reversal-rows.test.cjs: lib/books-reversal-rows with the real receivables engine, no database. Two entries under one reference: reversing one hands the engine only its own row.
 * HAND FIGURES two bills of 120.00 (12000) under CB-120, entries e1 and e2. Run: node tests/books-reversal-rows.test.cjs
 */
const assert = require('assert');
const { reversalRowsOf } = require('../lib/books-reversal-rows');
const receivables = require('../lib/books-engines').receivables();

let failed = 0;
const test = async (what, run) => {
  try { await run(); console.log('  ok   ' + what); } catch (error) { failed++; console.log('  FAIL ' + what + ' ' + error.message); }
};
const row = (item_id, entry_id, ref, against_ref, ref_kind, amount_minor) => ({ item_id, entry_id, party: 'p1', side: 'payable', ref, against_ref, ref_kind, amount_minor, currency: 'AUD', date: '2026-12-01' });
const bill = (item_id, entry_id) => row(item_id, entry_id, 'CB-120', 'CB-120', 'bill', -12000);
/** 50.00 or more paid against the number: the payment's two halves */
const paid = (minor) => [row(3, 'e3', 'PAY-1', 'CB-120', 'allocation', minor), row(4, 'e3', 'PAY-1', 'PAY-1', 'allocation', -minor), row(5, 'e3', 'PAY-1', 'PAY-1', 'on_account', minor)];
const reverse = (all, entryId) => reversalRowsOf({ lockedItems: async () => all, engine: receivables }, {}, 'shop', { documents: [{ party_id: 'p1', account_id: 'a1', ref: 'CB-120', ref_kind: 'bill' }], entryId, on: '2026-12-30', stamp: { entry_id: 'r1' } });
const undone = async (all, entryId) => (await reverse(all, entryId)).map((item) => Number(item.reverses)).sort();

(async () => {
  await test('one entry under the number: its row is reversed, as before', async () => assert.deepStrictEqual(await undone([bill(1, 'e1')], 'e1'), [1]));
  await test('two entries under the number: only the reversed entry\'s row', async () => assert.deepStrictEqual(await undone([bill(1, 'e1'), bill(2, 'e2')], 'e1'), [1]));
  await test('50.00 paid and 120.00 left: the payment stays set against the number', async () => assert.deepStrictEqual(await undone([bill(1, 'e1'), bill(2, 'e2'), ...paid(5000)], 'e1'), [1]));
  await test('200.00 paid and 120.00 left: the payment is released, back on account', async () => assert.deepStrictEqual(await undone([bill(1, 'e1'), bill(2, 'e2'), ...paid(20000)], 'e1'), [1, 3, 4]));
  await test('refusal path, fail-closed: a row with no id is refused by the engine, never reversed by its place',async () => assert.rejects(reverse([Object.assign(bill(1, 'e1'), { item_id: null })], 'e1'), /item_id/));
  await test('an entry that wrote no row of its own under the number changes nothing in how the engine is asked', async () => assert.deepStrictEqual(await undone([bill(1, 'e1'), bill(2, 'e2')], 'e9'), [1, 2]));
  process.exitCode = failed ? 1 : 0;
})();
