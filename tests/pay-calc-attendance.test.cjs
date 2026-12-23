// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/attendance-shifts
 * OWNER cb-people · RISK money
 * tests/pay-calc-attendance.test.cjs — approved attendance weeks as the pay calculation's hours (b961). No database, no network: the approvals are a spy, the figures are the real library.
 *  · HAND CASES 4 and 8 of HAND-FIGURES-PAYROLL-AU.md reached through approved minutes: 28 hours = 1680 minutes gives [89600, 21500, 10752, 68100]; 30 hours + 6 typed overtime hours at 5625 an hour gives [146250, 28600, 13500, 117650] (the same figures as typing the hours).
 *  · ROUND ONCE: two weeks of 1 minute at 3333 an hour are 111 cents (sum then round), not 112 (round each week).
 *  · REFUSED BY CODE: a week not approved; hours typed too; overtime as an amount and in the weeks; overtime minutes without a typed rate; a salary with approved weeks; a rate with no weeks.
 *  · NOT DERIVED: nothing decides overtime: ordinary = worked minus the approver's typed overtime.
 *  · DOOR: no posting writer accepts attendance_weeks; the pay-door register names the double-pay blocker.
 *  · MUTANT: with the one-rounding removed (round per week) the 111-vs-112 case fails.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const calc = require('../lib/pay-calc');
const hours = require('../lib/pay-calc-hours');
const body = require('../lib/pay-calc-body');
const attStore = require('../lib/attendance-store');
const { PAYROLL } = require('../lib/reg-au-v1017');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const hourly = (rate, facts, frequency) => ({ pay_basis: 'hourly', rate_minor: rate, frequency: frequency || 'weekly', start_date: '2026-01-01', pack_json: Object.assign({}, FACTS, facts) });
const rules = (payDate) => ({ payroll: PAYROLL, payDate, extra_pay_period: false, whmRegistered: true });
const cents = (r) => [r.gross_minor, r.withheld_minor, r.super_minor, r.net_minor];
const P = '66666666-6666-4666-8666-000000000009';
const W1 = '2026-07-13', W2 = '2026-07-20';

/** the approvals the store would answer: Map('person|monday' → minutes) */
async function resolved(lines, approvals) {
  const keep = { ready: attStore.ready, approvedFor: attStore.approvedFor };
  attStore.ready = async () => true;
  attStore.approvedFor = async () => new Map(Object.entries(approvals));
  try { return (await hours.resolve('e1', 'i1', lines)).lines; } finally { Object.assign(attStore, keep); }
}
const calcOf = async (pay, line, approvals, payDate) => {
  const lines = await resolved([Object.assign({ person_id: P }, line)], approvals);
  return calc.calcLine(rules(payDate || '2026-07-24'), pay, lines[0]);
};

