// @guard
/**
 * tests/last-day-running.test.cjs: a period is still running until the shop's day is past its last day (books-report-period.stillRunning), asked of every reader that marks a running period.
 * Fixed days only, for a month, a quarter and a year: the day before the last, the last day, the day after. The clock never decides.
 */
const strict = require('assert');
let checks = 0;
const counted = (name) => (...args) => {
  strict[name](...args); /* throws on a difference, so only a proved answer is counted */
  checks += 1;
};
const assert = { ok: counted('ok'), strictEqual: counted('strictEqual'), deepStrictEqual: counted('deepStrictEqual') };
const { stillRunning } = require('../lib/books-report-period');
const { lastAsk } = require('../lib/books-pl-compare');
const { quarterPlan } = require('../lib/books-tb-series');
const { planOf } = require('../lib/books-bs-months');
const { withChanges } = require('../lib/books-returns-periods');

const pack = require('../lib/regulation').packFor('AU');
const Books = { packOf: () => pack };
const spansOf = (by, shopDay, last) => lastAsk(Books, { query: Object.assign({ by, count: '2' }, last ? { last } : {}), books: {} }, shopDay).spans;
const lastOf = (spans) => spans[spans.length - 1];

/* [kind, first day, last day, day before, day after] */
const CASES = [
  ['month', '2026-12-01', '2026-12-31', '2026-12-30', '2027-01-01'],
  ['quarter', '2026-10-01', '2026-12-31', '2026-12-30', '2027-01-01'],
  ['year', '2026-07-01', '2027-06-30', '2027-06-29', '2027-07-01']
];
CASES.forEach(([by, from, to, before, after]) => {
  assert.deepStrictEqual(lastOf(spansOf(by, before)), { from, to: before, partial: true }, by + ': the day before the last runs, read to that day');
  assert.deepStrictEqual(lastOf(spansOf(by, to)), { from, to, partial: true }, by + ': the last day still runs');
  assert.deepStrictEqual(spansOf(by, after, to)[1], { from, to }, by + ': the day after, asked to its end, is finished');
  assert.strictEqual(stillRunning(to, after), false);
  const marks = (day) => withChanges([{ end: '2026-01-31', net_minor: 100 }, { end: to, net_minor: 200 }], day, 'AUD')[1].change_why;
  assert.ok(/still running/.test(marks(to) || ''), by + ': the returns column says the same on the last day: ' + marks(to));
  assert.strictEqual(marks(after), undefined, by + ': the returns column is finished the day after');
});

/* the trial balance asks to a chosen day with the shop's own day beside it: a chosen past end day stays finished, a picked future day is not cut */
const tb = (asOf, shopDay) => lastOf(lastAsk(Books, { query: { by: 'quarter', count: '2', last: asOf }, books: {} }, '2099-01-01', shopDay).spans);
assert.deepStrictEqual(tb('2026-03-31', '2026-12-31'), { from: '2026-01-01', to: '2026-03-31' });
assert.deepStrictEqual(tb('2026-12-31', '2026-12-31'), { from: '2026-10-01', to: '2026-12-31', partial: true });

const open = { isBefore: () => false };
const month = (day) => planOf(['2026-12'], day, open, null)[0];
assert.deepStrictEqual([month('2026-12-30').to_date, month('2026-12-31').to_date, month('2027-01-01').to_date], [true, true, false]);
assert.deepStrictEqual([month('2026-12-31').as_at, month('2027-01-01').as_at], ['2026-12-31', '2026-12-31']);

const second = (asOf, shopDay) => quarterPlan(pack, asOf, shopDay)[1]; /* AU: October to December */
assert.deepStrictEqual(second('2026-12-31', '2026-12-31'), { day: '2026-12-31', to_date: true });
assert.deepStrictEqual(second('2026-12-31', '2027-01-01'), { day: '2026-12-31' });

/* a period is not closed or locked on its own last day (today's takings would be refused), and the period list says "ended" only the day after */
const clock = require('../lib/shop-clock');
const realToday = clock.today;
const { refuseUnfinished } = require('../lib/books-period');
const { withStates } = require('../lib/books-year-past');
const refusedOn = (day) => {
  clock.today = () => day;
  try {
    refuseUnfinished('FY27 Dec 2026', '2026-12-31', {});
    return null;
  } catch (err) {
    return err.code;
  } finally {
    clock.today = realToday;
  }
};
assert.deepStrictEqual(['2026-12-30', '2026-12-31', '2027-01-01'].map(refusedOn), ['PERIOD_NOT_ENDED', 'PERIOD_NOT_ENDED', null]);
const endedOn = (day) => withStates([{ period: '2026-12', start: '2026-12-01', end: '2026-12-31' }], [], day, null)[0].ended;
assert.deepStrictEqual(['2026-12-30', '2026-12-31', '2027-01-01'].map(endedOn), [false, false, true]);
console.log('last-day-running: ' + checks + ' checks');
