/**
 * nw17-year-close-bank-words.test.cjs — NW-17 (night walk 3 Dec 2026, AU walk5, Year close): the checklist said "Bank not reconciled to 2027-06-30", a day still seven months away.
 * ONE PLACE: books-year-reopen.bankWarningWords, read against the shop's own day (shop-clock.today, the clock every posting reads).
 * HAND: shop day 2026-12-04, year end 2027-06-30 → "Bank not reconciled yet: Business account. The year runs to 2027-06-30, so reconcile up to that day once it has passed."
 *       shop day 2027-07-10 (the year is over) → "Bank not reconciled to 2027-06-30: Business account." (unchanged).
 * GUARD: drop the today check and the running year names a future day again: red.
 */
'use strict';
const assert = require('assert'), path = require('path');
const clock = require(path.join(__dirname, '..', 'lib', 'shop-clock.js'));
const Y = require(path.join(__dirname, '..', 'lib', 'books-year-reopen.js'));
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const SHOP = { country: 'AU', timezone: 'Australia/Sydney' };
const lines = [{ name: 'Business account', state: 'unsigned' }];
const realToday = clock.today;
ok('a year still running: "not reconciled yet", the year end said as the day it runs to, never as a day already due', () => {
  clock.today = () => '2026-12-04';
  const words = Y.bankWarningWords('2027-06-30', SHOP, lines);
  assert.strictEqual(words, 'Bank not reconciled yet: Business account. The year runs to 2027-06-30, so reconcile up to that day once it has passed.');
});
ok('the other direction: the year is over, the warning names its last day as before', () => {
  clock.today = () => '2027-07-10';
  assert.strictEqual(Y.bankWarningWords('2027-06-30', SHOP, lines), 'Bank not reconciled to 2027-06-30: Business account.');
});
ok('no shop known: the year end is said as before (no day is guessed)', () => {
  assert.strictEqual(Y.bankWarningWords('2027-06-30', null, lines), 'Bank not reconciled to 2027-06-30: Business account.');
});
clock.today = realToday;
console.log(n + ' passed');
