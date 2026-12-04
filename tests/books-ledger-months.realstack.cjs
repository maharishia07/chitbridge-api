'use strict';
/**
 * tests/books-ledger-months.realstack.cjs - FIG-ACCOUNT-CLOSING fold (api #1727) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is books-store-sql monthSums (the month bands of a ledger) and books-store pageSums (the range total): both splice ONE ledgerLinesSql text, so the bands add up to the page's totals.
 * The in-memory store answers monthSums through a twin; this runs the real text.
 *
 * Fixture: one fresh shop made here (hand case), cash sales with no tax.
 *   LM-1 hand case: 1,000.00 + 2,000.00 on 2026-10-10 and 500.00 on 2026-11-10 -> cash ledger over Oct..Nov: bands Oct Dr 300000 / Cr 0 / close 300000, Nov Dr 50000 / Cr 0 / close 350000;
 *        closing_minor 350000; a page of ONE line (limit=1) carries totals Dr 350000 and the same bands and closing (two carried totals compared, never computed twice)
 *   LM-2 the bands equal an independent owner-role statement (plain GROUP BY over journal_line) for the same range
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-ledger-months.realstack.cjs
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, sale, same } = require('./lib/books-realdb.cjs');

(async () => {
  console.log('\n-- FIG-ACCOUNT-CLOSING fold (api #1727) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const shop = await newShop('m');
  const FROM = '2026-10-01', TO = '2026-11-30', ledger = (extra) => j('/api/books/ledger/cash?from=' + FROM + '&to=' + TO + (extra || ''), { token: shop.token });
  const HAND_BANDS = [{ month: '2026-10', debit_minor: 300000, credit_minor: 0, closing_minor: 300000 }, { month: '2026-11', debit_minor: 50000, credit_minor: 0, closing_minor: 350000 }];
  try {
    await kase('LM-1', 'hand case: Oct Dr 300000, Nov Dr 50000, closing 350000; a page of one line carries the same bands, closing and totals Dr 350000', async () => {
      for (const [day, amount] of [['2026-10-10', 1000], ['2026-10-10', 2000], ['2026-11-10', 500]]) await sale(shop, day, amount);
      const whole = (await ledger()).b, page = (await ledger('&limit=1')).b;
      expect(same(whole.months, HAND_BANDS) && whole.closing_minor === 350000, 'whole: ' + JSON.stringify([whole.months, whole.closing_minor]));
      expect(same(page.months, HAND_BANDS) && page.closing_minor === 350000, 'page of one: ' + JSON.stringify([page.months, page.closing_minor]));
      expect(page.totals && page.totals.dr_minor === 350000 && page.totals.dr_minor === page.months.reduce((total, band) => total + band.debit_minor, 0), 'bands vs the page totals: ' + JSON.stringify(page.totals));
    });
    await kase('LM-2', 'the bands equal an independent owner statement (plain GROUP BY) over the same range', async () => {
      const want = (await pg.query(`SELECT to_char(h.posting_date, 'YYYY-MM') AS month, sum(l.dr_minor)::bigint AS dr, sum(l.cr_minor)::bigint AS cr FROM journal_line l
          JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
         WHERE l.entity_id = $1 AND a.role = 'cash' AND h.posting_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, [shop.entity, FROM, TO])).rows.map((row) => [row.month, Number(row.dr), Number(row.cr)]);
      const got = (await ledger()).b.months.map((band) => [band.month, band.debit_minor, band.credit_minor]);
      expect(want.length === 2 && same(got, want), 'api ' + JSON.stringify(got) + ' vs owner statement ' + JSON.stringify(want));
    });
  } finally { await pg.end(); }
  finish('books-ledger-months', process.env.LM_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
