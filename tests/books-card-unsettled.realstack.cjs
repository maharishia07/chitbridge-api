'use strict';
/**
 * tests/books-card-unsettled.realstack.cjs - DRIFT card clearing (api #1468) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is lib/books-card-clearing.unsettledCard: the net Dr - Cr per posting day of the card-role ledgers (journal_line JOIN journal_entry, GROUP BY day),
 * then the first-in-first-out age in JS, answered as `card_unsettled` by GET /api/books/bank/statement-files. The in-memory test hands it canned rows; this runs the statement.
 *
 * Fixture: the CI seed (the Mayur shop = shop A), one shop H made here (the hand case), one shop B made here (isolation). Days are counted back from the shop's own `today` the route answers.
 *   CU-1 hand case (the PR's own test, tests/books-card-clearing.test.cjs, same shape): H takes card 1000.00 at today-60, a settlement card->bank of 1000.00 at today-58 clears it;
 *        takes 924.00 at today-20, a part settlement of 24.00 at today-18 clears the OLDEST first; takes 50.00 at today-3 and 7.00 at today itself (both inside the 7-day window)
 *        -> card_unsettled { threshold_days 7, accounts [ { code 1520, currency INR, balance 95700, aged 90000, since today-20, age_days 20 } ] }
 *   CU-2 shop A (seeded month): card_unsettled equals the same first-in-first-out run over an independent owner-role read of the card ledger (a plain per-day statement, no RLS)
 *   CU-3 isolation: shop B (no trade) gets accounts [] ; then B takes card money 8 days old and gets only that; A and H do not move
 *   CU-4 the Bank files list of shop H answers inside the time budget (printed)
 * Time budget: BUDGET_MS below (measured on the throwaway Postgres 16, 28 Nov 2026; the run prints median and max of 7 reads and fails above it).
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-card-unsettled.realstack.cjs
 * CARD 14-accounting/README
 */
const path = require('path');
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, shopA, timed, same } = require('./lib/books-realdb.cjs');
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { fifoOf } = require(path.join(__dirname, '..', 'lib', 'books-card-clearing'));
const BUDGET_MS = Number(process.env.CARD_UNSETTLED_BUDGET_MS || 500);
const PATH = '/api/books/bank/statement-files?accounts=';
let seq = 0;

const back = (today, n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
const posted = (r, what) => expect(r && r.ok && !r.refused && !r.error, what + ' not posted: ' + JSON.stringify(r).slice(0, 200));
/** a sale of `amount` rupees (no tax) paid by card on `day`: Dr the card ledger */
async function cardTakings(shop, day, amount) {
  const n = ++seq, id = '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(n).padStart(4, '0');
  posted(await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: day, currency: 'INR', party: null, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: { card: amount }, round_off: 0, source_ref: 'bill:' + RUN + ':c' + n }), 'card takings ' + amount + ' on ' + day);
}
/** the acquirer pays `amount` rupees into the bank on `day`: Dr bank, Cr the card ledger */
async function settle(shop, day, amount) { posted(await Books.postEntry(null, shop.entity, { type: 'contra', from: 'card', to: 'bank', amount, date: day, currency: 'INR' }), 'settlement ' + amount + ' on ' + day); }
const read = async (shop) => { const r = await j(PATH, { token: shop.token }); expect(r.status === 200, 'status ' + r.status); return r.b; };
const flat = (accounts) => accounts.map((x) => [x.balance_minor, x.aged_minor, x.since, x.age_days]);

(async () => {
  console.log('\n-- DRIFT card clearing (api #1468) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const A = await shopA(), Hh = await newShop('h'), B = await newShop('b');
  const today = (await read(Hh)).today;
  const HAND = { threshold_days: 7, accounts: [{ code: '1520', currency: 'INR', balance_minor: 95700, aged_minor: 90000, since: back(today, 20), age_days: 20 }] };
  const brief = (c) => ({ threshold_days: c.threshold_days, accounts: c.accounts.map((x) => ({ code: x.code, currency: x.currency, balance_minor: x.balance_minor, aged_minor: x.aged_minor, since: x.since, age_days: x.age_days })) });
  let aWant = null;
  try {
    await kase('CU-1', 'hand case: 1000.00 taken and settled clears; 924.00 taken, 24.00 part-settled (oldest first), 50.00 and 7.00 fresh -> balance 95700, aged 90000, since today-20', async () => {
      await cardTakings(Hh, back(today, 60), 1000); await settle(Hh, back(today, 58), 1000);
      await cardTakings(Hh, back(today, 20), 924); await settle(Hh, back(today, 18), 24); await cardTakings(Hh, back(today, 3), 50); await cardTakings(Hh, today, 7);
      const got = (await read(Hh)).card_unsettled;
      expect(same(brief(got), HAND), 'api ' + JSON.stringify(brief(got)) + ' vs hand ' + JSON.stringify(HAND));
    });
    await kase('CU-2', 'shop A (seeded month): card_unsettled equals the first-in-first-out run over an independent owner-role read of the card ledger', async () => {
      const rows = (await pg.query(`SELECT l.account_id, h.posting_date::text AS day, SUM(l.dr_minor - l.cr_minor)::bigint AS net_minor
          FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
         WHERE l.entity_id = $1 AND a.role = 'card' AND NOT COALESCE(a.is_group, false) AND h.posting_date <= $2::date GROUP BY 1, 2 ORDER BY 2`, [A.entity, today])).rows;
      const ids = [...new Set(rows.map((x) => x.account_id))];
      const want = flat(ids.map((id) => fifoOf(rows.filter((x) => x.account_id === id), today, 'AUD')).filter((x) => x.aged_minor > 0));
      const got = flat((await read(A)).card_unsettled.accounts);
      aWant = got;
      expect(same(got, want), 'api ' + JSON.stringify(got) + ' vs owner read ' + JSON.stringify(want));
      return ids.length + ' card ledger(s), ' + rows.length + ' day-rows, ' + got.length + ' flagged';
    });
    await kase('CU-3', 'isolation: shop B gets nothing of A or H, then only its own card money; A and H do not move', async () => {
      const b0 = (await read(B)).card_unsettled;
      expect(same(b0.accounts, []), 'B before it trades: ' + JSON.stringify(b0));
      await cardTakings(B, back(today, 8), 321);
      const mine = (await read(B)).card_unsettled;
      expect(same(brief(mine), { threshold_days: 7, accounts: [{ code: '1520', currency: 'INR', balance_minor: 32100, aged_minor: 32100, since: back(today, 8), age_days: 8 }] }), 'B sees ' + JSON.stringify(brief(mine)));
      const a2 = flat((await read(A)).card_unsettled.accounts), h2 = (await read(Hh)).card_unsettled;
      expect(same(a2, aWant) && same(brief(h2), HAND), 'B took card money and A or H moved: ' + JSON.stringify([a2, brief(h2)]));
    });
    await kase('CU-4', 'the Bank files list of shop H answers inside the budget of ' + BUDGET_MS + ' ms', () => timed(Hh, PATH, BUDGET_MS, 'GET /api/books/bank/statement-files (shop H, 1 flagged card ledger)'));
  } finally { await pg.end(); }
  finish('books-card-unsettled', process.env.CU_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
