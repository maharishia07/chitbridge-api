// @guard
// @type: contract
/**
 * daybook-day-close-missed.test.cjs - DAYBOOK ONE READER (10 Dec 2026): "counter day not closed" is a MISSED close, never a counter still trading today (the leaders' POS day-close reminder).
 *  - golden: yesterday (9 Dec) unclosed with 2 cash bills -> Needs.withDayClose adds ONE item: needs +1, needs_by_day { 2026-12-09: +1 }, day_close [{ counter, day, bills }]
 *  - golden: today trading -> the reader answers nothing (it is never asked about today) -> needs unchanged, day_close []
 *  - a missed day outside the range asked is left out
 *  - unclosedDaysBefore asks waitingWalkIns for the days BEFORE today only (source check) and answers [] at once on grain "bill" (no DB)
 *  - nothingWaiting: To do's cash_bills_waiting (a counter trading today) does not break "nothing waiting"; any other to-do row or a need does
 * Offline: the one reader (books-missed-close.unclosedDaysBefore) is stubbed, the rule that turns its answer into `needs` is the real one.
 */
'use strict';
process.env.SHOP_CLOCK_ALLOW = process.env.SHOP_CLOCK_ALLOW || '1'; /* the clock moves only in a test run or on the local stack; the offline guard runner is neither, so say so */
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
(async () => {
  const missedClose = require('../lib/books-missed-close'), Needs = require('../lib/books-needs');
  require('../lib/shop-clock').set('2026-12-10T06:00:00Z');
  const real = missedClose.unclosedDaysBefore;
  const base = { needs: 3, needs_by_day: { '2026-12-08': 3 }, quiet: 0, quiet_by_day: {} };
  try {
    missedClose.unclosedDaysBefore = async () => [{ counter: 'c1', day: '2026-12-09', bills: 2 }];
    const missed = await Needs.withDayClose('e', {}, base, '2026-12-01', '2026-12-10');
    ok('yesterday unclosed -> 1 item: needs 3 -> 4, by day { 12-08: 3, 12-09: 1 }, day_close lists it', missed.needs === 4 && missed.needs_by_day['2026-12-09'] === 1 && missed.needs_by_day['2026-12-08'] === 3 && missed.day_close.length === 1 && missed.day_close[0].bills === 2, JSON.stringify(missed));
    ok('the days still add up to needs', Object.values(missed.needs_by_day).reduce((t, n) => t + n, 0) === missed.needs);
    ok('the base answer is not changed in place', base.needs === 3 && !('day_close' in base));
    const narrow = await Needs.withDayClose('e', {}, base, '2026-12-10', '2026-12-10');
    ok('a missed day outside the range asked is left out', narrow.needs === 3 && narrow.day_close.length === 0, JSON.stringify(narrow));
    missedClose.unclosedDaysBefore = async () => [];
    const trading = await Needs.withDayClose('e', {}, base, '2026-12-01', '2026-12-10');
    ok('today trading (the reader names no day before today) -> 0 items, needs unchanged', trading.needs === 3 && trading.day_close.length === 0, JSON.stringify(trading));
  } finally { missedClose.unclosedDaysBefore = real; }
  ok('unclosedDaysBefore on grain "bill" answers [] with no database', JSON.stringify(await real('e', { walkin_grain: 'bill' }, '2026-12-10')) === '[]');
  ok('days before the ledger was switched on are nobody\'s missed close (enabled_at in the future: no day is asked, no database)', JSON.stringify(await real('e', { walkin_grain: 'day', enabled_at: '2026-12-11T00:00:00Z' }, '2026-12-10')) === '[]');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-missed-close.js'), 'utf8');
  const body = src.slice(src.indexOf('async function unclosedDaysBefore'), src.indexOf('async function unclosedDaysBefore') + 900);
  ok('unclosedDaysBefore starts at yesterday: it never asks about today itself', /daysBack = 1/.test(body) && /addDays\(today, -daysBack\)/.test(body) && !/waitingWalkIns\(entity, setting, today\)/.test(body));
  ok('nothingWaiting: a counter trading today (cash_bills_waiting) is not a thing that needs you', Needs.nothingWaiting([{ kind: 'cash_bills_waiting' }], { needs: 0 }) === true);
  ok('nothingWaiting: another to-do row, or a need, breaks it', Needs.nothingWaiting([{ kind: 'bills_to_accept' }], { needs: 0 }) === false && Needs.nothingWaiting([], { needs: 1 }) === false);
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('ERR ' + (err && err.stack || err)); process.exitCode = 1; });
