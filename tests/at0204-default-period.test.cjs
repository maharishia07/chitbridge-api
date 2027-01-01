/**
 * at0204-default-period.test.cjs — AT-03 (walk 25 Nov 2026): the ONE default period of a tax return (AU BAS quarter, AE VAT201 period).
 * Rule: named period, else the period holding a day asked (not after today), else the latest ENDED period that is not closed (what is due to lodge),
 * else the period running today, else the latest ended, else the first. Hand figures: today 2026-11-25, FY27 quarters (Jul-Sep, Oct-Dec, Jan-Mar, Apr-Jun).
 * Run: node tests/at0204-default-period.test.cjs
 * CARD      14-accounting/README
 */
'use strict';
const assert = require('assert');
const { choosePeriod } = require('../lib/books-period');
const TODAY = '2026-11-25';
const q = (period, start, end, closed) => ({ period, start, end, ended: end <= TODAY, closed: !!closed });
const quarters = (closed1) => [q('2026-Q1', '2026-07-01', '2026-09-30', closed1), q('2026-Q2', '2026-10-01', '2026-12-31'), q('2027-Q3', '2027-01-01', '2027-03-31'), q('2027-Q4', '2027-04-01', '2027-06-30')];
const pick = (periods, query, on) => choosePeriod(periods, query, on, TODAY).period;

assert.strictEqual(pick(quarters(false), {}, null), '2026-Q1', 'Jul-Sep ended and not closed: the one to lodge, never the future Q4');
assert.strictEqual(pick(quarters(true), {}, null), '2026-Q2', 'Jul-Sep closed: the quarter running today (Oct-Dec 2026)');
assert.notStrictEqual(pick(quarters(true), {}, null), '2027-Q4', 'a future quarter is never the default');
assert.strictEqual(pick(quarters(false), { period: '2027-Q3' }, null), '2027-Q3', 'a period named is honoured');
assert.strictEqual(pick(quarters(false), {}, '2026-11-01'), '2026-Q2', 'a day asked names its quarter');
assert.throws(() => pick(quarters(false), { period: 'nope' }, null), (e) => e.code === 'RETURN_PERIOD_UNKNOWN' && e.refused === true, 'an unknown name is refused, never the default in its place (booksfix2-1224; it fell to 2026-Q1 in silence)');
/* AE: the VAT201 table is the same shape, so the same rule: Feb-Apr and May-Jul 2026 stagger 1, today 2026-06-10 */
const ae = [{ period: '2026-02/2026-04', start: '2026-02-01', end: '2026-04-30', ended: true }, { period: '2026-05/2026-07', start: '2026-05-01', end: '2026-07-31', ended: false }];
assert.strictEqual(choosePeriod(ae, {}, null, '2026-06-10').period, '2026-02/2026-04');
assert.strictEqual(choosePeriod(ae.map((p, i) => (i ? p : Object.assign({}, p, { closed: true }))), {}, null, '2026-06-10').period, '2026-05/2026-07');
/* P2-4: two ended, unclosed quarters -> the EARLIEST (the overdue one), never the later one and never the part quarter running today */
const stated = (item) => Object.assign({ state: 'open' }, item);
const two = [q('2026-Q0', '2026-04-01', '2026-06-30'), q('2026-Q1', '2026-07-01', '2026-09-30'), q('2026-Q2', '2026-10-01', '2026-12-31')];
assert.strictEqual(pick(two.map(stated), {}, null), '2026-Q0', 'earliest ended and unclosed first');
assert.strictEqual(pick(two.map((p, i) => (i ? stated(p) : p)), {}, null), '2026-Q1', 'a period the books carry no state for (before they began) is not the one that needs action');
assert.strictEqual(pick(two.map((p, i) => stated(i ? p : Object.assign({}, p, { closed: true }))), {}, null), '2026-Q1', 'first closed: the next one that needs action');
/* the page's quarter: Apr-Jun ended with nothing, Jul-Sep ended with entries, Oct-Dec running. It opens on Jul-Sep and names Apr-Jun; both empty: the running one, both named */
const { openedPeriod } = require('../lib/books-period');
const open = two.map((item, i) => Object.assign(stated(item), { label: ['Apr-Jun', 'Jul-Sep', 'Oct-Dec'][i] }));
(async () => {
  const mixed = await openedPeriod(open, {}, null, TODAY, async (item) => item.period === '2026-Q1');
  assert.strictEqual(mixed.period.period, '2026-Q1');
  assert.deepStrictEqual(mixed.lateEmpty, { period: '2026-Q0', label: 'Apr-Jun', count: 1 });
  const none = await openedPeriod(open, {}, null, TODAY, async () => false);
  assert.strictEqual(none.period.period, '2026-Q2');
  assert.deepStrictEqual(none.lateEmpty, { period: '2026-Q0', label: 'Apr-Jun, Jul-Sep', count: 2 });
  console.log('at0204-default-period: 15 passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
