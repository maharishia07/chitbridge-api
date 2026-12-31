// @guard
/**
 * tests/period-year-end.test.cjs: a return period that has started and ends in the next calendar year is in the table (books-period.returnPeriods).
 * New Zealand keys a period by the year it ENDS in, so December's period was in neither table until 1 January and its entries stood in no return.
 * A period that has not started is never listed; a running one is not owed. The UAE keys by the year a period starts in (control); Australia and India are as they were.
 */
const assert = require('assert');
const Period = require('../lib/books-period');
const { endedOwed } = require('../lib/books-cashflow-return');
const packOf = (country) => require('../lib/regulation').packFor(country);
const periodsOf = (country, asked, day) => Period.returnPeriods(packOf(country), asked, day).periods;

/* each check counts itself once it held: the runner refuses a file that says no number */
let checks = 0;
const ok = (held, why) => { assert.ok(held, why); checks += 1; };
const same = (got, want, why) => { assert.deepStrictEqual(got, want, why); checks += 1; };

function runs(asked, day, id, start) {
  const list = periodsOf('NZ', asked, day);
  const found = list.find((row) => row.period === id);
  ok(found && found.start === start, id + ' is missing on ' + day + ': ' + list.map((row) => row.period).join(', '));
  same(list.filter((row) => row.start > day && row.end > day.slice(0, 4) + '-12-31').map((row) => row.period), [], 'a period of next year that has not started is not listed');
  ok(!endedOwed(list, day, new Set(), '2026-04-01').some((row) => row.period === id), id + ' is running, not owed');
}

runs({ frequency: '2-monthly', stagger: 'A' }, '2026-12-15', '2026-12/2027-01', '2026-12-01');
runs({ frequency: '6-monthly', balance_month: 3 }, '2026-12-15', '2026-10/2027-03', '2026-10-01');
runs({ frequency: '6-monthly', balance_month: 5 }, '2026-12-01', '2026-12/2027-05', '2026-12-01'); /* a financial year ending in May; its first day */
ok(!periodsOf('NZ', { frequency: '2-monthly', stagger: 'A' }, '2026-11-30').some((row) => row.period === '2026-12/2027-01'), 'the day before it starts it is not listed');

const uae = periodsOf('AE', { stagger: '1' }, '2026-12-15');
ok(uae.some((row) => row.period === '2026-11/2027-01'), 'UAE stagger 1: November to January');

const australia = periodsOf('AU', {}, '2026-12-15').map((row) => row.period);
same([australia.length, australia[0], australia[australia.length - 1]], [8, '2025-Q1', '2027-Q4']); /* a quarter is named by the calendar year it starts in */
same(periodsOf('IN', {}, '2026-12-15'), []);
console.log('period-year-end: ok, ' + checks + ' checks');
