// @guard
'use strict';
/**
 * tests/return-box-cut-ledgers-add-up.test.cjs — net-gross sweep #5 (29 Nov): a return box's ledger panel shows the top ten ledgers and "and n more".
 * Before: the cut ledgers were a COUNT only, so the shown lines did not add up to the box. Now the cut ledgers carry their own sum, and  shown + more = box,  amount and tax.
 * Pure node: a fake returnFor answers each ledger's own box figure, as the engine does (lib/books-return-split: no formula of its own).
 */
const assert = require('assert');
const Split = require('../lib/books-return-split');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exitCode = 1; } };
const returnFor = (pack, period, rows) => ({ ok: true, boxes: [{ code: '1B', amount_minor: rows.reduce((total, row) => total + row.dr_minor, 0), tax_minor: rows.reduce((total, row) => total + Math.round(row.dr_minor / 10), 0) }] });
const ledgers = (count) => Array.from({ length: count }, (_, index) => ({ code: String(6000 + index), name: 'Expense ' + index }));
const rowsOf = (list) => list.map((item, index) => ({ code: item.code, dr_minor: (index + 1) * 1000, cr_minor: 0 }));
function boxOf(count) {
  const list = ledgers(count), rows = rowsOf(list), amount = rows.reduce((total, row) => total + row.dr_minor, 0), tax = rows.reduce((total, row) => total + Math.round(row.dr_minor / 10), 0);
  return Split.splitBoxes(returnFor, {}, '2026-Q1', rows, {}, [{ code: '1B', amount_minor: amount, tax_minor: tax, accounts: list }], 'AUD')[0];
}
const shownPlusMore = (box, key) => box.accounts.reduce((total, item) => total + item[key], 0) + (box['accounts_more_' + key] || 0);
t('twelve ledgers: ten shown, "and 2 more" carries its own amount and tax, and shown + more = the box', () => {
  const box = boxOf(12);
  assert.strictEqual(box.accounts.length, 10);
  assert.strictEqual(box.accounts_more_n, 2);
  assert.strictEqual(shownPlusMore(box, 'amount_minor'), box.amount_minor);
  assert.strictEqual(shownPlusMore(box, 'tax_minor'), box.tax_minor);
  assert.strictEqual(box.split_ok, true);
});
t('twenty-five ledgers: fifteen cut, still adds up', () => {
  const box = boxOf(25);
  assert.strictEqual(box.accounts_more_n, 15);
  assert.strictEqual(shownPlusMore(box, 'amount_minor'), box.amount_minor);
});
t('fail-closed: nothing cut means no more-figure at all (null, never 0 beside a count of 0)', () => {
  const box = boxOf(7);
  assert.strictEqual(box.accounts_more_n, 0);
  assert.strictEqual(box.accounts_more_amount_minor, null);
  assert.strictEqual(box.accounts_more_tax_minor, null);
});
console.log('  ' + pass + ' checks');
