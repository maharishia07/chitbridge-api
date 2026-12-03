/**
 * tests/mark-age-shop-day.test.cjs — FW2-15 (walk 27 Nov 2026): a query's age is CALENDAR days in the shop's day (lib/shop-clock), never elapsed 24-hour blocks.
 * The walk: a query raised 26 Nov 11:11 am (Melbourne) read "Query · today" on 27 Nov, while the bell said it was raised 26 Nov.
 * HAND FIGURES: the clock is frozen at 2099-01-02T01:00:00Z = 2 Jan 12:00 noon in Melbourne (UTC+11). A query opened 2099-01-01T03:00:00Z = 1 Jan 2:00 pm Melbourne.
 * Elapsed: 22 h (the old rule: 0 days, "today"). Shop days: 1 Jan → 2 Jan = 1 day. In UTC the same two moments are 1 Jan 03:00 and 2 Jan 01:00 = 1 day too;
 * a query opened 2099-01-01T14:00:00Z is 2 Jan 1:00 am in Melbourne (0 days, today) but still 1 Jan in UTC (1 day): the zone decides.
 * It fails if ageDaysOf goes back to elapsed hours (first case reads 0) or drops the zone (third case reads 1).
 */
// @guard
'use strict';
process.env.SHOP_CLOCK_ALLOW = '1';
const assert = require('assert');
const clock = require('../lib/shop-clock'), { ageDaysOf } = require('../lib/review-mark');
clock.set('2099-01-02T01:00:00Z');
try {
  const zone = 'Australia/Melbourne';
  assert.strictEqual(ageDaysOf('2099-01-01T03:00:00Z', zone), 1, 'raised yesterday afternoon in the shop, 22 h ago: 1 day, never today');
  assert.strictEqual(ageDaysOf('2099-01-01T03:00:00Z', null), 1, 'no zone: UTC days, 1 Jan to 2 Jan');
  assert.strictEqual(ageDaysOf('2099-01-01T14:00:00Z', zone), 0, 'raised at 1 am today in the shop: today');
  assert.strictEqual(ageDaysOf('2099-01-01T14:00:00Z', null), 1, 'the same moment in UTC is still 1 Jan: 1 day (the zone decides)');
  assert.strictEqual(ageDaysOf('2098-12-20T03:00:00Z', zone), 13, '20 Dec to 2 Jan: 13 days');
  assert.strictEqual(ageDaysOf('2099-01-03T00:00:00Z', zone), 0, 'a moment after now is never negative');
  assert.strictEqual(ageDaysOf(null, zone), null, 'not open: no age');
  console.log('  ok  FW2-15: a query is aged in calendar days of the shop, never elapsed 24 h blocks');
} finally {
  clock.reset();
}
