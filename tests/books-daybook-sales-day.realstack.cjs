'use strict';
/**
 * tests/books-daybook-sales-day.realstack.cjs - DRIFT per-day sales (api #1462) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is lib/books-day-sales.COLUMN: one json_object_agg scalar subquery in the SAME statement as the Dr/Cr sums (books-store.pageSums), answered as
 * `sales_by_day` by GET /api/books/daybook. The in-memory store never runs that text; this does.
 *
 * Fixture: the CI seed (scripts/seed-local.cjs --demo-month, the Mayur shop = shop A), one shop H made here (the hand case), one shop B made here (isolation).
 *   SD-1 hand case (the PR's own test, tests/one-figure-daybook-sales-day.test.cjs): H sells 1,000.00 + 2,000.00 on 2026-11-10 and 500.00 on 2026-11-11 (no tax, cash)
 *        -> sales_by_day { 2026-11-10: 300000, 2026-11-11: 50000 } over the whole range; a page of ONE entry (limit=1) answers the same; the page alone adds up to less on the cut day
 *   SD-2 shop A (seeded, real month of trade): sales_by_day equals an independent owner-role statement (plain GROUP BY, no json) over the same range, and is not empty
 *   SD-3 isolation: shop B (no trade) over A's range gets {} - nothing of A; then B sells 777.00 on 2026-11-10 and gets only that; H and A are unmoved by it
 *   SD-4 the day book of shop A over its whole range answers inside the time budget (printed; the budget below)
 * Time budget: measured on the throwaway Postgres 16 (laptop, 28 Nov 2026): see BUDGET_MS; the run prints the measured median and max of 7 reads and fails above the budget.
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-daybook-sales-day.realstack.cjs
 * CARD 09-counter/README
 */
const path = require('path');
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const BUDGET_MS = Number(process.env.SALES_DAY_BUDGET_MS || 400);   /* measured median ~ see the PR; the CI runner is slower than the laptop, so the budget is ~8x the laptop's worst read */
const RUN = 'sd' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const NOT_REGISTERED = { tax: { registered: false } };
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const daybook = (shop, from, to, extra) => j('/api/books/daybook?from=' + from + '&to=' + to + (extra || ''), { token: shop.token });

/** one cash sale of `amount` on `day`, posted through the books' own door as the shop (withEntity under cb_app, RLS on) */
const sale = (shop, day, no, amount) => Books.postEntry(null, shop.entity, { type: 'sale_bill', date: day, currency: 'INR', party: null,
  source_chit_id: '00000000-0000-4000-8000-' + (RUN + no).replace(/\D/g, '0').padStart(12, '0').slice(-12), by_rate: [{ rate: 0, taxable: amount }], paid: { cash: amount }, round_off: 0, source_ref: 'bill:' + RUN + no });
async function newShop(tag) {
  const shop = await freshShop(RUN + tag, 'Sales day ' + tag, NOT_REGISTERED);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  return shop;
}
async function shopA() {   /* the seeded demo shop: a second register+verify signs it in (idempotent, as seed-local does) */
  const email = 'mayur@' + (H.TARGET.emailDomain);
  await j('/api/entities/register', { method: 'POST', body: { email, display_name: 'Mayur Restaurant' } });   /* as seed-local: register again is answered, then the code signs in */
  const v = ok(await j('/api/entities/verify', { method: 'POST', body: { email, otp: H.ENTITY_OTP, device_id: process.env.CB_TEST_DEVICE } }), 'shop A sign-in (run scripts/seed-local.cjs --demo-month first)').b;
  return { token: v.token, entity: (v.entity && (v.entity.identity_id || v.entity.entity_id)) || (v.identity && v.identity.identity_id) };
}

