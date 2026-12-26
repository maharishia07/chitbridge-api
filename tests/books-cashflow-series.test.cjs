// @guard
/**
 * books-cashflow-series.test.cjs — lib/books-cashflow-series.js, the series steps split out of books-cashflow.project (no behaviour change): the day items of each side, the running balance with its first short day, the uncounted block.
 * Hand-computed on a 3-day window from 2026-12-04 (INR minor units): opening 100000; in: a dated due 30000 (4 Dec) · out: a dated due 150000 (5 Dec) and a cheque out 20000 (6 Dec).
 *   4 Dec 100000 + 30000 = 130000 · 5 Dec 130000 - 150000 = -20000 (the FIRST short day; driver = the 150000 bill) · 6 Dec -20000 - 20000 = -40000. lowest = 6 Dec -40000. in 30000 · out 170000.
 * MIN unit-per-rule · MIN refusal-path · MIN fail-closed (a window day with no row throws, never a partial series)
 * Offline, no engines. Run: node tests/books-cashflow-series.test.cjs
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const Series = require(path.join(__dirname, '..', 'lib', 'books-cashflow-series'));
const TODAY = Date.parse('2026-12-04T00:00:00Z') / 86400000, END = TODAY + 2;
const name = (pid) => 'N-' + pid;

const inSide = { dated: [{ ref: 'R1', party_id: 'c1', amount_minor: 30000, date: '2026-12-04', due_date: '2026-12-04', promised: true, overdue: true }], cheques: [] };
const outSide = { dated: [{ ref: 'P1', party_id: 's1', amount_minor: 150000, date: '2026-12-05', due_date: '2026-12-05', overdue: false }], cheques: [{ payment_id: 'q1', party_id: 's1', amount_minor: 20000, date: '2026-12-06', cheque_no: '77', cheque_date: '2026-12-06' }] };

const items = Series.dueItems(name, inSide, outSide);
ok('dueItems: dated in, dated out, cheque out - in that order, four keys named by kind', items.map((i) => i.kind).join() === 'due_in,due_out,cheque_out', items.map((i) => i.kind).join());
ok('dueItems: a promised overdue in-bill keeps both flags; an out-bill is never promised; the name reader is used', items[0].promised === true && items[0].overdue === true && items[1].promised === false && items[0].name === 'N-c1');
ok('dueItems: a cheque is ref pay:<id>, due on its cheque date, never overdue, carries its number', items[2].ref === 'pay:q1' && items[2].due_date === '2026-12-06' && items[2].overdue === false && items[2].cheque_no === '77');

const { byDay, record } = Series.dayRows(TODAY, END, 'INR');
ok('dayRows: one empty row per day, today first', Object.keys(byDay).join() === '2026-12-04,2026-12-05,2026-12-06');
items.forEach(record);
ok('record: *_in counts on the in side, the rest on the out side; a day outside the window is dropped', byDay['2026-12-04'].in_minor === 30000 && byDay['2026-12-05'].out_minor === 150000 && byDay['2026-12-06'].out_minor === 20000);
record({ kind: 'due_in', date: '2027-01-01', amount_minor: 999 });
ok('record: an item outside the window is dropped (no row grows)', Object.values(byDay).every((row) => row.items.length <= 1));

const run = Series.runBalance(byDay, { today: TODAY, tEnd: END, asOf: '2026-12-04', currency: 'INR' }, 100000, (short) => 'short ' + short.short_minor);
ok('runBalance: closing -40000, in 30000, out 170000', run.balance === -40000 && run.in_minor === 30000 && run.out_minor === 170000, JSON.stringify([run.balance, run.in_minor, run.out_minor]));
ok('runBalance: the FIRST short day is 5 Dec, short 20000, driven by the 150000 bill, words from the caller', run.shortfall.date === '2026-12-05' && run.shortfall.short_minor === 20000 && run.shortfall.driver.ref === 'P1' && run.shortfall.words === 'short 20000', JSON.stringify(run.shortfall));
ok('runBalance: lowest is a day\'s closing figure (6 Dec -40000) and equals one series row', run.lowest.date === '2026-12-06' && run.lowest.balance_minor === -40000 && run.series.some((row) => row.date === run.lowest.date && row.balance_minor === run.lowest.balance_minor));
const calm = Series.dayRows(TODAY, END, 'INR');
const stay = Series.runBalance(calm.byDay, { today: TODAY, tEnd: END, asOf: '2026-12-04', currency: 'INR' }, 500, () => 'never');
ok('runBalance: nothing below zero -> no shortfall, lowest = the opening figure on today', stay.shortfall === null && stay.lowest.balance_minor === 500 && stay.lowest.date === '2026-12-04');

const money = (minor, currency) => currency + ' ' + minor;
const left = Series.uncountedOf({ uncounted: { overdue_minor: 70000, overdue_parties: new Set(['a', 'b']), disputed_minor: 5 } }, { uncounted: { disputed_minor: 7 } }, 'INR', money);
ok('uncountedOf: figures from both sides and the words name the money and the parties', left.overdue_in_minor === 70000 && left.overdue_parties === 2 && left.disputed_in_minor === 5 && left.disputed_out_minor === 7 && left.words === 'INR 70000 late from 2 customers is not counted until it is promised or paid.', JSON.stringify(left));
const one = Series.uncountedOf({ uncounted: { overdue_minor: 100, overdue_parties: new Set(['a']), disputed_minor: 0 } }, { uncounted: { disputed_minor: 0 } }, 'INR', money);
const none = Series.uncountedOf({ uncounted: { overdue_minor: 0, overdue_parties: new Set(), disputed_minor: 0 } }, { uncounted: { disputed_minor: 0 } }, 'INR', money);
ok('uncountedOf: one late customer is "customer"; nothing overdue says nothing', /from 1 customer is/.test(one.words) && none.words === '');

let refused = false;
try { Series.runBalance({}, { today: TODAY, tEnd: END, asOf: '2026-12-04', currency: 'INR' }, 0, () => ''); } catch (err) { refused = true; }
ok('REFUSED / fail-closed: a window day with no row throws, never a partial series', refused);

console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
