'use strict';
/**
 * tests/books-ledger-months.realstack.cjs - FIG-ACCOUNT-CLOSING fold (api #1727) ON REAL POSTGRES, the api running as cb_app, RLS on.
 * The SQL under test is books-store-sql monthSums (the month bands of a ledger) and books-store pageSums (the range total): both splice ONE ledgerLinesSql text, so the bands add up to the page's totals.
 * The in-memory store answers monthSums through a twin; this runs the real text.
 *
 * Fixture: one fresh shop made here (hand case), cash sales with no tax.
 *   LM-1 hand case: 1,000.00 + 2,000.00 on 2026-10-10 and 500.00 on 2026-11-10 -> cash ledger over Oct..Nov: bands Oct Dr 300000 / Cr 0 / close 300000, Nov Dr 50000 / Cr 0 / close 350000;
 *        closing_minor 350000; a page of ONE line (limit=1) carries totals Dr 350000 and the same bands and closing (two carried totals compared, never computed twice)
 *   LM-4 still-to-pay (FIG-GST-STILL-OWED fold, books-still-owed) on an AU shop, accrual basis: sells A$1,100.00 (GST 100.00) paid and buys A$550.00 (GST 50.00) unpaid in October: output 10000 less input 5000 = still to pay 5000,
 *        and gstStillToPay equals gstPayableAt (two carried totals). The cash basis (#1720) is not run here: no engine in the api carries the AU pack's returns.basis yet (the basis is refused as "not supported yet").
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
    await kase('LM-4', 'AU shop, accrual: a sale paid A$1,100.00 (GST 100.00) and a purchase unpaid A$55.00 (GST 5.00, under the A$82.50 tax-invoice threshold, so no credit wait) in October -> still to pay 9500 (output 10000 less input 500); gstStillToPay equals gstPayableAt', async () => {
      const au = await freshShop(RUN + 'a', 'Still owed au', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' } });
      ok(await j('/api/books/enable', { method: 'POST', token: au.token }), 'books on');
      const sup = ok(await j('/api/relationships/suppliers', { method: 'POST', token: au.token, body: { name: 'Cash basis supplier ' + RUN } }), 'supplier').b.supplier || {};
      const supplier = sup.supplier_identity_id || sup.supplier_entity_id || sup.party_id || sup.id;
      expect(supplier, 'no supplier id');
      const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
      const sold = await Books.postEntry(null, au.entity, { type: 'sale_bill', date: '2026-10-10', currency: 'AUD', party: null, source_chit_id: chit('0041'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':a1' });
      const bought = await Books.postEntry(null, au.entity, { type: 'purchase_bill', ref: 'P' + RUN, date: '2026-10-10', currency: 'AUD', party: supplier, source_chit_id: chit('0042'), by_rate: [{ rate: 10, taxable: 50, gst: 5 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + 'a2' });
      expect(sold && !sold.refused && !sold.error && bought && !bought.refused && !bought.error, 'not posted: ' + JSON.stringify([sold, bought]).slice(0, 300));
      const { withEntity } = require('../db'), Period = require('../lib/books-period'), StillOwed = require('../lib/books-still-owed');
      const shop = { country: 'AU', currency: 'AUD' }, pack = Books.packOf(shop), month = { fy: '2026-27', period: 4, end: '2026-10-31' }; /* AU pack 1.0.6 is in force from 1 Oct 2026 and carries 1.0.5's credit wait: a purchase over A$82.50 with no tax invoice would wait, so this case buys under the threshold */
      const got = await withEntity(au.entity, async (handle) => ({ still: await StillOwed.gstStillToPay(handle, au.entity, shop, pack, month, '2026-12-05'), payable: (await Period.gstPayableAt(handle, au.entity, shop, '2026-10-31', null)).payable_minor }));
      expect(got.payable === 9500, 'gstPayableAt is ' + got.payable + ', hand-computed 9500 (output 10000 less input credit 500)');
      expect(got.still === got.payable, 'gstStillToPay ' + got.still + ' vs gstPayableAt ' + got.payable);
    });
    await kase('LM-5', 'ACC-515 AU CASH shop, 30 Sep 2026, hand case: D A$1,100.00 invoiced 10 Sep paid 15 Sep (GST 100.00 attributed in Sep), E A$1,100.00 invoiced 20 Sep paid 12 Oct (GST 100.00 NOT attributed in Sep) -> cash still to pay 10000, the plain ledger balance is 20000; the FALLBACK (close forced unreadable) equals the close figure; an engine that cannot answer refuses, never reads the ledger', async () => {
      const cash = await freshShop(RUN + 'c', 'Still owed cash', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash' } });
      ok(await j('/api/books/enable', { method: 'POST', token: cash.token }), 'books on (cash)');
      const cust = ok(await j('/api/relationships/customers', { method: 'POST', token: cash.token, body: { name: 'Cash customer ' + RUN } }), 'customer').b.customer.customer_identity_id;
      const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
      for (const [tag, day] of [['0051', '2026-09-10'], ['0052', '2026-09-20']]) {
        const sold = await Books.postEntry(null, cash.entity, { type: 'sale_bill', date: day, currency: 'AUD', party: cust, source_chit_id: chit(tag), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: {}, round_off: 0, source_ref: 'bill:' + RUN + ':c' + tag });
        expect(sold && !sold.refused && !sold.error, 'sale not posted: ' + JSON.stringify(sold).slice(0, 300));
      }
      const pay = (when, ref) => j('/api/books/payments', { method: 'POST', token: cash.token, body: { party_id: cust, direction: 'in', amount_minor: 110000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: when, client_ref: RUN + ref, acknowledge: true } });
      ok(await pay('2026-09-15', 'p1'), 'D paid 15 Sep'); ok(await pay('2026-10-12', 'p2'), 'E paid 12 Oct');
      const { withEntity } = require('../db'), Period = require('../lib/books-period'), StillOwed = require('../lib/books-still-owed'), TaxBasis = require('../lib/books-return-tax-basis');
      const shop = { country: 'AU', currency: 'AUD' }, pack = Books.packOf(shop), month = { fy: '2026-27', period: 3, start: '2026-09-01', end: '2026-09-30' };
      const read = (fallback) => withEntity(cash.entity, async (handle) => {
        const real = Period.gstStillOwed;
        if (fallback) Period.gstStillOwed = async () => { throw new Error('forced: the close cannot be read'); };
        try { return await StillOwed.gstStillToPay(handle, cash.entity, shop, pack, month, '2026-09-30'); } finally { Period.gstStillOwed = real; }
      });
      const viaClose = await read(false), viaFallback = await read(true);
      expect(viaClose === 10000 && viaFallback === 10000, 'close ' + viaClose + ' fallback ' + viaFallback + ', hand 10000 (ledger balance would be 20000)');
      expect(viaFallback === viaClose, 'two carried totals: fallback ' + viaFallback + ' vs close ' + viaClose);
      const refused = await withEntity(cash.entity, async (handle) => { const real = require('../lib/books-cash-docs').cashInputs; require('../lib/books-cash-docs').cashInputs = async () => ({ documents: [], allocations: [] }); const failing = Object.assign({}, pack, { returns: Object.assign({}, pack.returns, { basis: Object.assign({}, pack.returns.basis, { pending: () => ({ ok: false, why: 'forced engine refusal' }) }) }) }); try { return await TaxBasis.pendingFor(handle, cash.entity, failing, [{ head: 'gst', output: 'gst_collected', input: 'gst_paid' }], '2026-09-30'); } finally { require('../lib/books-cash-docs').cashInputs = real; } });
      expect(refused && refused.refusal === 'forced engine refusal', 'an engine that cannot answer on a cash shop gives a refusal, not null: ' + JSON.stringify(refused));
    });
  } finally { await pg.end(); }
  finish('books-ledger-months', process.env.LM_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