(async () => {
  console.log('\n-- DRIFT per-day sales (api #1462) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const A = await shopA(), Hh = await newShop('h'), B = await newShop('b');
  const FROM = '2026-11-01', TO = '2026-11-30';
  let aRange = null, aSales = null, aSeen = null;
  try {
    await kase('SD-1', 'hand case: 10 Nov 300000, 11 Nov 50000 over the range; a page of one entry answers the same; the page alone is short on the cut day', async () => {
      for (const [day, no, amount] of [['2026-11-10', '01', 1000], ['2026-11-10', '02', 2000], ['2026-11-11', '03', 500]]) {
        const r = await sale(Hh, day, no, amount);
        expect(r && !r.refused && !r.error, 'sale ' + no + ' not posted: ' + JSON.stringify(r).slice(0, 200));
      }
      const want = { '2026-11-10': 300000, '2026-11-11': 50000 };
      const page = (await daybook(Hh, FROM, TO, '&limit=1&order=asc')).b, whole = (await daybook(Hh, FROM, TO, '&limit=500')).b;
      expect(page.entries && page.entries.length === 1 && same(page.sales_by_day, want), 'page of one: ' + JSON.stringify([page.entries && page.entries.length, page.sales_by_day]));
      expect(same(whole.sales_by_day, want), 'whole: ' + JSON.stringify(whole.sales_by_day));
      expect(page.total === 3 && page.totals && page.totals.dr_minor === page.totals.cr_minor, 'totals beside it changed: ' + JSON.stringify([page.total, page.totals]));
      const addPage = {}; (page.entries || []).forEach((e) => (e.lines || []).forEach((l) => { if (/^4/.test(String(l.code))) addPage[e.posting_date] = (addPage[e.posting_date] || 0) + Number(l.cr_minor || 0) - Number(l.dr_minor || 0); }));
      expect((addPage['2026-11-10'] || 0) < page.sales_by_day['2026-11-10'], 'the page alone should be short on the cut day: ' + JSON.stringify(addPage));
      const narrow = (await daybook(Hh, '2026-11-11', '2026-11-11')).b;
      expect(same(narrow.sales_by_day, { '2026-11-11': 50000 }), 'a one-day range must hold that day only: ' + JSON.stringify(narrow.sales_by_day));
    });
    await kase('SD-2', 'shop A (seeded month): sales_by_day equals an independent owner-role statement over the same range, and is not empty', async () => {
      const first = await pg.query("SELECT min(posting_date)::text AS a, max(posting_date)::text AS b FROM journal_entry WHERE entity_id = $1", [A.entity]);
      aRange = [first.rows[0].a, first.rows[0].b];
      expect(aRange[0] && aRange[1], 'shop A has no journal entries - was the demo month seeded?');
      const want = {};
      (await pg.query(`SELECT h.posting_date::text AS day, sum(l.cr_minor - l.dr_minor)::bigint AS s FROM journal_line l
          JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
         WHERE l.entity_id = $1 AND a.role LIKE 'sales%' AND h.posting_date BETWEEN $2 AND $3 GROUP BY 1 HAVING sum(l.cr_minor - l.dr_minor) <> 0 ORDER BY 1`, [A.entity, aRange[0], aRange[1]])).rows.forEach((r) => { want[r.day] = Number(r.s); });
      aSales = want;
      const got = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b.sales_by_day;
      expect(Object.keys(want).length > 0, 'the seeded shop has no sales in its journal');
      expect(same(got, want), 'api ' + JSON.stringify(got) + ' vs owner statement ' + JSON.stringify(want));
      return Object.keys(want).length + ' sales days';
    });
    await kase('SD-3', 'isolation: shop B gets nothing of A (or H) over their ranges, then only its own sale; A and H do not move', async () => {
      const none = (await daybook(B, aRange[0], aRange[1], '&limit=1')).b, noneH = (await daybook(B, FROM, TO, '&limit=1')).b;
      expect(same(none.sales_by_day, {}) && same(noneH.sales_by_day, {}), 'B before it trades: ' + JSON.stringify([none.sales_by_day, noneH.sales_by_day]));
      const day = Object.keys(aSales)[0];
      expect(!!(await sale(B, day, '90', 777)) , 'B sale');
      const lo = day < '2026-11-10' ? day : '2026-11-10', hi = day > '2026-11-11' ? day : '2026-11-11';
      const mine = (await daybook(B, lo, hi)).b.sales_by_day;
      expect(same(mine, { [day]: 77700 }), 'B sees ' + JSON.stringify(mine));
      const a2 = (await daybook(A, aRange[0], aRange[1], '&limit=1')).b.sales_by_day, h2 = (await daybook(Hh, FROM, TO, '&limit=1')).b.sales_by_day;
      expect(same(a2, aSales) && same(h2, { '2026-11-10': 300000, '2026-11-11': 50000 }), 'B\'s sale moved A or H: ' + JSON.stringify([a2, h2]));
    });
    await kase('SD-4', 'the day book of shop A over its whole range answers inside the budget of ' + BUDGET_MS + ' ms', async () => {
      const ms = [];
      await daybook(A, aRange[0], aRange[1]);   /* warm: the first read pays the plan and the pool */
      for (let i = 0; i < 7; i++) { const t = process.hrtime.bigint(); const r = await daybook(A, aRange[0], aRange[1]); ms.push(Number(process.hrtime.bigint() - t) / 1e6); expect(r.status === 200, 'status ' + r.status); }
      ms.sort((a, b) => a - b);
      const median = ms[3], max = ms[6];
      aSeen = 'median ' + median.toFixed(1) + ' ms, max ' + max.toFixed(1) + ' ms, budget ' + BUDGET_MS + ' ms';
      console.log('       time: GET /api/books/daybook (shop A, ' + aRange.join('..') + ', ' + Object.keys(aSales).length + ' sales days) ' + aSeen);
      expect(max <= BUDGET_MS, 'too slow: ' + aSeen);
      return aSeen;
    });
  } finally { await pg.end(); }
  finish('books-daybook-sales-day', process.env.SD_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
