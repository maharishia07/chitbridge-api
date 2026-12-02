/**
 * tests/crm-followups-shop-day.test.cjs — AS-AT G1 (TASK-17): crm-followups.todayOf with no pinned moment reads the ONE shop clock in the shop's zone, never a raw new Date().
 * HAND FIGURES: clock frozen at 2099-01-01T20:00:00Z; the shop's country is AU (UTC+10/+11) so its day is 2099-01-02. A pinned moment (now) still decides its own day:
 * 2099-01-01T10:00:00Z in AU is 2099-01-01 20:00 or 21:00, day 2099-01-01. Fails if todayOf goes back to the real clock (real today is before 2099).
 */
// @guard
'use strict';
process.env.SHOP_CLOCK_ALLOW = '1';
const assert = require('assert');
const clock = require('../lib/shop-clock'), F = require('../lib/crm-followups');
const handle = { query: async () => ({ rows: [{ zone: 'AU' }] }) };
(async () => {
  clock.set('2099-01-01T20:00:00Z');
  try {
    const unpinned = await F.todayOf(handle, 'shop-1');
    assert.strictEqual(unpinned.country, 'AU', 'the stub shop zone is AU');
    assert.strictEqual(unpinned.today, '2099-01-02', 'the shop clock in AU is 02 Jan');
    const pinned = await F.todayOf(handle, 'shop-1', '2099-01-01T10:00:00Z');
    assert.strictEqual(pinned.today, '2099-01-01', 'a pinned moment keeps its own shop day');
  } finally { clock.reset(); }
  console.log('crm-followups-shop-day: ok · 3 checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
