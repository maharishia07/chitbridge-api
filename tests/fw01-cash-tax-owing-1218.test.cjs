#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/fw01-cash-tax-owing-1218.test.cjs — FW-01 (Fable walk 18 Dec 2026): Finance › Cash said "Tax owing from before 1 Oct 2026 · A$100.00" on a shop whose books begin 1 Oct.
 * Contract: holdBackAt(position, end) holds back what still waits for its tax invoice and what is claimed in a LATER period; a credit claimed in the period that already HOLDS `end` is not later, so a read mid-period
 * (the Cash view, asOf 18 Dec inside Q2) owes what the period's own BAS owes. A period close (end = the period's last day) reads as before.
 * Hand figures (AUD, the walk's shop fw1218a-shop, AU cash basis, Q2 = 1 Oct-31 Dec 2026, today 18 Dec): GST collected on cash received 240.00, input credit 130.00 (P1 30 + rent 80 + electricity 20) -> BAS 110.00.
 *   Rent (80.00) and electricity (20.00) had their tax invoice recorded as held on 18 Dec, so the pack claims both in Q2 (starts 1 Oct, ends 31 Dec).
 *   Develop: asOf 18 Dec, Q2 ends 31 Dec > 18 Dec, so the 100.00 is held back: owed 210.00 = BAS 110.00 + "earlier" 100.00 (the finding). Fixed: nothing held back: owed 110.00, no "earlier".
 *   Control (must not move): an entry claimed in Q3 (starts 1 Jan 2027) and one still waiting are held back at 18 Dec; the Q2 close (end 31 Dec) holds back exactly what it did.
 * OWNS      the offline guard of lib/books-credit-waits.js holdBackAt (mid-period) and lib/books-cashflow.js gstLine's "earlier".   OWNER cb-accounting, cb-finance   CALLED BY scripts/guards.cjs (discovered)   CARD 16-finance/cash-position
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Waits = require('../lib/books-credit-waits');
const { gstLine } = require('../lib/books-cashflow');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };
const Q2 = { claimed_in: 'BAS:2026-Q2', claimed_start: '2026-10-01', claimed_end: '2026-12-31', state: 'claimed', as_booked: false };
const Q3 = { claimed_in: 'BAS:2027-Q3', claimed_start: '2027-01-01', claimed_end: '2027-03-31', state: 'claimed', as_booked: false };
const entry = (id, posting, tax, over) => Object.assign({ id, posting, own: 'BAS:2026-Q2', tax_minor: tax, net_minor: null, lines: [] }, over);
const position = () => ({ currency: 'AUD', entries: [
  entry('rent', '2026-10-28', 8000, Q2),
  entry('energy', '2026-11-18', 2000, Q2),
  entry('later', '2026-12-10', 700, Q3),
  entry('waiting', '2026-12-12', 400, { state: 'waiting', as_booked: false, claimed_in: null, claimed_start: null, claimed_end: null })
] });

ok('mid-period (18 Dec): rent 80.00 and electricity 20.00 are claimed in Q2, the period that holds the day: not held back', () => {
  const only = { currency: 'AUD', entries: position().entries.slice(0, 2) };
  assert.strictEqual(Waits.holdBackAt(only, '2026-12-18'), 0);
});
ok('control: what is claimed in Q3 (700) and what still waits (400) are still held back at 18 Dec', () => {
  assert.strictEqual(Waits.holdBackAt(position(), '2026-12-18'), 700 + 400);
});
ok('control: the Q2 close (end 31 Dec) holds back exactly what it did before: the Q3 claim and the waiting one', () => {
  assert.strictEqual(Waits.holdBackAt(position(), '2026-12-31'), 700 + 400);
});
ok('control: the Q1 close (30 Sep) holds back a credit claimed in Q2 (a later period that has not begun)', () => {
  const posted = { currency: 'AUD', entries: [entry('aug', '2026-08-10', 1500, Object.assign({ own: 'BAS:2026-Q1' }, Q2))] };
  assert.strictEqual(Waits.holdBackAt(posted, '2026-09-30'), 1500);
});
ok('an entry without claimed_start (older fixtures) reads as before: claimed_end after the day holds it back', () => {
  const old = { currency: 'AUD', entries: [entry('old', '2026-08-10', 900, { state: 'claimed', as_booked: false, claimed_in: 'BAS:2026-Q2', claimed_end: '2026-12-31' })] };
  assert.strictEqual(Waits.holdBackAt(old, '2026-12-18'), 900);
});
ok('the Cash line: owed 110.00 = the BAS 110.00 gives no "earlier"; the develop figure 210.00 gave earlier 100.00 (the finding)', () => {
  const row = (owed) => ({ payable_minor: owed, period_minor: 11000, period_start: '2026-10-01', form: 'BAS', short: 'BAS', due_date: '2027-02-28' });
  assert.strictEqual(gstLine(row(11000), '2026-12-18', '2026-12-24', 'AUD').line.earlier, undefined);
  const before = gstLine(row(21000), '2026-12-18', '2026-12-24', 'AUD').line.earlier;
  assert.strictEqual(before.payable_minor, 10000);
});
ok('month-end still-owed control: a pack without creditWaits has no position, so nothing is held back whatever the day', () => {
  assert.strictEqual(Waits.holdBackAt(null, '2026-10-31'), 0);
});
const owed = require('../lib/books-todo-return-owed');
require('../lib/books-still-owed').closedUnpaidToday = async () => []; /* basowed-1224: a BAS shop asks the ONE list of periods closed and not paid (tests/basowed-1224-closed-unpaid); none here */
owed.returnOwedLine(null, 'e', { country: 'AU' }, { returns: { id: 'BAS' } }, { fy: 'FY27', period: 4, end: '2026-10-31' }, '2026-12-18').then((line) => {
  assert.strictEqual(line, null, 'AU (BAS): no still-owed row, so gstStillToPay is not read');
  console.log('  ok   a BAS shop gets no month-end still-owed row (gstStillToPay is unreachable for AU)');
  console.log(pass + ' passed');
});
