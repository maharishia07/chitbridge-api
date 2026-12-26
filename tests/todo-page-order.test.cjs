'use strict';
// @guard
/**
 * tests/todo-page-order.test.cjs — what the To do page is told on each row (lib/books-todo-order.js inWorkOrder): its group, the day it is by and how far that day is, late first.
 * The late customers carry no day (their items are only the first few of them); a row with no due day carries none.
 * CARD      16-finance/books-todo
 * Run: node tests/todo-page-order.test.cjs
 */
const assert = require('assert');
const { inWorkOrder } = require('../lib/books-todo-order');

const rows = inWorkOrder([
  { kind: 'bills_waiting_to_post', count: 1 },
  { kind: 'return_due', count: 1, items: [{ due: '2027-01-21' }] },
  { kind: 'customers_late', count: 130, items: [{ due: '2026-10-02' }] },
  { kind: 'return_overdue', count: 2, items: [{ due: '2026-12-21' }, { due: '2026-11-21' }] }
], '2026-12-26');

const told = rows.map((row) => [row.kind, row.group, row.by || null, row.days === undefined ? null : row.days]);
assert.deepStrictEqual(told, [
  ['customers_late', 'late', null, null],
  ['return_overdue', 'late', '2026-11-21', -35],
  ['return_due', 'soon', '2027-01-21', 26],
  ['bills_waiting_to_post', 'tidy', null, null]
]);
console.log('4 rows told their group and day: 4 passed, 0 failed');
