'use strict';
/**
 * tests/books-daybook-drcr-day.realstack.cjs - DRIFT Dr/Cr per day (api #1467) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is the second column of lib/books-day-sales.COLUMN: a json_object_agg over json_build_array(Dr, Cr) per posting day, in the SAME statement as the
 * range totals (books-store.pageSums), answered as `drcr_by_day` by GET /api/books/daybook. The in-memory store never runs that text; this does.
 *
 * Fixture: the CI seed (scripts/seed-local.cjs --demo-month, the Mayur shop = shop A), one shop H made here (the hand case), one shop B made here (isolation).
 *   DC-1 hand case (the PR's own test, tests/one-figure-daybook-drcr-day.test.cjs): H sells 1,000.00 + 2,000.00 on 2026-11-10 and 500.00 on 2026-11-11 (cash, no tax)
 *        -> drcr_by_day { 2026-11-10: Dr 300000 / Cr 300000, 2026-11-11: Dr 50000 / Cr 50000 } over the whole range; a page of ONE entry (limit=1) answers the same;
 *        the days add up to the range totals beside them; a one-day range holds that day only
 *   DC-2 shop A (seeded month): drcr_by_day equals an independent owner-role statement (plain GROUP BY, no json) over the same range, is not empty, and adds up to the totals
 *   DC-3 isolation: shop B (no trade) over A's and H's ranges gets {} - nothing of theirs; then B sells 777.00 and gets only that; A and H do not move
 *   DC-4 the day book of shop A over its whole range answers inside the time budget (printed)
 * Time budget: BUDGET_MS below (measured on the throwaway Postgres 16, 28 Nov 2026; the run prints median and max of 7 reads and fails above it).
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-daybook-drcr-day.realstack.cjs
 * CARD 09-counter/README
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, shopA, sale, daybook, timed, same } = require('./lib/books-realdb.cjs');
const BUDGET_MS = Number(process.env.DRCR_DAY_BUDGET_MS || 400);

(async () => {
  console.log('\n-- DRIFT Dr/Cr per day (api #1467) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const A = await shopA(), Hh = await newShop('h'), B = await newShop('b');
  const FROM = '2026-11-01', TO = '2026-11-30', HAND = { '2026-11-10': { dr_minor: 300000, cr_minor: 300000 }, '2026-11-11': { dr_minor: 50000, cr_minor: 50000 } };
  const addUp = (by, k) => Object.values(by).reduce((t, d) => t + d[k], 0);
  let aRange = null, aDrcr = null;
  try {
    await kase('DC-1', 'hand case: 10 Nov Dr/Cr 300000, 11 Nov 50000; a page of one entry answers the same; the days add up to the totals; a one-day range holds that day only', async () => {
      for (const [day, amount] of [['2026-11-10', 1000], ['2026-11-10', 2000], ['2026-11-11', 500]]) await sale(Hh, day, amount);
      const page = (await daybook(Hh, FROM, TO, '&limit=1&order=asc')).b, whole = (await daybook(Hh, FROM, TO, '&limit=500')).b;
      expect(page.entries && page.entries.length === 1 && same(page.drcr_by_day, HAND), 'page of one: ' + JSON.stringify([page.entries && page.entries.length, page.drcr_by_day]));
      expect(same(whole.drcr_by_day, HAND), 'whole: ' + JSON.stringify(whole.drcr_by_day));
      expect(page.totals && addUp(page.drcr_by_day, 'dr_minor') === page.totals.dr_minor && addUp(page.drcr_by_day, 'cr_minor') === page.totals.cr_minor, 'days vs totals: ' + JSON.stringify([page.totals, page.drcr_by_day]));
      const narrow = (await daybook(Hh, '2026-11-11', '2026-11-11')).b;
      expect(same(narrow.drcr_by_day, { '2026-11-11': HAND['2026-11-11'] }), 'a one-day range: ' + JSON.stringify(narrow.drcr_by_day));
    });
    await kase('DC-2', 'shop A (seeded month): drcr_by_day equals an independent owner-role statement over the same range, is not empty, and adds up to the totals', async () => {
      const r = (await pg.query('SELECT min(posting_date)::text AS a, max(posting_date)::text AS b FROM journal_entry WHERE entity_id = $1', [A.entity])).rows[0];
      aRange = [r.a, r.b]; expect(aRange[0] && aRange[1], 'shop A has no journal entries - was the demo month seeded?');
      const want = {};
      (await pg.query(`SELECT h.posting_date::text AS day, sum(l.dr_minor)::bigint AS dr, sum(l.cr_minor)::bigint AS cr FROM journal_line l
          JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id WHERE l.entity_id = $1 AND h.posting_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, [A.entity, aRange[0], aRange[1]])).rows
        .forEach((x) => { want[x.day] = { dr_minor: Number(x.dr), cr_minor: Number(x.cr) }; });
      aDrcr = want;
      const body = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b;
      expect(Object.keys(want).length > 0, 'the seeded shop has no lines');
      expect(same(body.drcr_by_day, want), 'api ' + JSON.stringify(body.drcr_by_day) + ' vs owner statement ' + JSON.stringify(want));
      expect(addUp(body.drcr_by_day, 'dr_minor') === body.totals.dr_minor && addUp(body.drcr_by_day, 'cr_minor') === body.totals.cr_minor, 'days vs totals: ' + JSON.stringify(body.totals));
      return Object.keys(want).length + ' days';
    });
    await kase('DC-3', 'isolation: shop B gets nothing of A or H, then only its own sale; A and H do not move', async () => {
      const a0 = (await daybook(B, aRange[0], aRange[1], '&limit=1')).b.drcr_by_day, h0 = (await daybook(B, FROM, TO, '&limit=1')).b.drcr_by_day;
      expect(same(a0, {}) && same(h0, {}), 'B before it trades: ' + JSON.stringify([a0, h0]));
      const day = Object.keys(aDrcr)[0];
      await sale(B, day, 777);
      const lo = day < '2026-11-10' ? day : '2026-11-10', hi = day > '2026-11-11' ? day : '2026-11-11';
      const mine = (await daybook(B, lo, hi)).b.drcr_by_day;
      expect(same(mine, { [day]: { dr_minor: 77700, cr_minor: 77700 } }), 'B sees ' + JSON.stringify(mine));
      const a2 = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b.drcr_by_day, h2 = (await daybook(Hh, FROM, TO, '&limit=1')).b.drcr_by_day;
      expect(same(a2, aDrcr) && same(h2, HAND), 'B\'s sale moved A or H: ' + JSON.stringify([a2, h2]));
    });
    await kase('DC-4', 'the day book of shop A over its whole range answers inside the budget of ' + BUDGET_MS + ' ms', () =>
      timed(A, '/api/books/daybook?from=' + aRange[0] + '&to=' + aRange[1], BUDGET_MS, 'GET /api/books/daybook (shop A, ' + aRange.join('..') + ', ' + Object.keys(aDrcr).length + ' days)'));
  } finally { await pg.end(); }
  finish('books-daybook-drcr-day', process.env.DC_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
