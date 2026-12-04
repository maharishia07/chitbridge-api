'use strict';
/**
 * tests/books-ledger-months.realstack.cjs - FIG-ACCOUNT-CLOSING fold (api #1727) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is books-store-sql monthSums (the month bands of a ledger) and books-store pageSums (the range total): both splice ONE ledgerLinesSql text, so the bands add up to the page's totals.
 * The in-memory store answers monthSums through a twin; this runs the real text.
 *
 * Fixture: one fresh shop made here (hand case), cash sales with no tax.
 *   LM-1 hand case: 1,000.00 + 2,000.00 on 2026-10-10 and 500.00 on 2026-11-10 -> cash ledger over Oct..Nov: bands Oct Dr 300000 / Cr 0 / close 300000, Nov Dr 50000 / Cr 0 / close 350000;
 *        closing_minor 350000; a page of ONE line (limit=1) carries totals Dr 350000 and the same bands and closing (two carried totals compared, never computed twice)
 *   LM-3 still-to-pay (FIG-GST-STILL-OWED fold, books-still-owed): an India shop registered for GST sells 1,000.00 at 5% on the 10th of the last ended month (cash 1,050.00): GST payable 50.00 = 5000 minor,
 *        so the To do row gst_due carries owed_minor 5000 (hand-computed: 1,000.00 x 5%)
 *   LM-4 still-to-pay on the CASH basis (#1720): an AU shop sells A$1,100.00 (GST 100.00) paid and buys A$550.00 (GST 50.00) UNPAID in one month: output 10000, the unpaid purchase GST held once, so still to pay 10000 (not 5000), and gstStillToPay equals gstPayableAt
 *   LM-2 the bands equal an independent owner-role statement (plain GROUP BY over journal_line) for the same range
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-ledger-months.realstack.cjs
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish, freshShop } = H;
const Books = require('../lib/books');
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
    await kase('LM-3', 'hand case: 1,000.00 at 5% sold last month -> the To do row "GST for <month> is still to pay" carries owed_minor 5000', async () => {
      const gst = await freshShop(RUN + 'g', 'Still owed g', { tax: { registered: true, number: '33AAAPK9001M1ZW', scheme: 'regular' } });
      ok(await j('/api/books/enable', { method: 'POST', token: gst.token }), 'books on');
      const now = new Date(), day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10)).toISOString().slice(0, 10);
      const id = '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + '9999';
      const posted = await Books.postEntry(null, gst.entity, { type: 'sale_bill', date: day, currency: 'INR', party: null, source_chit_id: id, by_rate: [{ rate: 5, taxable: 1000, gst: 50 }], paid: { cash: 1050 }, round_off: 0, source_ref: 'bill:' + RUN + ':g' });
      expect(posted && !posted.refused && !posted.error, 'taxed sale not posted: ' + JSON.stringify(posted).slice(0, 200));
      const todo = (await j('/api/books/todo', { token: gst.token })).b, text = JSON.stringify(todo), row = (todo.items || todo.todo || todo.rows || []).find((item) => item.kind === 'gst_due');
      expect(row, 'no gst_due row in the To do: ' + text.slice(0, 300));
      expect(JSON.stringify(row).includes('"owed_minor":5000'), 'the row is ' + JSON.stringify(row).slice(0, 300));
    });
    await kase('LM-4', 'AU shop on the CASH basis (#1720): a sale paid A$1,100.00 (GST 100.00) and a purchase UNPAID A$550.00 (GST 50.00) in the same month -> still to pay 10000 = the output only, the unpaid purchase GST held once (not 5000); gstStillToPay equals gstPayableAt', async () => {
      const au = await freshShop(RUN + 'a', 'Still owed au', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '51824753556', scheme: 'regular' } });
      /* the switch to the cash basis is made through the library (the empty shop may choose it, books-return-tax-basis refuseSwitch), so this step needs no box that already runs #1720 */
      await require('../db').withEntity(au.entity, (handle) => require('../lib/country-setup.js').save(handle, au.entity, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '51824753556', scheme: 'regular' }, source: { tax: 'typed' } }, au.entity));
      ok(await j('/api/books/enable', { method: 'POST', token: au.token }), 'books on');
      const sup = ok(await j('/api/relationships/suppliers', { method: 'POST', token: au.token, body: { name: 'Cash basis supplier ' + RUN } }), 'supplier').b.supplier || {};
      const supplier = sup.supplier_identity_id || sup.supplier_entity_id || sup.party_id || sup.id;
      expect(supplier, 'no supplier id');
      const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
      const sold = await Books.postEntry(null, au.entity, { type: 'sale_bill', date: '2026-10-10', currency: 'AUD', party: null, source_chit_id: chit('0041'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':a1' });
      const bought = await Books.postEntry(null, au.entity, { type: 'purchase_bill', ref: 'P' + RUN, date: '2026-10-10', currency: 'AUD', party: supplier, source_chit_id: chit('0042'), by_rate: [{ rate: 10, taxable: 500, gst: 50 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + 'a2' });
      expect(sold && !sold.refused && !sold.error && bought && !bought.refused && !bought.error, 'not posted: ' + JSON.stringify([sold, bought]).slice(0, 300));
      const { withEntity } = require('../db'), Period = require('../lib/books-period'), StillOwed = require('../lib/books-still-owed');
      const shop = { country: 'AU', currency: 'AUD' }, pack = Books.packOf(shop), month = { fy: '2026-27', period: 4, end: '2026-10-31' };
      const got = await withEntity(au.entity, async (handle) => ({ still: await StillOwed.gstStillToPay(handle, au.entity, shop, pack, month, '2026-12-05'), payable: (await Period.gstPayableAt(handle, au.entity, shop, '2026-10-31', null)).payable_minor }));
      expect(got.payable === 10000, 'gstPayableAt is ' + got.payable + ', hand-computed 10000 (output 10000, the unpaid purchase GST 5000 is held on the cash basis)');
      expect(got.still === got.payable, 'gstStillToPay ' + got.still + ' vs gstPayableAt ' + got.payable);
    });
  } finally { await pg.end(); }
  finish('books-ledger-months', process.env.LM_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
