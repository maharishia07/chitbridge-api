// @guard
'use strict';
/**
 * tests/nz-return-period-w48.test.cjs — W-48 (Walk 2 Dec 2026, P1): a NZ shop chose "Every two months" at setup and the To do page showed the pack's raw refusal
 * ("Say the filing frequency …"). The saved value ('2-monthly-A') now resolves THROUGH the pack's returns.periodChoices to its own { frequency, stagger } (country-asks.returnQueryOf,
 * the ONE place), and books-period.returnPeriods reads it for any pack that names its periods. Both directions: A ends Jan…Nov, B ends Feb…Dec, monthly 12, an unknown value is refused
 * with a code, 6-monthly (balance month is the owner's open decision) is refused with a code, a shop that has chosen nothing gets a "needs" answer (tasks, not a refusal).
 * AE keeps its stagger, AU is unchanged.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../lib/country-asks');
const regulation = require('../lib/regulation');
const P = require('../lib/books-period');

const NZ = regulation.packFor('NZ');
const DAY = '2026-12-02';
const queryFor = (period) => A.returnQueryOf({ period }, {}, NZ);
const endMonthsOf = (table, year) => table.periods.filter((p) => p.end.slice(0, 4) === String(year)).map((p) => p.end.slice(5, 7));

test("'2-monthly-A' → periods ending Jan, Mar, May, Jul, Sep, Nov", () => {
  const table = P.returnPeriods(NZ, queryFor('2-monthly-A'), DAY);
  assert.deepEqual(endMonthsOf(table, 2026), ['01', '03', '05', '07', '09', '11']);
});
test("'2-monthly-B' → periods ending Feb, Apr, Jun, Aug, Oct, Dec", () => {
  const table = P.returnPeriods(NZ, queryFor('2-monthly-B'), DAY);
  assert.deepEqual(endMonthsOf(table, 2026), ['02', '04', '06', '08', '10', '12']);
});
test("'monthly' → twelve periods a year", () => {
  const table = P.returnPeriods(NZ, queryFor('monthly'), DAY);
  assert.equal(endMonthsOf(table, 2026).length, 12);
});
test('a shop that has chosen nothing: a needs answer with the pack words, never a throw', () => {
  const table = P.returnPeriods(NZ, A.returnQueryOf({}, {}, NZ), DAY);
  assert.equal(table.needs, 'period');
  assert.deepEqual(table.periods, []);
  assert.ok(table.why);
});
test('6-monthly: a needs answer carrying the code on a read path (To do, return screen, year close never throw); the lodge action refuses with the same code', () => {
  const table = P.returnPeriods(NZ, queryFor('6-monthly'), DAY);
  assert.equal(table.needs, 'balance_month');
  assert.equal(table.code, 'RETURN_PERIOD_NEEDS_BALANCE_MONTH');
  assert.deepEqual(table.periods, []);
});
test('the return-due reader (books-cashflow-return) reads the same held query: NZ 2-monthly A puts the due date of the period holding the day', () => {
  const C = require('../lib/books-cashflow-return');
  const none = C.returnDueFor(NZ, DAY, {});
  assert.equal(none.due_date, null, 'nothing chosen: unknown, not a refusal');
  const held = C.returnDueFor(NZ, '2026-10-02', queryFor('2-monthly-A'));
  assert.ok(held.due_date, 'chosen: a due date ' + JSON.stringify(held));
  const monthly = C.returnDueFor(NZ, '2026-10-02', queryFor('monthly'));
  assert.notEqual(held.due_date, monthly.due_date, 'the due date follows the chosen pattern');
});
test('stored guard: the To do / year close readers carry the held period query (source pin on the one reader)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../lib/books-cashflow-return.js'), 'utf8');
  assert.ok(/heldAnswersInto/.test(src) && src.includes('nextReturnDue(pack, asOf, held)'), 'nextReturnFigure reads the held answers');
});
test('an unknown value: refused with a code; a held answer the pack no longer offers is dropped, not trusted', () => {
  assert.throws(() => P.returnPeriods(NZ, { frequency: 'weekly' }, DAY), (e) => e.code === 'RETURN_PERIOD_UNKNOWN' && e.refused === true);
  assert.deepEqual(A.returnQueryOf({ period: 'fortnightly' }, {}, NZ), {});
});
test('the resolve is data: the query carries the choice\'s own frequency and stagger', () => {
  assert.deepEqual(queryFor('2-monthly-B'), { frequency: '2-monthly', stagger: 'B' });
  assert.deepEqual(queryFor('monthly'), { frequency: 'monthly' });
});
test('AE keeps its stagger (value 1..4 → stagger the choice names); AU asks no period and is untouched', () => {
  const AE = regulation.packFor('AE');
  assert.equal(A.returnQueryOf({ period: '2' }, {}, AE).stagger, '2');
  assert.equal(A.returnQueryOf({ period: '4' }, {}, AE).stagger, '4');
  const AU = regulation.packFor('AU');
  assert.deepEqual(A.returnQueryOf({}, { frequency: 'monthly' }, AU), { frequency: 'monthly' });
});
/* The turn of the calendar year, on days given in (1 Jan 2027). HAND: NZ's financial year runs from 1 April, so on 1 Jan 2027 last year is Apr 2025 - Mar 2026 and its months from April 2025 stay listed:
   9 months of 2025 + 12 of 2026 + 12 of 2027 = 33; on 31 Dec 2026 it is 12 of 2025 + 12 of 2026 = 24, as before. AU (from 1 July) has 8 quarters from 1 Jul 2025 on both days. */
