#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/w14-return-due-next.test.cjs — W-14 (walk 2 Dec 2026, the owner): the To do says the return due NEXT (calm) and lists rows late → due soon → tidy-ups.
 * OWNS      the offline checks of lib/return-overdue.js dueNext (on the pack's own table, through books-cashflow-return.nextReturnDue) and lib/books-todo-order.js toneOf / inWorkOrder.
 * HAND FIGURES (AU quarterly, the pack's due days: FY27 Q1 Jul–Sep 2026 due 28 Oct 2026 · Q2 Oct–Dec due 28 Feb 2027 · Q3 Jan–Mar due 28 Apr 2027):
 *   21 Nov 2026, Q1 closed: Q2 is running and due in 99 days → no row (a running quarter far from its due day is not a to-do).
 *   10 Jan 2027, Q1 closed: Q2 has ended, due 28 Feb 2027 → the row, 49 days left (10 Jan → 31 Jan = 21, + 28).
 *   10 Jan 2027, Q1 NOT closed: Q1 is the overdue row's (due 28 Oct passed), so due-next is still Q2, never Q1.
 *   10 Jan 2027, Q2 closed: Q3 is running, due in 108 days → no row. Books starting 1 Jan 2027: Q2 is wholly before them → no row.
 *   30 Mar 2027, Q2 closed: Q3 still running but due 28 Apr in 29 days (≤ 30) → the row, not ended.
 *   A pack whose return is not a read of the books (no BAS) → none.
 * It fails if dueNext offers an overdue, a closed or a before-the-books period, a far running quarter, or if the sort orders by kind instead of the rows' own due days.
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const R = require('../lib/return-overdue'), T = require('../lib/books-todo-order');
const pack = require('../lib/books').packOf({ country: 'AU', fy_start_month: 7, functional_currency: 'AUD', enabled: true });
const closedEnds = (ends) => (item) => ends.includes(item.end);
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('   ok   ' + name); };

ok('21 Nov 2026, Q1 closed: Q2 is running, due in 99 days: no row', () => {
  assert.strictEqual(R.dueNext(pack, '2026-11-21', {}, closedEnds(['2026-09-30', '2026-06-30']), null), null);
});
ok('10 Jan 2027, Q1 closed: Q2 has ended, due 28 Feb 2027, 49 days left', () => {
  const next = R.dueNext(pack, '2027-01-10', {}, closedEnds(['2026-09-30', '2026-06-30']), null);
  assert.ok(next, 'a row');
  assert.deepStrictEqual([next.end, next.due, next.days_left, next.ended, next.form], ['2026-12-31', '2027-02-28', 49, true, 'BAS']);
});
ok('10 Jan 2027, Q1 not closed: Q1 is overdue (the other row), due-next is still Q2', () => {
  const next = R.dueNext(pack, '2027-01-10', {}, closedEnds(['2026-06-30']), null);
  assert.ok(next && next.end === '2026-12-31' && next.due === '2027-02-28', JSON.stringify(next));
});
ok('10 Jan 2027, Q2 closed: Q3 is running, due in 108 days: no row', () => {
  assert.strictEqual(R.dueNext(pack, '2027-01-10', {}, closedEnds(['2026-06-30', '2026-09-30', '2026-12-31']), null), null);
});
ok('books start 1 Jan 2027: Q2 is wholly before them, no row', () => {
  assert.strictEqual(R.dueNext(pack, '2027-01-10', {}, () => false, '2027-01-01'), null);
});
ok('30 Mar 2027, Q2 closed: Q3 is due 28 Apr in 29 days (inside 30): the row, not ended', () => {
  const next = R.dueNext(pack, '2027-03-30', {}, closedEnds(['2026-06-30', '2026-09-30', '2026-12-31']), null);
  assert.ok(next, 'a row');
  assert.deepStrictEqual([next.end, next.due, next.days_left, next.ended], ['2027-03-31', '2027-04-28', 29, false]);
});
ok('a pack whose return is not read from the books: none, and asksReturns agrees with overdueReturns', () => {
  assert.strictEqual(R.dueNext({ returns: { id: 'GSTR' } }, '2027-01-10', {}, () => false, null), null);
  assert.strictEqual(R.asksReturns(pack), true);
  assert.strictEqual(R.asksReturns({ returns: { id: 'GSTR' } }), false);
});
ok('tone from the row\'s own due days: past = late, ahead = soon, none = tidy; the overdue return is late', () => {
  const today = '2026-11-21';
  assert.strictEqual(T.toneOf({ kind: 'gst_due', items: [{ due: '2026-11-20' }] }, today), 'late');
  assert.strictEqual(T.toneOf({ kind: 'gst_due', items: [{ due: '2026-11-25' }] }, today), 'soon');
  assert.strictEqual(T.toneOf({ kind: 'recurring_due', items: [{ due: new Date(Date.UTC(2026, 10, 19)) }] }, today), 'late', 'a Date due day is read as a day');
  assert.strictEqual(T.toneOf({ kind: 'return_overdue', items: [] }, today), 'late');
  assert.strictEqual(T.toneOf({ kind: 'return_due', items: [{ due: '2027-02-28' }] }, today), 'soon');
  assert.strictEqual(T.toneOf({ kind: 'bank_unexplained', items: [{ currency: 'AUD' }] }, today), 'tidy');
});
ok('work order: late → due soon → tidy-ups, the code order kept inside each', () => {
  const rows = [{ kind: 'bills_to_accept' }, { kind: 'return_due', items: [{ due: '2027-02-28' }] }, { kind: 'months_not_locked' }, { kind: 'return_overdue' }, { kind: 'recurring_due', items: [{ due: '2026-11-25' }] }, { kind: 'gst_due', items: [{ due: '2026-11-20' }] }];
  assert.deepStrictEqual(T.inWorkOrder(rows, '2026-11-21').map((row) => row.kind), ['return_overdue', 'gst_due', 'return_due', 'recurring_due', 'bills_to_accept', 'months_not_locked']);
});
console.log('\n' + pass + ' checks, 0 failed');
