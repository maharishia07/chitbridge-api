/**
 * tests/crm-marklate-shop-day.test.cjs — AS-AT G1 (TASK-17): crm.markLate with no books day reads the ONE shop clock cut in the SHOP's zone, never a raw new Date().
 * HAND FIGURES: the clock is frozen at 2099-01-01T20:00:00Z. In Australia (UTC+10/+11) that moment is 2099-01-02 (06:00 or 07:00), so a party whose oldest customer due day is 2099-01-01 is LATE
 * (due 01 Jan < shop day 02 Jan). In UTC the day is still 01 Jan, and due-today is NOT late. The same party read in 'UTC' must stay not-late, so the zone is what decides.
 * It fails if markLate goes back to the real clock (real today is years before 2099: nothing is late) or drops the zone.
 */
// @guard
'use strict';
process.env.SHOP_CLOCK_ALLOW = '1';
const assert = require('assert');
const clock = require('../lib/shop-clock'), crm = require('../lib/crm');
const party = () => ({ dues: { owes_us_minor: 48165, customer_oldest_due: '2099-01-01' } });
clock.set('2099-01-01T20:00:00Z');
try {
  const au = [party()], utc = [party()], given = [party()];
  const alertsAu = crm.markLate(au, 'AU'), alertsUtc = crm.markLate(utc, 'UTC');
  crm.markLate(given, 'AU', '2099-01-01'); /* a books day handed in wins over the clock */
  assert.strictEqual(au[0].dues.overdue, true, 'AU shop day is 02 Jan: due 01 Jan is late');
  assert.strictEqual(alertsAu.dues_overdue, 1, 'the banner counts the one late party');
  assert.strictEqual(utc[0].dues.overdue, false, 'UTC day is 01 Jan: due today is not late');
  assert.strictEqual(alertsUtc.dues_overdue, 0);
  assert.strictEqual(given[0].dues.overdue, false, 'the books day (01 Jan) given by the reader is used as is');
} finally { clock.reset(); }
console.log('crm-marklate-shop-day: ok · 5 checks');