const holds = (table, day) => table.periods.some((p) => p.start <= day && day <= p.end);
const startsOf = (table) => table.periods.map((p) => p.start);
test('NZ monthly on 31 Dec and 1 Jan: last financial year stays listed (August 2025 can still be closed)', () => {
  const before = P.returnPeriods(NZ, queryFor('monthly'), '2026-12-31'), after = P.returnPeriods(NZ, queryFor('monthly'), '2027-01-01');
  assert.deepEqual([before.periods.length, startsOf(before)[0]], [24, '2025-01-01']);
  assert.deepEqual([after.periods.length, startsOf(after)[0]], [33, '2025-04-01']);
  assert.ok(holds(after, '2025-08-10') && !holds(after, '2025-03-10'));
  const around = require('../lib/books-cashflow-return').returnPeriodsAround(NZ, '2027-01-01', queryFor('monthly'));
  assert.ok(holds(around, '2025-08-10'), 'the reader that is given no years of the books says the same');
});
test('NZ: a year the books hold is listed from its own April', () => {
  const table = P.returnPeriods(NZ, queryFor('monthly'), '2027-01-01', ['2023-24']);
  assert.ok(holds(table, '2023-04-10') && !holds(table, '2023-03-10') && !holds(table, '2024-08-10'));
});
test('AE by stagger: a shop with no older books is as before; a year the books hold is listed', () => {
  const AE = regulation.packFor('AE'), asked = { stagger: '1' };
  assert.ok(holds(P.returnPeriods(AE, asked, '2026-12-31'), '2025-08-10'));
  const after = P.returnPeriods(AE, asked, '2027-01-01');
  assert.ok(holds(after, '2026-08-10') && !holds(after, '2025-08-10'));
  assert.ok(holds(P.returnPeriods(AE, asked, '2027-01-01', ['2025', '2026']), '2025-08-10'));
});
test('AU is unchanged on both days', () => {
  for (const day of ['2026-12-31', '2027-01-01']) {
    const table = P.returnPeriods(regulation.packFor('AU'), {}, day);
    assert.deepEqual([table.periods.length, startsOf(table)[0]], [8, '2025-07-01']);
  }
});
test('a value the screen sends still wins over the held answer', () => {
  assert.equal(A.returnQueryOf({ period: 'monthly' }, { frequency: '2-monthly', stagger: 'A' }, NZ).stagger, 'A');
});