(async () => {
  await it('hand case 4 through approved minutes: 1680 minutes (28 hours) at 3200 an hour, no threshold = [89600, 21500, 10752, 68100], equal to typing "28"', async () => {
    const pay = hourly(3200, { tax_free_threshold: false });
    const viaWeeks = await calcOf(pay, { attendance_weeks: [W1] }, { [P + '|' + W1]: { worked_minutes: 1680, overtime_minutes: 0 } });
    assert.deepStrictEqual(cents(viaWeeks), [89600, 21500, 10752, 68100]);
    assert.strictEqual(viaWeeks.ordinary_minutes, 1680);
    assert.strictEqual(viaWeeks.overtime_minutes, 0);
    const typed = calc.calcLine(rules('2026-07-24'), pay, { person_id: P, hours: '28' });
    assert.deepStrictEqual(cents(typed), cents(viaWeeks));
    assert.ok(!('ordinary_minutes' in typed), 'a pay without weeks keeps its answer byte for byte');
  });
  await it('hand case 8 through approved minutes: 1800 ordinary + 360 typed overtime minutes at 5625 an hour = [146250, 28600, 13500, 117650]', async () => {
    const pay = hourly(3750, { tax_free_threshold: true });
    const r = await calcOf(pay, { attendance_weeks: [W1], overtime_rate_minor: 5625 }, { [P + '|' + W1]: { worked_minutes: 2160, overtime_minutes: 360 } }, '2026-08-21');
    assert.strictEqual(r.overtime_minor, 33750);
    assert.strictEqual(r.earned_minor, 112500);
    assert.deepStrictEqual(cents(r), [146250, 28600, 13500, 117650]);
    assert.strictEqual(r.ordinary_minutes, 1800);
  });
  await it('ROUND ONCE: two weeks of 1 minute at 3333 an hour are 111 cents, never 56 + 56', async () => {
    const r = await calcOf(hourly(3333, { tax_free_threshold: true }), { attendance_weeks: [W1, W2] }, { [P + '|' + W1]: { worked_minutes: 1, overtime_minutes: 0 }, [P + '|' + W2]: { worked_minutes: 1, overtime_minutes: 0 } });
    assert.strictEqual(r.earned_minor, 111);
  });
  await it('NOT DERIVED: worked 2400 with typed overtime 0 is all ordinary; the same worked with 300 typed is 2100 ordinary', async () => {
    const pay = hourly(3200, { tax_free_threshold: false });
    const none = await calcOf(pay, { attendance_weeks: [W1] }, { [P + '|' + W1]: { worked_minutes: 2400, overtime_minutes: 0 } });
    assert.strictEqual(none.ordinary_minutes, 2400);
    assert.strictEqual(none.overtime_minutes, 0);
    const some = await calcOf(pay, { attendance_weeks: [W1], overtime_rate_minor: 4800 }, { [P + '|' + W1]: { worked_minutes: 2400, overtime_minutes: 300 } });
    assert.strictEqual(some.ordinary_minutes, 2100);
    assert.strictEqual(some.overtime_minor, 24000);
  });
  await it('REFUSED: a week not approved (another person\'s or none) keeps its code and words inside the line; no figure is worked', async () => {
    const r = await calcOf(hourly(3200, {}), { attendance_weeks: [W1] }, { ['66666666-6666-4666-8666-00000000ffff|' + W1]: { worked_minutes: 600, overtime_minutes: 0 } });
    assert.strictEqual(r.refused.code, 'PAY_CALC_HOURS_NOT_APPROVED');
    assert.ok(!('gross_minor' in r));
    const half = await calcOf(hourly(3200, {}), { attendance_weeks: [W1, W2] }, { [P + '|' + W1]: { worked_minutes: 600, overtime_minutes: 0 } });
    assert.strictEqual(half.refused.code, 'PAY_CALC_HOURS_NOT_APPROVED', 'one of two weeks approved is still refused');
  });
  await it('REFUSED: hours typed AND weeks named; overtime as an amount AND in the weeks; overtime minutes without a rate; a salary with weeks; a rate with no weeks', async () => {
    const week = { [P + '|' + W1]: { worked_minutes: 600, overtime_minutes: 60 } };
    assert.strictEqual((await calcOf(hourly(3200, {}), { attendance_weeks: [W1], hours: '10' }, week)).refused.code, 'PAY_CALC_HOURS_CONFLICT');
    assert.strictEqual((await calcOf(hourly(3200, {}), { attendance_weeks: [W1], overtime_minor: 100, overtime_rate_minor: 4800 }, week)).refused.code, 'PAY_CALC_HOURS_CONFLICT');
    assert.strictEqual((await calcOf(hourly(3200, {}), { attendance_weeks: [W1] }, week)).refused.code, 'PAY_CALC_INPUT_MISSING');
    const salary = Object.assign(hourly(3200, {}), { pay_basis: 'salary', rate_minor: 8500000, frequency: 'fortnightly' });
    assert.strictEqual((await calcOf(salary, { attendance_weeks: [W1] }, { [P + '|' + W1]: { worked_minutes: 600, overtime_minutes: 0 } })).refused.code, 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(calc.calcLine(rules('2026-07-24'), hourly(3200, {}), { person_id: P, hours: '10', overtime_rate_minor: 4800 }).refused.code, 'PAY_CALC_INPUT_INVALID');
  });
  await it('before b961 runs: weeks named = ATT_UNAVAILABLE for the whole run; lines with no weeks never touch the store', async () => {
    const keep = attStore.ready;
    attStore.ready = async () => false;
    try {
      assert.strictEqual((await hours.resolve('e1', 'i1', [{ person_id: P, attendance_weeks: [W1] }])).problem.code, 'ATT_UNAVAILABLE');
      const plain = [{ person_id: P, hours: '8' }];
      assert.deepStrictEqual((await hours.resolve('e1', 'i1', plain)).lines, plain);
    } finally { attStore.ready = keep; }
  });
  await it('THE BODY: attendance_weeks is 1 to 6 Mondays, none twice; a non-Monday, an empty list, text are refused; the internal keys cannot be sent', () => {
    const line = (more) => body.check({ pay_date: '2026-07-24', lines: [Object.assign({ person_id: P }, more)] });
    assert.ok(line({ attendance_weeks: [W1] }).value);
    [[], [W1, W1], ['2026-07-14'], 'x', [1], ['2026-07-13', '2026-07-20', '2026-07-27', '2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24']].forEach((weeks) => assert.ok(line({ attendance_weeks: weeks }).refuse, JSON.stringify(weeks)));
    assert.ok(line({ attendance: { ordinary_minutes: 9999, overtime_minutes: 0 } }).refuse, 'the resolved minutes cannot be sent by a client');
    assert.ok(line({ attendance_refusal: { code: 'X' } }).refuse);
  });
  await it('DOOR: no posting writer takes attendance_weeks except through the weeksOf of the pay-run store (S05); the register names the double-pay blocker', () => {
    for (const file of ['lib/posting-pay-run.js', 'lib/books-staff-payment.js', 'lib/books-pay-run.js']) {
      const full = path.join(API, file);
      if (fs.existsSync(full)) assert.ok(!/attendance_weeks|attendance_week/.test(fs.readFileSync(full, 'utf8')), file + ' must not take attendance');
    }
    assert.ok(/function weeksOf\(body\)/.test(fs.readFileSync(path.join(API, 'lib/pay-run-staff.js'), 'utf8')), 'the one reader of the weeks a run names is lib/pay-run-staff.js weeksOf');
    const register = require('../data/pay-door-register.json');
    assert.ok(register.blockers_before_live.some((line) => /two pay runs/.test(line) && /attendance_week_paid/.test(line) && /S05/.test(line)));
  });
  console.log(pass + ' passed');
})();
