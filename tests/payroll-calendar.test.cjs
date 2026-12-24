/**
 * tests/payroll-calendar.test.cjs — payui-1224: the pay calendar's pure parts (no database): the range refusal, the missed and late pay days, the grouping of the statement's rows.
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK money
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const calendar = require('../lib/payroll-calendar');

const said = (value) => JSON.stringify(value);

test('a range of 13 months is read, a longer or backward one is refused', () => {
  assert.strictEqual(calendar.rangeProblem('2026-01-01', '2027-02-01'), null);
  assert.strictEqual(calendar.rangeProblem('2026-01-01', '2027-02-02').status, 400);
  assert.strictEqual(calendar.rangeProblem('2026-02-01', '2026-01-01').status, 400);
  assert.strictEqual(calendar.rangeProblem('', '2026-01-01').status, 400);
});

test('a fortnight with no run is missed; a run after its day is late', () => {
  assert.strictEqual(said(calendar.expectedFlags('fortnightly', ['2026-09-11', '2026-09-25'], '2026-10-09')), '[]');
  assert.strictEqual(said(calendar.expectedFlags('fortnightly', ['2026-09-11', '2026-09-28'], '2026-09-30')), said([{ kind: 'late', date: '2026-09-28', expected: '2026-09-25' }]));
  assert.strictEqual(said(calendar.expectedFlags('fortnightly', ['2026-09-11'], '2026-10-10')), said([{ kind: 'missed', date: '2026-09-25' }, { kind: 'missed', date: '2026-10-09' }]));
});

test('rows of one day and two periods stay one pay day with both periods', () => {
  const row = (name, from) => ({ day: '2026-09-25', period_from: from, period_to: '2026-09-25', person: name, employee_id: name, name, currency: 'AUD', gross_minor: '100', withheld_minor: '10', super_minor: '12', net_minor: '90', lines: 1 });
  const days = calendar.payDaysOf([row('a', '2026-09-12'), row('b', '2026-09-19')]);
  assert.strictEqual(days.length, 1);
  assert.strictEqual(days[0].periods.length, 2);
  assert.strictEqual(days[0].totals.by_currency[0].gross_minor, 200);
});
