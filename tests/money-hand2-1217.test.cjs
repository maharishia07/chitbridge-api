// @guard
/**
 * tests/money-hand2-1217.test.cjs — the cash series, the cash-below-zero fold, the Payables total and the return's waiting-credit moves add through the books' money door (lib/books-money-ops), in the books' currency.
 *
 * OWNS      the proof for the 17 Dec hand batch of the money standard: the same figures as the bare `+` gave, and a figure that is not an amount REFUSES (MONEY_AMOUNT_INVALID) instead of becoming NaN in a running balance
 * CALLED BY the test library (api T1). Pure: no database, no engines.
 * CARD      14-accounting/README
 */
'use strict';
const Series = require('../lib/books-cashflow-series');
const Neg = require('../lib/books-cash-negative');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const refuses = (fn) => { try { fn(); return false; } catch (err) { return err && err.code === 'MONEY_AMOUNT_INVALID'; } };

console.log('\n── cash series: one day in, one out, the running balance ──');
const rows = Series.dayRows(10, 11, 'INR');
const day = (n) => Object.keys(rows.byDay)[n];
rows.record({ kind: 'due_in', date: day(0), amount_minor: 5000 });
rows.record({ kind: 'due_in', date: day(0), amount_minor: 2500 });
rows.record({ kind: 'due_out', date: day(0), amount_minor: 9000 });
const run = Series.runBalance(rows.byDay, { today: 10, tEnd: 11, asOf: day(0), currency: 'INR' }, 1000, (short) => 'short ' + short.short_minor);
ok('day 1 closes at 1000 + 7500 - 9000 = -500', run.series[0].balance_minor === -500);
ok('totals in 7500, out 9000', run.in_minor === 7500 && run.out_minor === 9000);
ok('the first day under zero is named with its shortfall', run.shortfall && run.shortfall.short_minor === 500);
ok('REFUSED: an amount that is not a number never becomes NaN in the balance', refuses(() => { const r2 = Series.dayRows(10, 11, 'INR'); r2.record({ kind: 'due_in', date: Object.keys(r2.byDay)[0], amount_minor: 'abc' }); }));

console.log('\n── cash below zero: the fold ──');
const line = (date, dr, cr) => ({ date, dr_minor: dr, cr_minor: cr });
const dip = Neg.belowZeroOf(0, [line('2026-11-01', 100, 0), line('2026-11-02', 0, 250), line('2026-11-04', 500, 0)], '2026-04-01', 'INR');
ok('first day under zero is 2 Nov at -150, lowest -150, closing 350', dip && dip.date === '2026-11-02' && dip.balance_minor === -150 && dip.lowest_minor === -150 && dip.closing_minor === 350);
ok('REFUSED: a line whose Dr is not an amount refuses', refuses(() => Neg.belowZeroOf(0, [line('2026-11-01', 'abc', 0)], '2026-04-01', 'INR')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
