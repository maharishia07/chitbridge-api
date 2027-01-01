'use strict';
/**
 * tests/lib/shop-day.cjs — THE ONE "today" a realstack / walk test uses as a shop's business day (tzsweep, 18 Nov 2026).
 *
 * A shop posts under ITS OWN calendar day (books-hooks.dayOf, the product's one rule for the zone). A test that reads the books "as at"
 * `new Date().toISOString().slice(0, 10)` (the UTC day) reads an empty day from 18:30 to 24:00 UTC when the shop is Asia/Kolkata (its day is already
 * tomorrow's): R1-03 went red that way on 17 Nov. So a test asks THIS file; it never slices a UTC ISO string.
 *
 * owns: shopToday · shopDayAt · beganLongAgo. Widen, never copy: the zone rule itself stays books-hooks.dayOf; this file only supplies the moment (+ N days).
 * called by: tests/lib/truth-harness.cjs (re-exports both) and every realstack that needs a day. Guard: tests/realstack-shop-day.test.cjs.
 * CARD 29-qa-test-tooling-ux-locale-and-design-system
 */
const DEFAULT_ZONE = 'Asia/Kolkata'; /* the test shops are IN (freshShop); pass 'Australia/Sydney' etc. for another */
/** the shop's calendar day (YYYY-MM-DD) now, in the shop's zone */
const shopToday = (zone) => shopDayAt(0, zone);
/** the shop's calendar day `days` from now (negative = past); whole days of 24 h, read in the shop's zone */
const shopDayAt = (days, zone) => require('../../lib/books-hooks').dayOf(Date.now() + (Number(days) || 0) * 86400000, zone || DEFAULT_ZONE);
/**
 * 2 Dec 2026 (realstack circle reds R2/R4): two more date-dependent fixtures, now one place each.
 *  asOfAll      "every posting so far": the day after tomorrow in the shop's zone. A hard-coded asOf (acc-265 read 2026-11-30) goes empty the day the shop's today moves past it ({} books on 2 Dec).
 *  endedMonthDay  a day INSIDE the last fully ended calendar month (its 15th). A month lock needs an ENDED month (books-period.refuseUnfinished: the running month answers 422 PERIOD_NOT_ENDED, WALK K K-F-01),
 *                 so a lock test dates its entries here, then locks the month that holds it. January reads December of last year: its period row is in last year's FY (the /periods list of a new shop may not carry it).
 *  periodRowOf  the /periods row that holds `day` → { fy, pno, row } (the lock and unlock URLs), else null; one reader for the three copies that were in adviser-bank, biz-firm and biz-rep.
 */
const asOfAll = (zone) => shopDayAt(2, zone);
const endedMonthDay = (zone) => {
  const t = shopToday(zone); let y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7)) - 1;
  if (m === 0) { y -= 1; m = 12; }
  return y + '-' + String(m).padStart(2, '0') + '-15';
};
const periodRowOf = (periods, day) => {
  const rows = Array.isArray(periods && (periods.periods || periods.rows || periods)) ? (periods.periods || periods.rows || periods) : [];
  const row = rows.find((r) => String(r.start_date).slice(0, 10) <= day && String(r.end_date).slice(0, 10) >= day && Number(r.period) > 0);
  return row ? { fy: row.fiscal_year || periods.fiscal_year, pno: Number(row.period), row } : null;
};
/**
 * beganLongAgo(shop, { at, db }) — a shop whose books began long enough ago (1 Jan 2027, the calendar test). A shop made "today" has books that begin at its
 * financial year's start, so on 1 Apr (India) or 1 Jul (Australia) an entry a few days back is refused "before this ledger began". Call it after the books are
 * switched on. `shop` is the harness shop (.entity), { id } or the entity id. `at` = the switch-on moment (default 90 days back: the same financial year, so no
 * change, except near a year's start). `db` = the test's own client; without it the run's TRUTH_DB, else the api's own door (db.withEntity).
 */
const beganLongAgo = async (shop, opts) => {
  const o = opts || {}, id = (shop && (shop.entity || shop.id)) || shop;
  const args = [id, o.at || shopDayAt(-90) + 'T02:00:00Z'], sql = 'UPDATE books_setting SET enabled_at = $2 WHERE entity_id = $1';
  let done;
  if (o.db) done = await o.db.query(sql, args);
  else if (process.env.TRUTH_DB || !process.env.DATABASE_URL) {
    const client = new (require('pg').Client)({ connectionString: process.env.TRUTH_DB || 'postgres://postgres:cblocal@127.0.0.1:55432/cb_local' });
    await client.connect();
    try { done = await client.query(sql, args); } finally { await client.end(); }
  } else done = await require('../../db').withEntity(id, (handle) => handle.query(sql, args));
  if (done.rowCount !== 1) throw new Error('beganLongAgo: no books_setting row for ' + id + ' (switch the books on first)');
  require('../../lib/books-hooks').forget(id); /* a test that runs the app in its own process must not read the switch it cached before */
};
module.exports = { shopToday, shopDayAt, asOfAll, endedMonthDay, periodRowOf, beganLongAgo, DEFAULT_ZONE };
