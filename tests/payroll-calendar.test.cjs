// @guard
/**
 * tests/payroll-calendar.test.cjs — payui-1224: the pay calendar's pure parts (no database): the range refusal, the missed and late pay days, the grouping of the statement's rows.
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK money
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const calendar = require('../lib/payroll-calendar');

const said = (value) => JSON.stringify(value);

test('a range of 13 months is read, a day more or a backward one is refused', () => {
  assert.strictEqual(calendar.rangeProblem('2026-01-01', '2027-01-31'), null);
  assert.strictEqual(calendar.rangeProblem('2026-01-01', '2027-02-01').status, 422);
  assert.strictEqual(calendar.rangeProblem('2026-02-01', '2026-01-01').status, 422);
  assert.strictEqual(calendar.rangeProblem('', '2026-01-01').status, 422);
  assert.deepStrictEqual(calendar.rangeProblem('', 'soon').errors.map((one) => one.field), ['from', 'to'], 'every bad field is named');
});

const run = (date, from, to) => ({ date, periods: [{ from, to }] });
const flags = (runs, today) => calendar.flagsOf(runs, today).map((flag) => [flag.kind, flag.date, flag.from, flag.to].join(' '));

test('fortnights back to back raise nothing, and one paid a day early raises nothing', () => {
  assert.deepStrictEqual(flags([run('2026-09-11', '2026-08-29', '2026-09-11'), run('2026-09-24', '2026-09-12', '2026-09-25')], '2026-10-01'), []);
});

test('an off-cycle run inside a period raises nothing; a skipped period between two runs is missed', () => {
  assert.deepStrictEqual(flags([run('2026-09-11', '2026-08-29', '2026-09-11'), run('2026-09-15', '2026-09-01', '2026-09-11'), run('2026-10-09', '2026-09-26', '2026-10-09')], '2026-10-10'), ['missed 2026-09-25 2026-09-12 2026-09-25']);
});

test('the period after the last run is missed only once it has ended and the usual pay lag has passed', () => {
  const runs = [run('2026-09-30', '2026-09-01', '2026-09-30')];
  assert.deepStrictEqual(flags(runs, '2026-10-31'), []);
  assert.deepStrictEqual(flags(runs, '2026-11-01'), ['missed 2026-10-31 2026-10-01 2026-10-31']);
});

test('a monthly run paid on the Friday before raises nothing; paid after the next month ended is late', () => {
  assert.deepStrictEqual(flags([run('2026-09-28', '2026-09-01', '2026-09-30'), run('2026-10-30', '2026-10-01', '2026-10-31')], '2026-11-02'), []);
  assert.deepStrictEqual(flags([run('2026-11-02', '2026-09-01', '2026-09-30')], '2026-11-02').slice(0, 1), ['late 2026-11-02 2026-09-01 2026-09-30']);
});

test('rows of one day and two periods stay one pay day with both periods', () => {
  const row = (name, from) => ({ day: '2026-09-25', period_from: from, period_to: '2026-09-25', person: name, employee_id: name, name, currency: 'AUD', gross_minor: '100', withheld_minor: '10', super_minor: '12', net_minor: '90', lines: 1 });
  const days = calendar.payDaysOf([row('a', '2026-09-12'), row('b', '2026-09-19')]);
  assert.strictEqual(days.length, 1);
  assert.strictEqual(days[0].periods.length, 2);
  assert.strictEqual(days[0].totals.by_currency[0].gross_minor, 200);
});
