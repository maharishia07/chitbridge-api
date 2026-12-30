'use strict';
// @guard
/**
 * tests/acc-books-todo-open.test.cjs — requirement 21: the To do kinds a seat without the books is shown. Offline.
 * Every kind of lib/books-todo KINDS is classed here as open or closed: a new kind fails this file until it is classed, and until then such a seat is not shown it.
 */
const assert = require('node:assert');
const { KINDS } = require('../lib/books-todo');
const { moneylessTodo } = require('../lib/seat-cut');

const OPEN = ['paper_renew', 'bills_to_accept', 'suppliers_to_add', 'bills_unrated'];
const CLOSED = [
  'customers_late', 'entries_to_ok', 'entries_returned', 'bills_waiting_to_post', 'evidence_gaps', 'receipts_unlinked', 'zero_kind_unanswered', 'bills_not_in_books', 'cash_bills_waiting',
  'advices_to_send', 'months_not_locked', 'closing_stock_missing', 'bank_lines', 'bank_unexplained', 'suspense','cash_below_zero', 'return_overdue', 'return_due', 'clearing_not_cleared', 'card_not_settled',
  'books_start_outside', 'gst_due', 'recurring_due', 'accrual_reversals_due', 'year_close_possible', 'cash_basis_ground', 'move_in_links_waiting', 'money_unbalanced'
];
const shown = (kinds) => moneylessTodo(kinds.map((kind) => ({ kind }))).map((row) => row.kind);
let failed = 0;
const check = (name, run) => {
  try {
    run();
    console.log('  ok   ' + name);
  } catch (error) {
    failed++;
    console.log('  FAIL ' + name + ' — ' + error.message);
  }
};

check('TD-1 the three kinds that speak of the bank are not shown', () => assert.deepStrictEqual(shown(['card_not_settled', 'clearing_not_cleared', 'cash_below_zero']), []));
check('TD-2 every kind is classed once', () => assert.deepStrictEqual(KINDS.filter((kind) => OPEN.includes(kind) === CLOSED.includes(kind)), []));
check('TD-3 the open kinds are shown and no other', () => assert.deepStrictEqual(shown(OPEN.concat(CLOSED, 'a_kind_not_yet_written')), OPEN));
check('TD-4 an open row carries no amount', () => assert.deepStrictEqual(moneylessTodo([{ kind: 'suppliers_to_add', items: [{ name: 'x', total_minor: 5 }] }])[0].items, [{ name: 'x' }]));
console.log('── 4 cases · ' + (4 - failed) + ' pass · ' + failed + ' fail (0 of them known gaps) ──');
process.exitCode = failed ? 1 : 0;
