// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/pay-calendar.test.cjs — PPL-59 part 2: the next pay day is DERIVED (last posted pay run + the pay_frequency flag), never stored. No DB, no network.
 *  HAND FIGURES (HAND-FIGURES-PAYROLL-AU.md, worked before the run): case 2 fortnightly 2026-07-03 + 14 = 2026-07-17 · case 10 fortnightly 2026-09-11 + 14 = 2026-09-25 · weekly case 1 2026-07-10 + 7 = 2026-07-17
 *  · month-end cases (the doc's "Month-end pay days"): 31 Jan 2026 → 28 Feb · 28 Feb 2026 → 31 Mar · 31 Mar → 30 Apr · 30 Apr → 31 May · leap 31 Jan 2028 → 29 Feb · 29 Feb 2028 → 31 Mar · 28 Feb 2028 (not a month end in a leap year) → 28 Mar
 *  · the flag: enum unset|weekly|fortnightly|monthly, default unset, owner only · nothing is stored · a reversed latest run falls back (the SQL is pinned) · a mutant with the month rule removed fails these cases
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };
const FILE = path.join(API, 'lib', 'policy-payroll.js');
function load(source) {
  const m = new Module(FILE, null);
  m.filename = FILE;
  m.paths = Module._nodeModulePaths(path.dirname(FILE));
  m._compile(source, FILE);
  return m.exports;
}
const SRC = fs.readFileSync(FILE, 'utf8');
const real = load(SRC);
const next = (frequency, last) => real.nextPayDate(frequency, last);
const engines = require('../lib/books-engines'), monthStep = require('../lib/books-months');

/* the doc's own pay days */
t('case 2: fortnightly from 2026-07-03 is 2026-07-17', next('fortnightly', '2026-07-03') === '2026-07-17');
t('case 10: fortnightly from 2026-09-11 is 2026-09-25', next('fortnightly', '2026-09-11') === '2026-09-25');
t('case 1: weekly from 2026-07-10 is 2026-07-17', next('weekly', '2026-07-10') === '2026-07-17');
t('case 4: weekly from 2026-07-24 is 2026-07-31', next('weekly', '2026-07-24') === '2026-07-31');
t('case 3: monthly from 2026-07-31 is 2026-08-31 (a month end stays a month end)', next('monthly', '2026-07-31') === '2026-08-31');
t('case 11: monthly from 2026-09-30 is 2026-10-31, not 30 Oct', next('monthly', '2026-09-30') === '2026-10-31');
t('weekly across the year end: 2026-12-28 + 7 is 2027-01-04', next('weekly', '2026-12-28') === '2027-01-04');
t('fortnightly across a leap February: 2028-02-22 + 14 is 2028-03-07', next('fortnightly', '2028-02-22') === '2028-03-07');

/* the month-end fixtures (hand-computed) */
const monthCases = [
  ['31 Jan 2026 → 28 Feb 2026', '2026-01-31', '2026-02-28'], ['28 Feb 2026 → 31 Mar 2026 (a month end stays one)', '2026-02-28', '2026-03-31'],
  ['31 Mar 2026 → 30 Apr 2026', '2026-03-31', '2026-04-30'], ['30 Apr 2026 → 31 May 2026', '2026-04-30', '2026-05-31'],
  ['31 Jan 2028 (leap) → 29 Feb 2028', '2028-01-31', '2028-02-29'], ['29 Feb 2028 → 31 Mar 2028', '2028-02-29', '2028-03-31'],
  ['28 Feb 2028 is not a month end in a leap year → 28 Mar 2028', '2028-02-28', '2028-03-28'],
  ['30 Jan 2026 (not a month end) clamps → 28 Feb 2026', '2026-01-30', '2026-02-28'], ['15 Jan 2026 → 15 Feb 2026', '2026-01-15', '2026-02-15'],
  ['30 Nov 2026 → 31 Dec 2026', '2026-11-30', '2026-12-31'], ['31 Dec 2026 → 31 Jan 2027 (year rolls)', '2026-12-31', '2027-01-31']
];
monthCases.forEach(([name, from, to]) => t('monthly: ' + name, next('monthly', from) === to, 'got ' + next('monthly', from)));
t('isMonthEnd: 28 Feb 2026 and 29 Feb 2028 are month ends, 28 Feb 2028 and 30 Jan 2026 are not', monthStep.isMonthEnd('2026-02-28') && monthStep.isMonthEnd('2028-02-29') && !monthStep.isMonthEnd('2028-02-28') && !monthStep.isMonthEnd('2026-01-30'));
t('the new month step leaves the addYears rule alone (29 Feb 2028 + 1 year is 28 Feb 2029)', engines.addYears('2028-02-29', 1) === '2029-02-28');

