// @guard
/**
 * dues-list-read.test.cjs — the customers-who-owe page: late amount and band per customer, the four tiles, the next step. Pure; hand figures.
 * Run: node tests/dues-list-read.test.cjs
 * CARD      16-finance/collections
 */
'use strict';
const path = require('path');
const R = require(path.join(__dirname, '..', 'lib', 'dues-list-read'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const bands = (not_due, a, b, c, d, worst) => ({ not_due, d0_30: a, d31_60: b, d61_90: c, d90_plus: d, worst });
/* needs.overdue_minor is the ONE overdue figure (strictly past due), as the dues read puts it on the row */
const cust = (id, balance, oldest_due, follow_up, overdue) => ({ party_id: id, side: 'customer', balance_minor: balance, oldest_due, follow_up, needs: { overdue_minor: overdue } });
const ASOF = '2026-12-26';
/* A: 100 not due, 200 late 20 days · B: 300 at 40 days and 400 at 100 days (one customer, once, over 60) · C: 500 due today · D: also a supplier, customer half 50 late 10 days */
const rows = R.withLate([
  cust('a', 30000, '2026-12-06', bands(10000, 20000, 0, 0, 0, 'd0_30'), 20000),
  cust('b', 70000, '2026-09-17', bands(0, 0, 30000, 0, 40000, 'd90_plus'), 70000),
  cust('c', 50000, '2026-12-26', bands(0, 50000, 0, 0, 0, 'd0_30'), 0),
  { party_id: 'd', side: 'both', balance_minor: -100000, sides: { customer: cust('d', 5000, '2026-12-16', bands(0, 5000, 0, 0, 0, 'd0_30'), 5000) } },
  { party_id: 's', side: 'supplier', balance_minor: -900000 }
], ASOF, 'INR');
const by = Object.fromEntries(rows.map((row) => [row.party_id, row]));
ok('A is 20 days late by 200.00, in up to 30', by.a.days_late === 20 && by.a.late_minor === 20000 && by.a.late_band === 'd0_30', JSON.stringify(by.a));
ok('B counts once: 700.00 late, over 60, by the oldest bill (100 days)', by.b.days_late === 100 && by.b.late_minor === 70000 && by.b.late_band === 'over60', JSON.stringify(by.b));
ok('due today is not late', by.c.days_late === null && by.c.late_minor === 0 && by.c.late_band === 'not_due');
/* 26 Dec: 200.00 due 6 Dec and 300.00 due today: 200.00 late, 300.00 not due */
const e = R.lateOf(cust('e', 50000, '2026-12-06', bands(0, 50000, 0, 0, 0, 'd0_30'), 20000), ASOF, 'INR');
ok('a bill due today is not in the late figure', e.late_minor === 20000 && e.not_due_minor === 30000 && e.days_late === 20, JSON.stringify(e));
ok('a party that is also a supplier shows its customer half', by.d.days_late === 10 && by.d.late_minor === 5000);
ok('a supplier alone has no late figures', by.s.late_band === undefined);
const tiles = R.tilesOf(rows, 'INR');
/* a box goes by each bill's own age, money and count: B stands in 31 to 60 (300.00) and over 60 (400.00). C's bill due today is filed under 0 to 30 days (FIN-72, Athi); these two figures change if that rule changes */
ok('tiles: not due 100.00 (A) · 0 to 30 three customers 750.00 · 31 to 60 one, 300.00 · over 60 one, 400.00',
  tiles.not_due.minor === 10000 && tiles.not_due.count === 1 && tiles.d0_30.count === 3 && tiles.d0_30.minor === 75000 && tiles.d31_60.count === 1 && tiles.d31_60.minor === 30000 && tiles.over60.count === 1 && tiles.over60.minor === 40000, JSON.stringify(tiles));
ok('late in all: three customers once each, 950.00; one of them has bills in more than one age', tiles.late.count === 3 && tiles.late.minor === 95000 && tiles.late.several_ages === 1, JSON.stringify(tiles.late));
ok('a pressed tile shows its own customers only', R.ofBand(rows, 'over60').map((row) => row.party_id).join() === 'b' && R.ofBand(rows, undefined).length === 5);

const step = (days_late, promise, last_day) => R.nextStep({ days_late, promise, last_day }, ASOF);
ok('promise ahead: wait until that day', JSON.stringify(step(20, { day: '2027-01-05' }, null)) === '{"step":"wait","day":"2027-01-05"}');
ok('promise passed and still late: call', step(20, { day: '2026-12-20' }, '2026-12-19').step === 'call');
ok('late and no contact for 14 days: remind', step(20, null, '2026-12-12').step === 'remind' && step(20, null, null).step === 'remind');
ok('late but spoken to 13 days ago: nothing', step(20, null, '2026-12-13') === null);
ok('nothing late: nothing', step(null, null, null) === null);

console.log('\n  ' + (fail ? '✗ ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
process.exitCode = fail ? 1 : 0;
