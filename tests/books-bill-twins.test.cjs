'use strict';
// @guard
/**
 * tests/books-bill-twins.test.cjs: the pure half of lib/books-bill-twins (two supplier bills under one number stay two bills), no database.
 * HAND FIGURES made-up bills of 120.00 (12000) and 80.00 (8000) under CB-120. Run: node tests/books-bill-twins.test.cjs
 */
const assert = require('assert');
const twins = require('../lib/books-bill-twins');

let failed = 0;
const test = (what, run) => {
  try { run(); console.log('  ok   ' + what); } catch (error) { failed++; console.log('  FAIL ' + what + ' ' + error.message); }
};
const row = (item_id, ref, ref_kind, amount_minor, date, reverses) => ({ item_id, entry_id: 'e' + item_id, ref, against_ref: ref, ref_kind, amount_minor, currency: 'AUD', date, reverses });
const bill = (id, ref, amount, date) => row(id, ref, 'bill', amount, date || '2026-12-01');
const held = (ref, live) => ({ ref, live, number: 'CB-120', key: 'CB120' });
const mark = (ref, ordinal) => ({ ref, ordinal, number_key: 'CB120', printed: 'CB-120' });
const ordinals = (bills, marks, printed) => {
  const given = twins.numbering(bills, marks, new Set(printed || ['CB120']));
  return given.earlier.map((one) => one.ordinal).concat(given.own('CB-120'));
};

test('a printed number is compared without spaces, case or punctuation', () => assert.strictEqual(twins.keyOf('cb 120'), twins.keyOf('CB-120')));
test('the second bill: the first becomes 01, the new one 02', () => assert.deepStrictEqual(ordinals([held('CB-120', true)], []), [1, 2]));
test('a third bill gets the highest ever given plus one', () => assert.deepStrictEqual(ordinals([held('CB-120', true), held('x', true)], [mark('CB-120', 1), mark('x', 2)]), [3]));
test('first reversed, then a third: the reversed one keeps its number', () => assert.deepStrictEqual(ordinals([held('CB-120', false), held('x', true)], [mark('CB-120', 1), mark('x', 2)]), [3]));
test('a printed CB-120-02 is passed over', () => assert.deepStrictEqual(ordinals([held('CB-120', true)], [], ['CB120', 'CB12002']), [1, 3]));
test('a reversed bill is not live, and adds nothing', () => {
  const bills = twins.documentsOf([bill(1, 'CB-120', 12000), row(2, 'CB-120', 'reversal', -12000, '2026-12-02', 1), bill(3, 'x', 8000)]);
  assert.deepStrictEqual([bills.get('CB-120').live, bills.get('CB-120').amount_minor, bills.get('x').live], [false, 0, true]);
});
test('another date and another amount do not look the same', () => assert.strictEqual(twins.looksSame({ date: '2026-11-01', amount_minor: 12000, currency: 'AUD' }, { date: '2026-12-01', amount_minor: 8000, currency: 'AUD' }), false));
test('the same amount on another day looks the same', () => assert.strictEqual(twins.looksSame({ date: '2026-11-01', amount_minor: 12000, currency: 'AUD' }, { date: '2026-12-01', amount_minor: 12000, currency: 'AUD' }), true));
test('only a pair that looks the same is doubled, and each is labelled', () => {
  const items = [bill(1, 'CB-120', 12000), bill(2, 'x', 12000), bill(3, 'y', 8000, '2026-10-01')];
  const doubled = twins.doubledOf(items, [mark('CB-120', 1), mark('x', 2), mark('y', 3)]);
  assert.deepStrictEqual([Object.keys(doubled).sort(), doubled.x.labels], [['CB-120', 'x'], ['CB-120-01', 'CB-120-02']]);
});
test('only supplier lines that add to what is owed are new bills', () => {
  const line = (role, signed) => ({ l: { role, party_id: 'p1', account_id: 'a1', currency: 'AUD' }, signed });
  const found = twins.newBills([line('creditors', 12000), line('debtors', 12000)], () => 'CB-120', '2026-12-01');
  assert.deepStrictEqual(found.map((doc) => [doc.ref, doc.amount_minor]), [['CB-120', 12000]]);
});
/* HAND: a bill of 120.00 with 50.00 paid. The payment has its own row and two allocation halves (against the bill -50.00, off the account +50.00) */
const item = (item_id, ref, against_ref, ref_kind, amount_minor, extra) => Object.assign({ item_id, ref, against_ref, ref_kind, amount_minor, side: 'payable', currency: 'AUD', date: '2026-12-01' }, extra);
const paidRows = [item(1, 'B', 'B', 'bill', 12000), item(2, 'P', 'P', 'on_account', -5000), item(3, 'P', 'B', 'allocation', -5000, { payment_id: 'x' }), item(4, 'P', 'P', 'allocation', 5000, { payment_id: 'x' })];
const back = (...ids) => ids.map((id) => item(10 + id, paidRows[id - 1].ref, paidRows[id - 1].against_ref, 'reversal', -paidRows[id - 1].amount_minor, { reverses: id, entry_id: 'R' }));
const freedOf = (...ids) => twins.takenBy(paidRows.concat(back(...ids)), 'R').freed.map((row) => row.item_id);
test('the bill reversed alone: both halves come back, and the payment is freed', () => assert.deepStrictEqual(freedOf(1, 3, 4), [3]));
test('the payment reversed with its bill (a cash expense): nothing is freed', () => assert.deepStrictEqual(freedOf(1, 2, 3, 4), []));
/* the doors with no database: the schema answer and the one read are stood in */
const schema = require('../lib/schema');
const door = async (what, run) => {
  try { await run(); console.log('  ok   ' + what); } catch (error) { failed++; console.log('  FAIL ' + what + ' ' + error.message); }
};
const noMarks = { query: async () => ({ rows: [] }) };
const both = () => twins.bothReal(noMarks, 'shop', { party: 'supplier', ref: 'CB-120' });
(async () => {
  schema.hasTable = async () => true;
  await door('"Both are real" for a bill that is not asked about is refused', () => assert.rejects(both, (error) => error.status === 404 && /Nothing was changed/.test(error.message)));
  schema.hasTable = async () => false;
  await door('with the marks table unavailable it is closed: nothing is marked and the answer is refused', async () => {
    assert.strictEqual(await twins.place(noMarks, 'shop', { type: 'expense' }, [], {}), null);
    await assert.rejects(both, (error) => error.status === 404);
  });
  process.exitCode = failed ? 1 : 0;
})();