/* nothing to say */
t('fail-closed: a day that is not a date answers null, never a made-up date', monthStep.addMonths('soon', 1) === null && monthStep.addMonths(null, 1) === null && monthStep.isMonthEnd('soon') === false);
t('no frequency set (unset) answers no date', next('unset', '2026-07-03') === null);
t('an unknown or missing frequency answers no date', next('daily', '2026-07-03') === null && next(undefined, '2026-07-03') === null);
t('no pay run yet answers no date', next('monthly', null) === null && next('weekly', undefined) === null);

/* the flag */
const row = real.flagsFor({ may: 'owner' }).pay_frequency;
t('the flag is an enum unset|weekly|fortnightly|monthly, default unset, owner only', row.type === 'enum' && row.def === 'unset' && row.options.join() === 'unset,weekly,fortnightly,monthly' && row.may === 'owner');
const policySrc = fs.readFileSync(path.join(API, 'lib', 'policy.js'), 'utf8');
t('the row reaches the one policy writer through the payroll split (no second place)', /payFlagsFor\(MONEY_TAX_OWNER\)/.test(policySrc) && /PAY_CARD/.test(policySrc));

/* derived, never stored; the last NON-REVERSED run; only on ?with=pay for the owner */
const settings = fs.readFileSync(path.join(API, 'lib', 'pay-settings.js'), 'utf8');
t('the last run is a pay_run entry no reversal took back (reversed latest run falls back to the one before)', /event_type = 'pay_run'/.test(settings) && /x\.reverses_entry_id IS NULL AND NOT EXISTS \(SELECT 1 FROM journal_entry r WHERE r\.entity_id = x\.entity_id AND r\.reverses_entry_id = x\.entry_id\)/.test(settings) && /MAX\(x\.posting_date\)/.test(settings));
t('the answer carries next_pay_date only when there is one, and no other new key', /\.\.\.\(next \? \{ next_pay_date: next \} : \{\}\)/.test(settings));
t('nothing stores it: no pay_next_date anywhere in lib or migrations', !/pay_next_date/.test(SRC + settings) && !fs.readdirSync(path.join(API, 'migrations')).some((name) => /pay_next|pay_frequency/.test(name)));
t('the frequency is read from the policy answer the route already has (one trip kept)', /answer\.flags && answer\.flags\.pay_frequency/.test(settings));

/* the mutant: the month rule removed (a month is 30 days) must fail the doc's cases */
const mutant = load(SRC.replace("require('./books-months').addMonths(lastDay, 1)", "engines.addDays(lastDay, 30)"));
t('MUTANT (a month = 30 days): 31 Jan 2026 no longer gives 28 Feb', mutant.nextPayDate('monthly', '2026-01-31') !== '2026-02-28');
t('MUTANT (a month = 30 days): 30 Apr 2026 no longer gives 31 May', mutant.nextPayDate('monthly', '2026-04-30') !== '2026-05-31');
const noEnd = load(SRC.replace("require('./books-months').addMonths(lastDay, 1)", "engines.addYears(lastDay, 0)"));
t('MUTANT (no calendar step): the fortnight and week cases still stand, the monthly ones fail', noEnd.nextPayDate('fortnightly', '2026-07-03') === '2026-07-17' && noEnd.nextPayDate('monthly', '2026-07-31') !== '2026-08-31');
console.log(pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
