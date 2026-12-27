'use strict';
// @guard
/**
 * tests/books-bs-months.test.cjs — ACC-475 lib/books-bs-months: the months asked, the days they are read at, and what a month not read shows.
 * HAND: August is not read (null everywhere, never 0); Bank is 500.00 in July and 800.00 in September: change from the first month +300.00, from the month before null.
 */
const assert = require('assert');
const Months = require('../lib/books-bs-months');

let passed = 0,
  failed = 0;
const check = (name, run) => {
  try {
    run();
    passed++;
    console.log('  ok ' + name);
  } catch (failure) {
    failed++;
    console.log('  FAIL ' + name + ' — ' + failure.message);
  }
};

check('the months from first to last, over a year end', () => assert.deepStrictEqual(Months.monthsAsked('2026-11', '2027-02'), { months: ['2026-11', '2026-12', '2027-01', '2027-02'] }));
check('thirteen months are read, fourteen are refused in words', () => {
  assert.strictEqual(Months.monthsAsked('2026-01', '2027-01').months.length, Months.MOST_MONTHS);
  assert.ok(/13 months or fewer/.test(Months.monthsAsked('2026-01', '2027-02').wrong));
});
check('a month not written as YYYY-MM, or a first month after the last, is refused', () => {
  for (const pair of [['2026-13', '2026-12'], [undefined, '2026-12'], ['2026-12', '2026-1'], ['2026-12', '2026-11']]) assert.ok(Months.monthsAsked(pair[0], pair[1]).wrong, JSON.stringify(pair));
});
check('the running month is read at today; a month to come or before the books is marked, not read', () => {
  const startLib = { isBefore: (day, begin) => day < begin };
  const plan = Months.planOf(['2026-06', '2026-07', '2026-12', '2027-01'], '2026-12-27', startLib, '2026-07-01');
  assert.deepStrictEqual(plan.map((month) => [month.as_at, month.to_date, month.before_books, month.future]), [['2026-06-30', false, true, false], ['2026-07-31', false, false, false], ['2026-12-27', true, false, false], ['2027-01-31', false, false, true]]);
});

const oneMonth = (bank, loan) => ({
  totals: { total_assets: bank, total_liabilities: loan, total_equity: bank - loan, total_liab_equity: bank, net_assets: bank - loan },
  balanced: true,
  sides: {
    assets: [{ code: '1200', name: 'Bank', amount_minor: bank, group: { code: '1', name: 'Assets' } }],
    liabilities: loan ? [{ code: '2500', name: 'Loan', amount_minor: loan, group: { code: '2', name: 'Liabilities' } }] : [],
    equity: []
  }
});
const plan = ['2026-07', '2026-08', '2026-09'].map((month) => ({ month, as_at: month + '-30', to_date: false, before_books: false }));
const answer = Months.answerOf(plan, [oneMonth(50000, 0), null, oneMonth(80000, 2000)], 'AUD');

check('a month not read shows null in every figure, never 0', () => {
  assert.deepStrictEqual(answer.balanced, [true, null, true]);
  assert.deepStrictEqual(answer.totals.total_assets.minor, [50000, null, 80000]);
  assert.deepStrictEqual(answer.rows.map((row) => row.minor), [[50000, null, 80000], [0, null, 2000]]);
  assert.deepStrictEqual(answer.groups.liabilities[0].minor, [0, null, 2000]);
});
check('the change is against the first month with figures; against a month not read it is null', () => {
  assert.strictEqual(answer.first, '2026-07');
  assert.deepStrictEqual([answer.rows[0].change_first_minor, answer.rows[0].change_prev_minor], [30000, null]);
  assert.deepStrictEqual([answer.totals.net_assets.change_first_minor, answer.totals.net_assets.change_prev_minor], [28000, null]);
});
check('no month read at all: no first month and no change', () => {
  const none = Months.answerOf(plan, [null, null, null], 'AUD');
  assert.strictEqual(none.first, null);
  assert.strictEqual(none.totals.total_assets.change_first_minor, null);
  assert.deepStrictEqual(none.rows, []);
});

console.log('  ' + passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
