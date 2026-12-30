'use strict';
/**
 * tests/books-daybook-entries-day.realstack.cjs - DRIFT entries per day (api #1469) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is the entries map of lib/books-day-sales.RANGE_SQL: a json_object_agg over the entries of each posting day (one each for an entry that has a line), in the SAME statement as the
 * range totals (books-store.pageSums), answered as `entries_by_day` by GET /api/books/daybook. The in-memory store never runs that text; this does.
 *
 * Fixture: the CI seed (scripts/seed-local.cjs --demo-month, the Mayur shop = shop A), one shop H made here (the hand case), one shop B made here (isolation).
 *   ED-1 hand case: H posts 3 cash sales (each ONE entry of several lines): two on 2026-11-10, one on 2026-11-11 -> entries_by_day { 2026-11-10: 2, 2026-11-11: 1 } over the whole range;
 *        a page of ONE entry (limit=1) answers the same; the days add up to `total`; a one-day range holds that day only (an entry is counted once however many lines it has)
 *   ED-2 shop A (seeded month): entries_by_day equals an independent owner-role statement (count of distinct entries per day) over the same range, is not empty, and adds up to `total`
 *   ED-3 isolation: shop B (no trade) over A's and H's ranges gets {} ; then B posts one sale and gets only that; A and H do not move
 *   ED-4 the day book of shop A over its whole range answers inside the time budget (printed)
 * Time budget: BUDGET_MS below (measured on the throwaway Postgres 16, 28 Nov 2026; the run prints median and max of 7 reads and fails above it).
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-daybook-entries-day.realstack.cjs
 * CARD 09-counter/README
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, shopA, sale, daybook, timed, same } = require('./lib/books-realdb.cjs');
const BUDGET_MS = Number(process.env.ENTRIES_DAY_BUDGET_MS || 400);

(async () => {
  console.log('\n-- DRIFT entries per day (api #1469) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const A = await shopA(), Hh = await newShop('h'), B = await newShop('b');
  const FROM = '2026-11-01', TO = '2026-11-30', HAND = { '2026-11-10': 2, '2026-11-11': 1 };
  const sum = (by) => Object.values(by).reduce((t, n) => t + n, 0);
  let aRange = null, aWant = null;
  try {
    await kase('ED-1', 'hand case: 10 Nov 2 entries, 11 Nov 1; a page of one entry answers the same; the days add up to total; a one-day range holds that day only', async () => {
      for (const [day, amount] of [['2026-11-10', 1000], ['2026-11-10', 2000], ['2026-11-11', 500]]) await sale(Hh, day, amount);
      const page = (await daybook(Hh, FROM, TO, '&limit=1&order=asc')).b, whole = (await daybook(Hh, FROM, TO, '&limit=500')).b;
      expect(page.entries && page.entries.length === 1 && same(page.entries_by_day, HAND), 'page of one: ' + JSON.stringify([page.entries && page.entries.length, page.entries_by_day]));
      expect(same(whole.entries_by_day, HAND), 'whole: ' + JSON.stringify(whole.entries_by_day));
      expect(sum(page.entries_by_day) === page.total && page.total === 3, 'days vs total: ' + JSON.stringify([page.total, page.entries_by_day]));
      const narrow = (await daybook(Hh, '2026-11-11', '2026-11-11')).b;
      expect(same(narrow.entries_by_day, { '2026-11-11': 1 }), 'a one-day range: ' + JSON.stringify(narrow.entries_by_day));
    });
    await kase('ED-2', 'shop A (seeded month): entries_by_day equals an independent owner-role statement over the same range, is not empty, and adds up to total', async () => {
      const r = (await pg.query('SELECT min(posting_date)::text AS a, max(posting_date)::text AS b FROM journal_entry WHERE entity_id = $1', [A.entity])).rows[0];
      aRange = [r.a, r.b]; expect(aRange[0] && aRange[1], 'shop A has no journal entries - was the demo month seeded?');
      const want = {};
      /* an entry with no line would not count in the api (it joins lines); the statement joins them too, so the two read the same rows */
      (await pg.query(`SELECT h.posting_date::text AS day, count(DISTINCT h.entry_id)::int AS n FROM journal_entry h
          JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id WHERE h.entity_id = $1 AND h.posting_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, [A.entity, aRange[0], aRange[1]])).rows
        .forEach((x) => { want[x.day] = x.n; });
      aWant = want;
      const body = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b;
      expect(Object.keys(want).length > 0, 'the seeded shop has no entries');
      expect(same(body.entries_by_day, want), 'api ' + JSON.stringify(body.entries_by_day) + ' vs owner statement ' + JSON.stringify(want));
      expect(sum(body.entries_by_day) === body.total, 'days ' + sum(body.entries_by_day) + ' vs total ' + body.total);
      return Object.keys(want).length + ' days, ' + body.total + ' entries';
    });
    await kase('ED-3', 'isolation: shop B gets nothing of A or H, then only its own sale; A and H do not move', async () => {
      const a0 = (await daybook(B, aRange[0], aRange[1], '&limit=1')).b.entries_by_day, h0 = (await daybook(B, FROM, TO, '&limit=1')).b.entries_by_day;
      expect(same(a0, {}) && same(h0, {}), 'B before it trades: ' + JSON.stringify([a0, h0]));
      const day = Object.keys(aWant)[0];
      await sale(B, day, 777);
      const lo = day < '2026-11-10' ? day : '2026-11-10', hi = day > '2026-11-11' ? day : '2026-11-11';
      const mine = (await daybook(B, lo, hi)).b.entries_by_day;
      expect(same(mine, { [day]: 1 }), 'B sees ' + JSON.stringify(mine));
      const a2 = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b.entries_by_day, h2 = (await daybook(Hh, FROM, TO, '&limit=1')).b.entries_by_day;
      expect(same(a2, aWant) && same(h2, HAND), 'B\'s sale moved A or H: ' + JSON.stringify([a2, h2]));
    });
    await kase('ED-4', 'the day book of shop A over its whole range answers inside the budget of ' + BUDGET_MS + ' ms', () =>
      timed(A, '/api/books/daybook?from=' + aRange[0] + '&to=' + aRange[1], BUDGET_MS, 'GET /api/books/daybook (shop A, ' + aRange.join('..') + ', ' + Object.keys(aWant).length + ' days)'));
  } finally { await pg.end(); }
  finish('books-daybook-entries-day', process.env.ED_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
