'use strict';
/**
 * tests/books-cash-credit-wait.realstack.cjs - ACC-CASH-WAIT-1 (14 Dec 2026) ON REAL POSTGRES through the real routes: on the CASH basis a purchase over A$82.50 with no tax invoice held waits for it
 * (GST Act 1999 s.29-10(3), quoted in lib/reg-au-v105.js CREDIT_WAITS), in the BAS (GET /returns) AND in the close (POST /gst/close), the two agreeing.
 * Fixture: one fresh AU shop on the CASH basis, GST registered, monthly returns, October 2026 (a month that has ended, under AU pack 1.0.6 or later). HAND (AUD, written before the run):
 *   SALE   A$1,100.00 on 5 Oct, paid at once (GST 100.00)                                       -> output 10000
 *   C1     expense A$330.00 on 12 Oct paid at once (bank), GST 30.00, NO tax invoice            -> waits (3000)
 *   C2     bill A$220.00 on 14 Oct (GST 20.00) paid in full on 15 Oct, NO tax invoice          -> waits (2000)
 *   C5     expense A$110.00 on 16 Oct paid at once, GST 10.00, tax invoice attached BEFORE the close -> claimed in October (1000)
 *   C7     expense A$82.50 on 17 Oct paid at once, GST 7.50: needs no tax invoice (not more than A$82.50) -> claimed (750)
 *   October BAS: 1A 10000, 1B 1750 (not 6750 as on develop), credit waiting 5000 (2 entries), net to pay 8250.
 *   CASH-1/2  the October return says so; CASH-8 the close of October says payable 8250 = the return's payable_minor (two carried totals compared).
 *   CASH-9    every reader of the same October figure agrees BEFORE the close: the return's payable_minor (the BAS page and the cash-flow due line read it) = the To do's still-to-pay (books-still-owed gstStillToPay) = 8250
 *   CASH-L    a cash month closed BEFORE this fix (no claim row = legacy, every entry counted as filed): it reads as filed, and a tax invoice added later is NOT claimed a second time in the period holding today
 *   CASH-3/7/11 (a second cash shop, October, no sale): Q1 expense A$82.50 (GST 750) is claimed; Q2 expense A$82.51 (GST 750) waits (more than A$82.50); Q3 bill A$220.00 (GST 2000) part paid A$110.00 on 8 Oct, tax invoice
 *        attached: only the paid half counts (1000); Q4 bill A$220.00 (GST 2000) of a second supplier, half paid 10 Oct, no invoice: waits (the books link a debit note to a bill only while the bill is open). Before the refund 1B 1750, waiting 2750 (2 entries).
 *        Then a debit note of A$55.00 (GST 500) against Q4: 1B stays 1750 (never a minus: a credit never claimed is never given back), waiting 2250 (2 entries).
 *   CASH-10   an ACCRUAL shop with the same entries as the first one (the bill C2 unpaid): 1A 10000, 1B 1750, waiting 5000 in 2 entries, payable 8250: the same figures as on cash and as develop reads them.
 *   CASH-5    C5 above is in 1B (the invoice was held in the same open period).
 *   CASH-6    after October is closed the tax invoice of C1 is attached: October reads EXACTLY as before (1A, 1B, payable_minor); the period holding today claims C1: its 1B is 3000 and the waiting credit falls to 2000.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-cash-credit-wait.realstack.cjs   (a named SIT box, never sit-au while a ladder runs; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');
const Books = require('../lib/books');

const RUN = 'cw' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'monthly' } }; /* the shop SAYS monthly (the stored answer the period states read), as the auditor's shops do */
let n = 0;
const ref = () => RUN + '-' + ++n;
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
const PNG = (seed) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, seed)]);
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 400);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const typed = (token, date, tag, price) => j('/api/books/events', { method: 'POST', token, body: { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: ref(), narration: 'Cash wait ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: false, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } } });
const attach = (token, entry, seed) => j('/api/attachments', { method: 'POST', token, body: { entry_id: entry, name: 'tax-invoice.png', mime: 'image/png', data_base64: PNG(seed).toString('base64') } });
const totalOf = (x) => (x && typeof x === 'object' ? Object.values(x).reduce((sum, v) => sum + Number(v || 0), 0) : Number(x));
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => [b.code, b.id, b.box, b.key].map(String).includes(code)); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : null; };

(async () => {
  console.log('\n== ACC-CASH-WAIT-1 - cash basis: a purchase with no tax invoice waits (BAS and close) - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Cash wait', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const sup = ok(await j('/api/relationships/suppliers', { method: 'POST', token: shop.token, body: { name: 'Cash wait supplier ' + RUN } }), 'supplier').b.supplier || {};
    const supplier = sup.supplier_identity_id || sup.supplier_entity_id || sup.party_id || sup.id;
    expect(supplier, 'no supplier id');
    const post = (event) => Books.postEntry(null, shop.entity, event);
    const sold = await post({ type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0001'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':s' });
    expect(sold && !sold.refused && !sold.error, 'sale not posted: ' + said({ status: 0, b: sold }));
    const c1 = ok(await typed(shop.token, '2026-10-12', 'C1', 300), 'C1').b;
    const bill = await post({ type: 'purchase_bill', ref: 'P' + RUN, date: '2026-10-14', currency: 'AUD', party: supplier, source_chit_id: chit('0002'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':c2' });
    expect(bill && !bill.refused && !bill.error, 'C2 not posted: ' + said({ status: 0, b: bill }));
    ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: supplier, direction: 'out', amount_minor: 22000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-15', client_ref: RUN + 'pay', acknowledge: true } }), 'C2 paid in full 15 Oct');
    const c5 = ok(await typed(shop.token, '2026-10-16', 'C5', 100), 'C5').b;
    ok(await attach(shop.token, c5.entry_id, 51), 'C5 tax invoice attached before the close');
    ok(await typed(shop.token, '2026-10-17', 'C7', 75), 'C7 A$82.50 gross');

    const table = async (day) => ok(await books(shop.token, '/returns?frequency=monthly&on=' + day), 'returns periods ' + day).b;
    const keyOf = async (day) => { const found = ((await table(day)).periods || []).find((p) => p.start <= day && day <= p.end); expect(found && found.period, 'no monthly period holds ' + day + ' in ' + JSON.stringify(((await table(day)).periods || []).map((p) => [p.period, p.start, p.end]))); return found.period; };
    const bas = async (period) => ok(await books(shop.token, '/returns?frequency=monthly&period=' + encodeURIComponent(period)), 'return ' + period).b;
    const OCT = await keyOf('2026-10-15');
    let octBefore;

    await kase('CASH-1', 'October BAS on cash: 1A 10000, 1B 1750 (C5 + C7 only), the credit waiting is C1 + C2 = 5000 in 2 entries, net to pay 8250', async () => {
      octBefore = await bas(OCT);
      const waiting = octBefore.credit_waiting || {};
      expect(boxOf(octBefore, '1A') === 10000, '1A ' + boxOf(octBefore, '1A') + ' of ' + JSON.stringify((octBefore.boxes || []).map((b) => [b.code || b.id || b.box, b.amount_minor])));
      expect(boxOf(octBefore, '1B') === 1750, '1B is ' + boxOf(octBefore, '1B') + ', hand 1750 (develop pays out 6750)');
      expect(waiting.tax_minor === 5000 && waiting.count === 2, 'credit_waiting ' + JSON.stringify(waiting));
      expect(Number(octBefore.payable_minor) === 8250, 'payable_minor ' + octBefore.payable_minor + ', hand 8250');
      return '1B ' + boxOf(octBefore, '1B') + ' waiting ' + waiting.tax_minor + '/' + waiting.count;
    });
    await kase('CASH-9', 'before the close, the BAS payable_minor and the To do still-to-pay (the close figure the To do and the overview read) are the same number, 8250', async () => {
      const { withEntity } = require('../db'), StillOwed = require('../lib/books-still-owed'), Period = require('../lib/books-period');
      const shopRow = { country: 'AU', currency: 'AUD' }, pack = Books.packOf(shopRow, '2026-10-01');
      const still = await withEntity(shop.entity, (handle) => StillOwed.gstStillToPay(handle, shop.entity, shopRow, pack, { fy: '2026-27', period: 4, start: '2026-10-01', end: '2026-10-31' }, shopDayAt(0, ZONE)));
      expect(Number(still) === Number(octBefore.payable_minor) && Number(still) === 8250, 'still-to-pay ' + still + ' vs return ' + octBefore.payable_minor + ', hand 8250');
      const owed = await withEntity(shop.entity, async (handle) => (await Period.gstPayableAt(handle, shop.entity, shopRow, '2026-10-31', null)).payable_minor);
      expect(Number(owed) === 8250, 'gstPayableAt (the owed figure the cash position reads) ' + owed + ', hand 8250: the same position as the BAS');
      return 'return ' + octBefore.payable_minor + ' = still-to-pay ' + still + ' = owed ' + owed;
    });
    await kase('CASH-8', 'closing October: the close says payable 8250, the same as the return (two carried totals), and the credit-waiting claims are stored', async () => {
      const closed = ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: OCT, frequency: 'monthly' } }), 'close October').b;
      const payable = totalOf(closed.payable_minor != null ? closed.payable_minor : (closed.out && closed.out.payable_minor));
      expect(Number(payable) === Number(octBefore.payable_minor), 'close payable ' + payable + ' vs return ' + octBefore.payable_minor + ' (develop: the close sets off 6750 of input)');
      return 'close payable ' + payable + ' = return ' + octBefore.payable_minor;
    });
    await kase('CASH-6', 'the tax invoice of C1 arrives after October is closed: October reads exactly as before; the period holding today claims it (1B 3000), the waiting credit falls to 2000', async () => {
      ok(await attach(shop.token, c1.entry_id, 61), 'C1 tax invoice attached after the close');
      const octAfter = await bas(OCT);
      expect(boxOf(octAfter, '1A') === boxOf(octBefore, '1A') && boxOf(octAfter, '1B') === boxOf(octBefore, '1B') && Number(octAfter.payable_minor) === Number(octBefore.payable_minor), 'October moved (period as listed: ' + JSON.stringify(((await table('2026-10-15')).periods || []).find((p) => p.period === OCT)) + '): ' + JSON.stringify([boxOf(octBefore, '1B'), boxOf(octAfter, '1B'), octBefore.payable_minor, octAfter.payable_minor]));
      const nowKey = await keyOf(shopDayAt(0, ZONE)), now = await bas(nowKey);
      expect(nowKey !== OCT && boxOf(now, '1B') === 3000, 'the period holding today (' + nowKey + ') has 1B ' + boxOf(now, '1B') + ', hand 3000 (C1 claimed there)');
      expect((now.credit_waiting || {}).tax_minor === 2000, 'waiting now ' + JSON.stringify(now.credit_waiting));
      return 'October unchanged; ' + nowKey + ' 1B 3000, waiting 2000';
    });
    await kase('CASH-L', 'a cash October closed before this fix (its claim row gone = legacy): it reads as it was filed (C1 counted, 1B 3000); the tax invoice added later is not claimed again by the period holding today', async () => {
      const old = await freshShop(RUN + 'l', 'Cash wait legacy', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: old.token }), 'books on (legacy shop)');
      const sale = await Books.postEntry(null, old.entity, { type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0011'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':ls' });
      expect(sale && !sale.refused && !sale.error, 'legacy sale not posted');
      const e1 = ok(await typed(old.token, '2026-10-12', 'L1', 300), 'L1').b;
      const asOld = async (period) => ok(await books(old.token, '/returns?frequency=monthly&period=' + encodeURIComponent(period)), 'return ' + period).b;
      ok(await j('/api/books/gst/close', { method: 'POST', token: old.token, body: { period: OCT, frequency: 'monthly' } }), 'close October (legacy shop)');
      await pg.query('BEGIN'); await pg.query('SET LOCAL session_replication_role = replica'); /* the test database only: the close of the old build wrote no claim row */
      const gone = await pg.query("DELETE FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field = 'credit_claimed'", [old.entity]); await pg.query('COMMIT');
      expect(gone.rowCount === 1, 'the claim row of the close was not found: ' + gone.rowCount);
      const filed = await asOld(OCT);
      expect(boxOf(filed, '1B') === 3000, 'October as filed counts L1: 1B ' + boxOf(filed, '1B'));
      ok(await attach(old.token, e1.entry_id, 71), 'L1 tax invoice attached after the close');
      const nowKey = await keyOf(shopDayAt(0, ZONE)), now = await asOld(nowKey), again = await asOld(OCT);
      expect(boxOf(now, '1B') === 0, 'claimed twice: the period holding today has 1B ' + boxOf(now, '1B') + ', hand 0');
      expect(boxOf(again, '1B') === 3000 && Number(again.payable_minor) === Number(filed.payable_minor), 'October moved after the invoice came');
      return 'October as filed 1B 3000; ' + nowKey + ' 1B 0';
    });
    const readerOf = (tok) => async (period) => ok(await books(tok, '/returns?frequency=monthly&period=' + encodeURIComponent(period)), 'return ' + period).b;
    await kase('CASH-3-7-11', 'cash: A$82.50 is claimed, A$82.51 waits; a bill part paid counts only the paid half once its invoice is held; a debit note against a waiting bill leaves with it (1B 1750 before and after, waiting 2750 then 2250)', async () => {
      const qShop = await freshShop(RUN + 'q', 'Cash wait Q', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: qShop.token }), 'books on (Q)');
      const supplierOf = async (name) => { const s = ok(await j('/api/relationships/suppliers', { method: 'POST', token: qShop.token, body: { name: name + ' ' + RUN } }), name).b.supplier || {}; return s.supplier_identity_id || s.supplier_entity_id || s.party_id || s.id; };
      { const r = await Books.postEntry(null, qShop.entity, { type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0041'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':qs' }); expect(r && !r.refused && !r.error, 'Q sale not posted'); }
      const s3 = await supplierOf('Q3 supplier'), s4 = await supplierOf('Q4 supplier');
      const put = (event) => Books.postEntry(null, qShop.entity, event);
      const typedAt = (date, tag, price, includes) => j('/api/books/events', { method: 'POST', token: qShop.token, body: { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: ref(), narration: 'Cash wait ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: !!includes, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } } });
      ok(await typedAt('2026-10-06', 'Q1', 75), 'Q1 A$82.50');
      ok(await typedAt('2026-10-07', 'Q2', 82.51, true), 'Q2 A$82.51');
      const q3 = await put({ type: 'purchase_bill', ref: 'Q3' + RUN, date: '2026-10-06', currency: 'AUD', party: s3, source_chit_id: chit('0021'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':q3' });
      expect(q3 && !q3.refused && !q3.error, 'Q3 not posted');
      ok(await j('/api/books/payments', { method: 'POST', token: qShop.token, body: { party_id: s3, direction: 'out', amount_minor: 11000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-08', client_ref: RUN + 'q3pay', acknowledge: true } }), 'Q3 half paid 8 Oct');
      const q3Entry = (await pg.query("SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref = $2", [qShop.entity, 'chit:' + RUN + ':q3'])).rows[0];
      ok(await attach(qShop.token, q3Entry.entry_id, 81), 'Q3 tax invoice attached');
      const q4 = await put({ type: 'purchase_bill', ref: 'Q4' + RUN, date: '2026-10-09', currency: 'AUD', party: s4, source_chit_id: chit('0022'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':q4' });
      expect(q4 && !q4.refused && !q4.error, 'Q4 not posted');
      ok(await j('/api/books/payments', { method: 'POST', token: qShop.token, body: { party_id: s4, direction: 'out', amount_minor: 11000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-10', client_ref: RUN + 'q4pay', acknowledge: true } }), 'Q4 half paid 10 Oct (the debit note then settles the open half and is linked to the bill)');
      const read = readerOf(qShop.token), before = await read(OCT);
      expect(boxOf(before, '1B') === 1750, 'before the refund 1B ' + boxOf(before, '1B') + ', hand 1750 (Q1 750 + half of Q3 1000; Q2 and Q4 wait)');
      expect((before.credit_waiting || {}).tax_minor === 2750 && (before.credit_waiting || {}).count === 2, 'waiting before ' + JSON.stringify(before.credit_waiting));
      const q4No = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [qShop.entity, 'chit:' + RUN + ':q4', 'bill'])).rows[0].ref; /* the bill's own reference as the books hold it: the debit note then names THIS bill */
      const note = ok(await j('/api/books/events', { method: 'POST', token: qShop.token, body: { event: { kind: 'debit_note', date: '2026-10-20', supplier: s4, supplier_gstin: '98765432122', against_ref: String(q4No), reason: 'rate', client_ref: RUN + '-dn', lines: [{ name: 'Price agreed lower', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'debit note against Q4').b;
      expect(note.ok, 'debit note ' + JSON.stringify(note).slice(0, 200));
      const linked = (await pg.query("SELECT p.ref, p.against_ref, p.ref_kind, p.kind, p.entry_id, e.event_type, e.entry_no FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND p.party_id = $2 ORDER BY p.created_at", [qShop.entity, s4])).rows;
      console.log('       party items of the Q4 supplier: ' + JSON.stringify(linked));
      const after = await read(OCT);
      expect(boxOf(after, '1B') === 1750 && Number(after.refund_minor || 0) >= 0, 'after the refund 1B ' + boxOf(after, '1B') + ', hand 1750: a credit never claimed is not given back');
      expect((after.credit_waiting || {}).tax_minor === 2250 && (after.credit_waiting || {}).count === 2, 'waiting after ' + JSON.stringify(after.credit_waiting) + ', hand 2250');
      const { withEntity } = require('../db'), Period = require('../lib/books-period');
      const ledgerInput = Number((await pg.query("SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = 'gst_paid'", [qShop.entity])).rows[0].n);
      const owed = await withEntity(qShop.entity, async (handle) => (await Period.gstPayableAt(handle, qShop.entity, { country: 'AU', currency: 'AUD' }, '2026-10-31', null)).payable_minor);
      const closedQ = ok(await j('/api/books/gst/close', { method: 'POST', token: qShop.token, body: { period: OCT, frequency: 'monthly' } }), 'close October (Q)').b;
      const closePay = totalOf(closedQ.payable_minor != null ? closedQ.payable_minor : (closedQ.out && closedQ.out.payable_minor));
      console.log('       side by side after the refund: BAS payable ' + after.payable_minor + ' · close payable ' + closePay + ' · owed (gstPayableAt) ' + owed + ' · BAS waiting ' + after.credit_waiting.tax_minor + ' · ledger input-tax balance ' + ledgerInput + ' (Q1 750 + Q2 750 + Q3 2000 + Q4 2000 less the note 500 = 5000: the BAS claims 1750 of it, the rest waits or is unpaid)');
      expect(Number(after.payable_minor) === 8250 && closePay === 8250 && Number(owed) === 8250, 'BAS / close / owed after the refund: ' + JSON.stringify([after.payable_minor, closePay, owed]) + ', hand 8250 each');
      /* a supplier refund of a bill PAID IN FULL lands on account; the bill it names is kept beside it (books.js paymentItemRows, the change trail) and read by returnedAgainst: the refund leaves with the waiting purchase on both bases */
      const s5 = await supplierOf('Q5 supplier');
      const q5 = await put({ type: 'purchase_bill', ref: 'Q5' + RUN, date: '2026-11-03', currency: 'AUD', party: s5, source_chit_id: chit('0023'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':q5' });
      expect(q5 && !q5.refused && !q5.error, 'Q5 not posted');
      ok(await j('/api/books/payments', { method: 'POST', token: qShop.token, body: { party_id: s5, direction: 'out', amount_minor: 22000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-11-04', client_ref: RUN + 'q5pay', acknowledge: true } }), 'Q5 paid in full');
      const q5Ref = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [qShop.entity, 'chit:' + RUN + ':q5', 'bill'])).rows[0].ref;
      const NOV = await keyOf('2026-11-15'), q5Read = await read(NOV), q5Before = boxOf(q5Read, '1B'), q5Waiting = (q5Read.credit_waiting || {}).tax_minor; /* November: October is closed by now */
      ok(await j('/api/books/events', { method: 'POST', token: qShop.token, body: { event: { kind: 'debit_note', date: '2026-11-10', supplier: s5, supplier_gstin: '98765432122', against_ref: String(q5Ref), reason: 'rate', client_ref: RUN + '-dn5', lines: [{ name: 'Refund', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'refund of the PAID waiting bill Q5');
      const q5After = await read(NOV);
      expect(boxOf(q5After, '1B') === q5Before && (q5After.credit_waiting || {}).tax_minor === q5Waiting - 500, 'refund of a bill PAID in full that waits (cash): 1B ' + q5Before + ' -> ' + boxOf(q5After, '1B') + ', waiting ' + q5Waiting + ' -> ' + (q5After.credit_waiting || {}).tax_minor + '; hand: 1B unchanged, waiting down by 500');
      return '1B ' + boxOf(before, '1B') + ' -> ' + boxOf(after, '1B') + ' waiting ' + before.credit_waiting.tax_minor + ' -> ' + after.credit_waiting.tax_minor;
    });
    await kase('CASH-REFUND-LINKS', 'cash: a refund named to a waiting bill (a) comes back when the refund is reversed, (b) is counted once when the bill is open again (its payment reversed), (c) in a later period leaves the earlier period as it was, (d) is counted once with an allocation AND a stored link', async () => {
      const rShop = await freshShop(RUN + 'r', 'Cash wait R', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: rShop.token }), 'books on (R)');
      const supplierOf = async (name) => { const s = ok(await j('/api/relationships/suppliers', { method: 'POST', token: rShop.token, body: { name: name + ' ' + RUN } }), name).b.supplier || {}; return s.supplier_identity_id || s.supplier_entity_id || s.party_id || s.id; };
      const put = (event) => Books.postEntry(null, rShop.entity, event);
      const read = readerOf(rShop.token);
      { const r = await put({ type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0051'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':rs' }); expect(r && !r.refused && !r.error, 'R sale not posted'); }
      ok(await j('/api/books/events', { method: 'POST', token: rShop.token, body: { kind: 'expense', class: 'sundry_expense', date: '2026-10-06', paid_from: 'bank', client_ref: ref(), narration: 'Cash wait R base', bill: { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: false, lines: [{ name: 'Purchase base', qty: 1, unit_price: 75, gst_rate: 10 }] } } }), 'R base expense A$82.50 (claimed)');
      const billOf = async (tag, date, supplier) => { const b = await put({ type: 'purchase_bill', ref: tag + RUN, date, currency: 'AUD', party: supplier, source_chit_id: chit('00' + (60 + ++n)), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':' + tag }); expect(b && !b.refused && !b.error, tag + ' not posted'); return String((await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [rShop.entity, 'chit:' + RUN + ':' + tag, 'bill'])).rows[0].ref); };
      const pay = async (supplier, minor, day, tag) => ok(await j('/api/books/payments', { method: 'POST', token: rShop.token, body: { party_id: supplier, direction: 'out', amount_minor: minor, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: day, client_ref: RUN + 'r' + tag, acknowledge: true } }), 'payment ' + tag);
      const noteOn = async (supplier, billRef, day, tag) => { ok(await j('/api/books/events', { method: 'POST', token: rShop.token, body: { event: { kind: 'debit_note', date: day, supplier, supplier_gstin: '98765432122', against_ref: billRef, reason: 'rate', client_ref: RUN + '-rdn' + tag, lines: [{ name: 'Refund', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'debit note ' + tag); };
      const entryOfParty = async (party, kindRe) => { const found = (await pg.query('SELECT DISTINCT e.entry_id, e.event_type, e.created_at FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id WHERE e.entity_id = $1 AND l.party_id = $2 AND e.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = e.entity_id AND r.reverses_entry_id = e.entry_id) ORDER BY e.created_at DESC', [rShop.entity, party])).rows.filter((x) => kindRe.test(x.event_type)); expect(found.length, 'no entry like ' + kindRe + ' for the party'); return found[0].entry_id; };
      const reverse = async (id, why) => ok(await j('/api/books/entries/' + id + '/reverse', { method: 'POST', token: rShop.token, body: { reason: why, client_ref: RUN + '-rv-' + why } }), 'reverse ' + why);
      const waitOf = (x) => (x.credit_waiting || {}).tax_minor + '/' + (x.credit_waiting || {}).count;
      const base = await read(OCT);
      expect(boxOf(base, '1B') === 750 && !(base.credit_waiting && base.credit_waiting.tax_minor), 'base: 1B ' + boxOf(base, '1B') + ' waiting ' + waitOf(base) + ', hand 750 and none');
      /* (a) B1 200 + GST 20, paid in full 8 Oct, no invoice: waits 2000; a refund of GST 5.00 on 20 Oct: waits 1500; the refund reversed: 2000 again */
      const sA = await supplierOf('R-A supplier'), b1 = await billOf('RB1', '2026-10-06', sA); await pay(sA, 22000, '2026-10-08', 'a');
      expect(waitOf(await read(OCT)) === '2000/1', '(a) waiting before the refund ' + waitOf(await read(OCT)) + ', hand 2000/1');
      await noteOn(sA, b1, '2026-10-20', 'a');
      expect(waitOf(await read(OCT)) === '1500/1' && boxOf(await read(OCT), '1B') === 750, '(a) after the refund waiting ' + waitOf(await read(OCT)) + ' 1B ' + boxOf(await read(OCT), '1B') + ', hand 1500/1 and 750');
      await reverse(await entryOfParty(sA, /purchase_return/), 'a');
      const aBack = await read(OCT);
      expect(waitOf(aBack) === '2000/1' && boxOf(aBack, '1B') === 750, '(a) the refund reversed: waiting ' + waitOf(aBack) + ' 1B ' + boxOf(aBack, '1B') + ', hand 2000/1 and 750: the credit comes back');
      /* (b) B2 paid in full 10 Oct, refund 21 Oct (waits 3500 in all, 2 bills), then its PAYMENT reversed: B2 is open and unpaid, it still lacks its invoice (2000 less its refund 500 = 1500 waits, B1 2000): 3500/2; 1B 750; the refund is counted once, so BAS payable = 10000 - 750 = 9250 = the owed figure (a second count would read 9750) */
      const sB = await supplierOf('R-B supplier'), b2 = await billOf('RB2', '2026-10-09', sB); await pay(sB, 22000, '2026-10-10', 'b');
      await noteOn(sB, b2, '2026-10-21', 'b');
      expect(waitOf(await read(OCT)) === '3500/2', '(b) waiting with B2 paid and refunded ' + waitOf(await read(OCT)) + ', hand 3500/2');
      await reverse(await entryOfParty(sB, /payment/), 'b');
      const bOpen = await read(OCT), { withEntity } = require('../db'), Period = require('../lib/books-period');
      const bOwed = await withEntity(rShop.entity, async (handle) => (await Period.gstPayableAt(handle, rShop.entity, { country: 'AU', currency: 'AUD' }, '2026-10-31', null)).payable_minor);
      expect(waitOf(bOpen) === '3500/2' && boxOf(bOpen, '1B') === 750, '(b) bill open again: waiting ' + waitOf(bOpen) + ' 1B ' + boxOf(bOpen, '1B') + ', hand 3500/2 and 750');
      expect(Number(bOpen.payable_minor) === 9250 && Number(bOwed) === 9250, '(b) BAS payable ' + bOpen.payable_minor + ' and owed ' + bOwed + ', hand 9250 each: the refund of an unpaid bill is counted once');
      /* (d) B4 half paid 14 Oct (waits 2000 whole, as Q4), a refund applied to the open half (an allocation): waits 1500; a link row for that same refund written beside it: counted once, still 3500 in all */
      const sD = await supplierOf('R-D supplier'), b4 = await billOf('RB4', '2026-10-13', sD); await pay(sD, 11000, '2026-10-14', 'd');
      expect(waitOf(await read(OCT)) === '5500/3', '(d) waiting with B4 half paid ' + waitOf(await read(OCT)) + ', hand 5500/3 (B1 2000, B2 1500 after its refund, B4 2000)');
      await noteOn(sD, b4, '2026-10-22', 'd');
      const dOnce = await read(OCT);
      expect(waitOf(dOnce) === '5000/3', '(d) after the allocated refund ' + waitOf(dOnce) + ', hand 5000/3');
      const retItem = (await pg.query("SELECT p.ref, p.against_ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND p.party_id = $2 AND e.event_type = 'purchase_return'", [rShop.entity, sD])).rows;
      expect(retItem.length >= 1 && retItem.some((x) => String(x.against_ref) === b4), '(d) the refund is linked to B4 by its allocation: ' + JSON.stringify(retItem) + ' bill ' + b4);
      await pg.query("INSERT INTO books_change_log (entity_id, table_name, row_id, field, old, new) VALUES ($1, 'purchase_return', $2, 'against_bill', NULL, $3)", [rShop.entity, String(retItem[0].ref), b4]); /* the test database only: a stored link beside the allocation (the app writes one only when nothing was open) */
      const dTwice = await read(OCT);
      expect(waitOf(dTwice) === '5000/3' && boxOf(dTwice, '1B') === boxOf(dOnce, '1B') && Number(dTwice.payable_minor) === Number(dOnce.payable_minor), '(d) allocation AND link: waiting ' + waitOf(dTwice) + ' payable ' + dTwice.payable_minor + ' vs ' + dOnce.payable_minor + ', hand unchanged 5000/3: counted once');
      expect(boxOf(dTwice, '1B') === 750, '(d) 1B after the refunds ' + boxOf(dTwice, '1B') + ', hand 750: the half-paid bill without an invoice claims nothing');
      /* (c) B3 paid in full 12 Oct, refunded on 10 Nov: October reads exactly as before (7000/4), November waits 6500/4 and claims nothing (1B 0) */
      const sC = await supplierOf('R-C supplier'), b3 = await billOf('RB3', '2026-10-11', sC); await pay(sC, 22000, '2026-10-12', 'c');
      const octBefore3 = await read(OCT);
      expect(waitOf(octBefore3) === '7000/4', '(c) October before the November refund ' + waitOf(octBefore3) + ', hand 7000/4');
      await noteOn(sC, b3, '2026-11-10', 'c');
      const octAfter3 = await read(OCT), NOV3 = await keyOf('2026-11-15'), nov3 = await read(NOV3);
      expect(waitOf(octAfter3) === waitOf(octBefore3) && boxOf(octAfter3, '1B') === boxOf(octBefore3, '1B') && Number(octAfter3.payable_minor) === Number(octBefore3.payable_minor), '(c) October moved by a November refund: ' + JSON.stringify([waitOf(octBefore3), waitOf(octAfter3), octBefore3.payable_minor, octAfter3.payable_minor]));
      const novLines = (await pg.query("SELECT e.event_type, a.role, e.posting_date::text AS d, l.dr_minor, l.cr_minor FROM journal_line l JOIN journal_entry e ON e.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE e.entity_id = $1 AND e.posting_date >= '2026-11-01' AND e.posting_date <= '2026-11-30' AND a.role IN ('gst_paid', 'gst_collected')", [rShop.entity])).rows;
      expect(waitOf(nov3) === '6500/4' && boxOf(nov3, '1B') === 0, '(c) October 1B ' + boxOf(octAfter3, '1B') + ' November lines ' + JSON.stringify(novLines) + ' November waiting ' + waitOf(nov3) + ' 1B ' + boxOf(nov3, '1B') + ', hand 6500/4 and 0; boxes ' + JSON.stringify((nov3.boxes || []).map((x) => [x.code || x.id, x.amount_minor])) + ' items ' + JSON.stringify(((nov3.credit_waiting || {}).items || []).map((x) => [x.original_period, x.tax_minor])) + ' notes ' + JSON.stringify((nov3.notes || []).map((x) => x.words || x.text || x).slice(0, 4)).slice(0, 700));
      /* one rule when a refund has two link rows: the LATER wins (books-refund-link); the log is insert-only, so a link can never vanish */
      { const Store = require('../lib/books-store'), Link = require('../lib/books-refund-link');
        await pg.query("INSERT INTO books_change_log (entity_id, table_name, row_id, field, old, new) VALUES ($1, 'purchase_return', 'wins-1', 'against_bill', NULL, 'first'), ($1, 'purchase_return', 'wins-1', 'against_bill', NULL, 'second')", [rShop.entity]);
        const won = await withEntity(rShop.entity, (handle) => Link.read(Store, handle, rShop.entity, ['wins-1'], 'purchase_return'));
        expect(won.get('wins-1') === 'second', 'the later link row wins: ' + JSON.stringify([...won]));
        let refused = null; try { await pg.query("DELETE FROM books_change_log WHERE entity_id = $1 AND row_id = 'wins-1'", [rShop.entity]); } catch (err) { refused = err; }
        expect(refused, 'a link row was deleted: the change log must be insert-only'); }
      return '(a) 2000 -> 1500 -> 2000 · (b) open again 3500/2 payable 9250 · (d) 5000/3 once · (c) Oct 7000/4 unchanged, Nov 6500/4';
    });
    await kase('CASH-SWITCH', 'cash for October and November, accrual from 1 December: a bill of the cash stretch (October) and a bill posted in December, neither with a tax invoice: December (the first accrual month) claims nothing; the invoices claim each bill ONCE, in December; November equals its close', async () => {
      const sw = await freshShop(RUN + 'w', 'Cash wait switch', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: sw.token }), 'books on (switch)');
      await pg.query("UPDATE entity_governance SET tax_registration = jsonb_set(tax_registration, '{asked,basis_history}', '[{\"from\":\"2026-07-01\",\"basis\":\"cash\"},{\"from\":\"2026-12-01\",\"basis\":\"accrual\"}]'::jsonb) WHERE entity_id = $1", [sw.entity]);
      const s1 = ok(await j('/api/relationships/suppliers', { method: 'POST', token: sw.token, body: { name: 'Switch supplier ' + RUN } }), 'supplier').b.supplier || {}, sid = s1.supplier_identity_id || s1.supplier_entity_id || s1.party_id || s1.id;
      const put = (event) => Books.postEntry(null, sw.entity, event);
      const read = readerOf(sw.token);
      const sale = async (date, tag) => { const r = await put({ type: 'sale_bill', date, currency: 'AUD', party: null, source_chit_id: chit('00' + (70 + ++n)), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':' + tag }); expect(r && !r.refused && !r.error, tag + ' not posted'); };
      const bill = async (tag, date) => { const r = await put({ type: 'purchase_bill', ref: tag + RUN, date, currency: 'AUD', party: sid, source_chit_id: chit('00' + (70 + ++n)), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':' + tag }); expect(r && !r.refused && !r.error, tag + ' not posted'); return (await pg.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref = $2', [sw.entity, 'chit:' + RUN + ':' + tag])).rows[0].entry_id; };
      await sale('2026-10-05', 'ws1'); const w1 = await bill('SW1', '2026-10-08'); await sale('2026-11-05', 'ws2'); await sale('2026-12-06', 'ws3'); const w2 = await bill('SW2', '2026-12-08');
      const P1 = await keyOf('2026-10-15'), P2 = await keyOf('2026-11-15'), P3 = await keyOf('2026-12-15');
      const oct = await read(P1), nov = await read(P2), dec = await read(P3);
      expect(boxOf(oct, '1B') === 0 && (oct.credit_waiting || {}).tax_minor === 2000, 'October (cash): 1B ' + boxOf(oct, '1B') + ' waiting ' + JSON.stringify(oct.credit_waiting) + ', hand 0 and 2000');
      expect(boxOf(dec, '1A') === 10000 && boxOf(dec, '1B') === 0 && (dec.credit_waiting || {}).tax_minor === 4000 && (dec.credit_waiting || {}).count === 2, 'December (first accrual month): 1A ' + boxOf(dec, '1A') + ' 1B ' + boxOf(dec, '1B') + ' waiting ' + JSON.stringify(dec.credit_waiting) + ', hand 10000, 0, 4000 in 2 (a bill with no tax invoice claims nothing, posted before or after the switch)');
      ok(await j('/api/books/gst/close', { method: 'POST', token: sw.token, body: { period: P1, frequency: 'monthly' } }), 'close October');
      const closedN = ok(await j('/api/books/gst/close', { method: 'POST', token: sw.token, body: { period: P2, frequency: 'monthly' } }), 'close November').b;
      const novClose = totalOf(closedN.payable_minor != null ? closedN.payable_minor : (closedN.out && closedN.out.payable_minor));
      expect(Number(nov.payable_minor) === 10000 && Number(oct.payable_minor) === 10000 && Number(novClose) === Number(oct.payable_minor) + Number(nov.payable_minor), 'November close payable ' + novClose + ' vs the two returns ' + oct.payable_minor + ' + ' + nov.payable_minor + ', hand 10000 + 10000 = 20000 (October is closed and not yet paid, so it is still owed when November closes)');
      ok(await attach(sw.token, w1, 31), 'tax invoice of the October bill'); ok(await attach(sw.token, w2, 32), 'tax invoice of the December bill');
      const octAfter = await read(P1), novAfter = await read(P2), decAfter = await read(P3);
      expect(boxOf(octAfter, '1B') === 0 && boxOf(novAfter, '1B') === 0 && Number(novAfter.payable_minor) === 10000, 'a closed month moved: Oct 1B ' + boxOf(octAfter, '1B') + ' Nov 1B ' + boxOf(novAfter, '1B') + ' payable ' + novAfter.payable_minor);
      const claimedAll = boxOf(octAfter, '1B') + boxOf(novAfter, '1B') + boxOf(decAfter, '1B');
      expect(boxOf(decAfter, '1B') === 4000 && claimedAll === 4000 && !(decAfter.credit_waiting && decAfter.credit_waiting.tax_minor), 'December 1B ' + boxOf(decAfter, '1B') + ' (hand 4000), claimed over time ' + claimedAll + ' (hand 4000 = once per bill), waiting ' + JSON.stringify(decAfter.credit_waiting));
      return 'Oct 0 · Nov 0 (close = return 10000) · Dec before 0 (waiting 4000/2), after 4000 · total 4000 once';
    });
    await kase('CASH-RETURN-CLAIMED', 'cash: a bill paid in full WITH its tax invoice is claimed (1B 2000); a refund of GST 5.00 on it in the same month: 1B 1500, BAS payable = close = owed = 8500', async () => {
      const cs = await freshShop(RUN + 'k', 'Cash wait claimed', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: cs.token }), 'books on (claimed)');
      const s1 = ok(await j('/api/relationships/suppliers', { method: 'POST', token: cs.token, body: { name: 'Claimed supplier ' + RUN } }), 'supplier').b.supplier || {}, sid = s1.supplier_identity_id || s1.supplier_entity_id || s1.party_id || s1.id;
      const put = (event) => Books.postEntry(null, cs.entity, event);
      { const r = await put({ type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0081'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':ks' }); expect(r && !r.refused && !r.error, 'sale not posted'); }
      const b = await put({ type: 'purchase_bill', ref: 'K1' + RUN, date: '2026-10-06', currency: 'AUD', party: sid, source_chit_id: chit('0082'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':k1' }); expect(b && !b.refused && !b.error, 'K1 not posted');
      ok(await j('/api/books/payments', { method: 'POST', token: cs.token, body: { party_id: sid, direction: 'out', amount_minor: 22000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-08', client_ref: RUN + 'kpay', acknowledge: true } }), 'K1 paid in full');
      const k1 = (await pg.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref = $2', [cs.entity, 'chit:' + RUN + ':k1'])).rows[0].entry_id;
      ok(await attach(cs.token, k1, 41), 'K1 tax invoice');
      const read = readerOf(cs.token), before = await read(OCT);
      expect(boxOf(before, '1B') === 2000 && Number(before.payable_minor) === 8000, 'before the refund 1B ' + boxOf(before, '1B') + ' payable ' + before.payable_minor + ', hand 2000 and 8000');
      const kRef = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [cs.entity, 'chit:' + RUN + ':k1', 'bill'])).rows[0].ref;
      ok(await j('/api/books/events', { method: 'POST', token: cs.token, body: { event: { kind: 'debit_note', date: '2026-10-20', supplier: sid, supplier_gstin: '98765432122', against_ref: String(kRef), reason: 'rate', client_ref: RUN + '-kdn', lines: [{ name: 'Refund', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'refund on the claimed bill');
      const after = await read(OCT), { withEntity } = require('../db'), Period = require('../lib/books-period');
      const owed = await withEntity(cs.entity, async (handle) => (await Period.gstPayableAt(handle, cs.entity, { country: 'AU', currency: 'AUD' }, '2026-10-31', null)).payable_minor);
      const closed = ok(await j('/api/books/gst/close', { method: 'POST', token: cs.token, body: { period: OCT, frequency: 'monthly' } }), 'close October (claimed)').b;
      const closePay = totalOf(closed.payable_minor != null ? closed.payable_minor : (closed.out && closed.out.payable_minor));
      console.log('       claimed bill refunded: 1B ' + boxOf(after, '1B') + ' BAS payable ' + after.payable_minor + ' close ' + closePay + ' owed ' + owed + ' waiting ' + JSON.stringify(after.credit_waiting));
      expect(boxOf(after, '1B') === 1500, '1B after the refund ' + boxOf(after, '1B') + ', hand 1500 (2000 claimed less the 500 handed back)');
      expect(Number(after.payable_minor) === 8500 && closePay === 8500 && Number(owed) === 8500, 'BAS / close / owed: ' + JSON.stringify([after.payable_minor, closePay, owed]) + ', hand 8500 each');
      return '1B 1500, payable 8500 on all three';
    });
    await kase('CASH-LATER-REFUND', 'cash, the bill HAS its tax invoice: paid and claimed in October (1B 2000); a refund of GST 5.00 dated 10 November: October unchanged, November 1B -500 (the credit handed back is taken off in the month of the refund)', async () => {
      const ls = await freshShop(RUN + 'm', 'Cash wait later', AU);
      ok(await j('/api/books/enable', { method: 'POST', token: ls.token }), 'books on (later)');
      const s1 = ok(await j('/api/relationships/suppliers', { method: 'POST', token: ls.token, body: { name: 'Later supplier ' + RUN } }), 'supplier').b.supplier || {}, sid = s1.supplier_identity_id || s1.supplier_entity_id || s1.party_id || s1.id;
      const put = (event) => Books.postEntry(null, ls.entity, event);
      { const r = await put({ type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0091'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':ms' }); expect(r && !r.refused && !r.error, 'sale not posted'); }
      const b = await put({ type: 'purchase_bill', ref: 'M1' + RUN, date: '2026-10-06', currency: 'AUD', party: sid, source_chit_id: chit('0092'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':m1' }); expect(b && !b.refused && !b.error, 'M1 not posted');
      ok(await j('/api/books/payments', { method: 'POST', token: ls.token, body: { party_id: sid, direction: 'out', amount_minor: 22000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-08', client_ref: RUN + 'mpay', acknowledge: true } }), 'M1 paid in full');
      const m1 = (await pg.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref = $2', [ls.entity, 'chit:' + RUN + ':m1'])).rows[0].entry_id;
      ok(await attach(ls.token, m1, 43), 'M1 tax invoice');
      const read = readerOf(ls.token), octBefore = await read(OCT);
      expect(boxOf(octBefore, '1B') === 2000, 'October before 1B ' + boxOf(octBefore, '1B') + ', hand 2000');
      const mRef = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [ls.entity, 'chit:' + RUN + ':m1', 'bill'])).rows[0].ref;
      ok(await j('/api/books/events', { method: 'POST', token: ls.token, body: { event: { kind: 'debit_note', date: '2026-11-10', supplier: sid, supplier_gstin: '98765432122', against_ref: String(mRef), reason: 'rate', client_ref: RUN + '-mdn', lines: [{ name: 'Refund', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'refund in November');
      const octAfter = await read(OCT), novKey = await keyOf('2026-11-15'), nov = await read(novKey);
      expect(boxOf(octAfter, '1B') === 2000 && Number(octAfter.payable_minor) === Number(octBefore.payable_minor), 'October moved: ' + JSON.stringify([boxOf(octAfter, '1B'), octAfter.payable_minor, octBefore.payable_minor]));
      expect(boxOf(nov, '1B') === -500, 'November 1B ' + boxOf(nov, '1B') + ' (boxes ' + JSON.stringify((nov.boxes || []).map((x) => [x.code || x.id, x.amount_minor])) + '), hand -500');
      return 'October 2000 unchanged, November 1B ' + boxOf(nov, '1B');
    });
    /* shared by the cap, the unlinked note and the basis-way-back cases: a fresh shop, its helpers */
    const newShop = async (tag, label, setup) => {
      const shopX = await freshShop(RUN + tag, label, setup || AU);
      ok(await j('/api/books/enable', { method: 'POST', token: shopX.token }), 'books on (' + tag + ')');
      const supplierX = async (name) => { const r = ok(await j('/api/relationships/suppliers', { method: 'POST', token: shopX.token, body: { name: name + ' ' + RUN + tag } }), name).b.supplier || {}; return r.supplier_identity_id || r.supplier_entity_id || r.party_id || r.id; };
      const putX = (event) => Books.postEntry(null, shopX.entity, event);
      const saleX = async (date, key) => { const r = await putX({ type: 'sale_bill', date, currency: 'AUD', party: null, source_chit_id: chit('00' + (30 + ++n)), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + tag + key }); expect(r && !r.refused && !r.error, 'sale ' + key + ' not posted'); };
      const billX = async (key, date, party) => { const r = await putX({ type: 'purchase_bill', ref: key + RUN + tag, date, currency: 'AUD', party, source_chit_id: chit('00' + (30 + ++n)), by_rate: [{ rate: 10, taxable: 600, gst: 60 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + tag + key }); expect(r && !r.refused && !r.error, key + ' not posted'); const row = (await pg.query('SELECT e.entry_id, p.ref FROM journal_entry e JOIN party_item p ON p.entry_id = e.entry_id AND p.ref = p.against_ref AND p.ref_kind = $3 WHERE e.entity_id = $1 AND e.source_ref = $2', [shopX.entity, 'chit:' + RUN + tag + key, 'bill'])).rows[0]; return { entry: row.entry_id, ref: String(row.ref) }; };
      const payX = async (party, minor, day, key) => ok(await j('/api/books/payments', { method: 'POST', token: shopX.token, body: { party_id: party, direction: 'out', amount_minor: minor, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: day, client_ref: RUN + tag + 'p' + key, acknowledge: true } }), 'payment ' + key);
      const noteX = async (party, billRef, day, key, price) => ok(await j('/api/books/events', { method: 'POST', token: shopX.token, body: { event: { kind: 'debit_note', date: day, supplier: party, supplier_gstin: '98765432122', against_ref: billRef, reason: 'rate', client_ref: RUN + tag + 'n' + key, lines: [{ name: 'Refund', qty: 1, unit_price: price, gst_rate: 10 }] } } }), 'debit note ' + key);
      return { shopX, supplierX, putX, saleX, billX, payX, noteX, read: readerOf(shopX.token) };
    };
    await kase('CASH-RETURN-CAP', 'cash, a waiting bill of GST 60.00 paid in full: returns of 40 + 40 + 40 leave 1B -60.00 (120 handed back less 60 bought), one return of 80 leaves -20.00, and the same three returns over two months split the cap: October 0, November -60.00', async () => {
      const a = await newShop('c1', 'Cash cap 1');
      const sA = await a.supplierX('Cap supplier'), bA = await a.billX('CB1', '2026-10-06', sA); await a.payX(sA, 66000, '2026-10-08', 'a');
      for (const [i, day] of ['2026-10-10', '2026-10-11', '2026-10-12'].entries()) await a.noteX(sA, bA.ref, day, 'a' + i, 400);
      const one = await a.read(OCT);
      expect(boxOf(one, '1B') === -6000, 'three returns of 40.00 on a 60.00 bill: 1B ' + boxOf(one, '1B') + ', hand -6000 (120.00 handed back less 60.00 bought)');
      expect(!((one.credit_waiting || {}).tax_minor), 'waiting after the bill is fully returned ' + JSON.stringify(one.credit_waiting) + ', hand none');
      const b = await newShop('c2', 'Cash cap 2');
      const sB = await b.supplierX('Cap supplier'), bB = await b.billX('CB2', '2026-10-06', sB); await b.payX(sB, 66000, '2026-10-08', 'b');
      await b.noteX(sB, bB.ref, '2026-10-12', 'b0', 800);
      const big = await b.read(OCT);
      expect(boxOf(big, '1B') === -2000, 'one return of 80.00 on a 60.00 bill: 1B ' + boxOf(big, '1B') + ', hand -2000 (80.00 handed back less 60.00 bought)');
      const c = await newShop('c3', 'Cash cap 3');
      const sC = await c.supplierX('Cap supplier'), bC = await c.billX('CB3', '2026-10-06', sC); await c.payX(sC, 66000, '2026-10-08', 'c');
      await c.noteX(sC, bC.ref, '2026-10-12', 'c0', 400);
      const octFirst = await c.read(OCT);
      await c.noteX(sC, bC.ref, '2026-11-10', 'c1', 400); await c.noteX(sC, bC.ref, '2026-11-11', 'c2', 400);
      const octLater = await c.read(OCT), novKey = await keyOf('2026-11-15'), novRead = await c.read(novKey);
      expect(boxOf(octFirst, '1B') === 0 && boxOf(octLater, '1B') === 0 && Number(octLater.payable_minor) === Number(octFirst.payable_minor), 'October 1B ' + boxOf(octFirst, '1B') + ' then ' + boxOf(octLater, '1B') + ' after the November returns, hand 0 and 0');
      expect(boxOf(novRead, '1B') === -6000, 'November 1B ' + boxOf(novRead, '1B') + ', hand -6000 (the second return of 40.00 takes the last 20.00 of the bill and splits: its other 20.00 and the third 40.00 stay)');
      return 'three of 40 on 60 -> -6000 · one of 80 -> -2000 · over two months Oct 0, Nov -6000';
    });
    await kase('CASH-RETURN-ORDER', 'cash, a waiting bill of GST 60.00 paid in full; a return of 40.00 dated 10 November is entered FIRST, then one dated 12 October is entered later (late but dated early), then one of 40.00 dated 11 November: the cap walks by posting date, so October 1B 0 (its 40.00 is taken off the bill), November -60.00 (20.00 + 40.00 left after the cap), whatever order they were typed in', async () => {
      const o = await newShop('o1', 'Cash cap order');
      const sO = await o.supplierX('Order supplier'), bO = await o.billX('OB1', '2026-10-06', sO); await o.payX(sO, 66000, '2026-10-08', 'o');
      await o.noteX(sO, bO.ref, '2026-11-10', 'o0', 400);
      await o.noteX(sO, bO.ref, '2026-10-12', 'o1', 400);
      await o.noteX(sO, bO.ref, '2026-11-11', 'o2', 400);
      const oct = await o.read(OCT), nov = await o.read(await keyOf('2026-11-15'));
      expect(boxOf(oct, '1B') === 0, 'October 1B ' + boxOf(oct, '1B') + ', hand 0 (the 12 October return is the first by date and takes 40.00 of the bill)');
      expect(boxOf(nov, '1B') === -6000, 'November 1B ' + boxOf(nov, '1B') + ', hand -6000 (10 Nov takes the last 20.00 of the bill, its other 20.00 and the 40.00 of 11 Nov stay)');
      return 'typed Nov, Oct, Nov: Oct 0 · Nov -6000';
    });
    await kase('CASH-PREPAID-BEFORE-SWITCH', 'accrual until 30 November, cash from 1 December; a bill of GST 60.00 dated 5 December WITH its tax invoice, prepaid on 20 November: the engine counts it on its first payment day (20 November, before the cash stretch), so it is claimed once, in November on accrual (1B 6000), December 0, and never held back by the cash reading', async () => {
      const q = await newShop('q1', 'Cash prepaid', Object.assign({}, AU, { particulars: { period: 'monthly' } }));
      await pg.query("UPDATE entity_governance SET tax_registration = jsonb_set(tax_registration, '{asked,basis_history}', '[{\"from\":\"2026-07-01\",\"basis\":\"accrual\"},{\"from\":\"2026-12-01\",\"basis\":\"cash\"}]'::jsonb) WHERE entity_id = $1", [q.shopX.entity]);
      const sQ = await q.supplierX('Prepaid supplier'), bQ = await q.billX('PP1', '2026-12-05', sQ);
      ok(await attach(q.shopX.token, bQ.entry, 59), 'tax invoice at once'); await q.payX(sQ, 66000, '2026-11-20', 'q');
      const dec = await q.read(await keyOf('2026-11-15')), jan = await q.read(await keyOf('2026-12-15'));
      expect(boxOf(dec, '1B') === 6000 && boxOf(jan, '1B') === 0, 'November 1B ' + boxOf(dec, '1B') + ', December ' + boxOf(jan, '1B') + '; hand 6000 and 0 (claimed once, on the day the engine counts it)');
      expect(!((jan.credit_waiting || {}).tax_minor) && !((dec.credit_waiting || {}).tax_minor), 'nothing waits: ' + JSON.stringify(jan.credit_waiting));
      return 'Nov 6000 · Dec 0 · nothing waiting';
    });
    await kase('CASH-UNLINKED-NOTE', 'a refund on account that names no bill (an older note: its link row gone), a supplier with a waiting purchase: the BAS says so in one plain line with the count and the amount, and does not guess a bill', async () => {
      const u = await newShop('u1', 'Cash unlinked');
      const sU = await u.supplierX('Unlinked supplier'), bU = await u.billX('UB1', '2026-10-06', sU); await u.payX(sU, 66000, '2026-10-08', 'u');
      await u.noteX(sU, bU.ref, '2026-10-12', 'u0', 200);
      const linked = await u.read(OCT);
      expect(!(linked.credit_waiting.unlinked_refunds || {}).count && !(linked.notes || []).some((x) => /names no bill/.test(String(x))), 'a linked refund must not raise the line: ' + JSON.stringify(linked.credit_waiting.unlinked_refunds));
      await pg.query('BEGIN'); await pg.query('SET LOCAL session_replication_role = replica');
      const gone = await pg.query("DELETE FROM books_change_log WHERE entity_id = $1 AND table_name = 'purchase_return' AND field = 'against_bill'", [u.shopX.entity]); await pg.query('COMMIT');
      expect(gone.rowCount === 1, 'the link row was not found: ' + gone.rowCount);
      const open = await u.read(OCT), line = (open.notes || []).map(String).find((x) => /names no bill/.test(x));
      expect((open.credit_waiting.unlinked_refunds || {}).count === 1 && open.credit_waiting.unlinked_refunds.tax_minor === 2000, 'unlinked_refunds ' + JSON.stringify(open.credit_waiting.unlinked_refunds) + ', hand 1 of 2000');
      expect(line && /1 refund of A\$20\.00 from a supplier with a waiting purchase names no bill/.test(line), 'the line: ' + line);
      return 'linked: no line; unlinked: ' + line;
    });
    await kase('CASH-SWITCH-PART', 'cash October and November, accrual from 1 December; B1 part paid in October, its invoice only after both months are closed; B2 part paid in October WITH its invoice: October 1B 3000 (B2 half of GST 60.00), November 0, December 1B 9000 (B1 whole 6000 + B2 rest 3000): each cent claimed once, 12000 over time', async () => {
      const w = await newShop('w1', 'Cash switch part');
      await pg.query("UPDATE entity_governance SET tax_registration = jsonb_set(tax_registration, '{asked,basis_history}', '[{\"from\":\"2026-07-01\",\"basis\":\"cash\"},{\"from\":\"2026-12-01\",\"basis\":\"accrual\"}]'::jsonb) WHERE entity_id = $1", [w.shopX.entity]);
      const sW = await w.supplierX('Switch part supplier one'), sW2 = await w.supplierX('Switch part supplier two');
      await w.saleX('2026-10-05', 's1'); await w.saleX('2026-11-05', 's2');
      const b1 = await w.billX('SP1', '2026-10-06', sW), b2 = await w.billX('SP2', '2026-10-07', sW2);
      ok(await attach(w.shopX.token, b2.entry, 55), 'B2 tax invoice before the closes');
      await w.payX(sW, 33000, '2026-10-10', 'w'); await w.payX(sW2, 33000, '2026-10-10', 'w2'); /* each bill of 660.00 is half paid */
      const P1 = await keyOf('2026-10-15'), P2 = await keyOf('2026-11-15'), P3 = await keyOf('2026-12-15');
      const oct = await w.read(P1);
      ok(await j('/api/books/gst/close', { method: 'POST', token: w.shopX.token, body: { period: P1, frequency: 'monthly' } }), 'close October');
      ok(await j('/api/books/gst/close', { method: 'POST', token: w.shopX.token, body: { period: P2, frequency: 'monthly' } }), 'close November');
      ok(await attach(w.shopX.token, b1.entry, 56), 'B1 tax invoice after both closes');
      const octA = await w.read(P1), novA = await w.read(P2), decA = await w.read(P3);
      expect(boxOf(oct, '1B') === 3000 && boxOf(octA, '1B') === 3000 && boxOf(novA, '1B') === 0, 'October 1B ' + boxOf(oct, '1B') + ' then ' + boxOf(octA, '1B') + ', November ' + boxOf(novA, '1B') + '; hand 3000, 3000, 0 (B2 half paid with its invoice: half of GST 60.00)');
      const total = boxOf(octA, '1B') + boxOf(novA, '1B') + boxOf(decA, '1B');
      expect(boxOf(decA, '1B') === 9000 && total === 12000, 'December 1B ' + boxOf(decA, '1B') + ' (hand 9000), over time ' + total + ' (hand 12000, once each)');
      return 'Oct 3000 · Nov 0 · Dec 9000 · total 12000';
    });
    await kase('CASH-BACK-TO-CASH', 'accrual until 30 November, cash from 1 December: B1 posted in October WITH its invoice, B2 without; both paid in December; B2 gets its invoice in December. B1 claimed once (October, never again at the payment), B2 once (December)', async () => {
      const z = await newShop('z1', 'Cash back', Object.assign({}, AU, { particulars: { period: 'monthly' } }));
      await pg.query("UPDATE entity_governance SET tax_registration = jsonb_set(tax_registration, '{asked,basis_history}', '[{\"from\":\"2026-07-01\",\"basis\":\"accrual\"},{\"from\":\"2026-12-01\",\"basis\":\"cash\"}]'::jsonb) WHERE entity_id = $1", [z.shopX.entity]);
      const sZ = await z.supplierX('Back supplier');
      await z.saleX('2026-10-05', 's1');
      const b1 = await z.billX('BK1', '2026-10-06', sZ), b2 = await z.billX('BK2', '2026-10-07', sZ);
      ok(await attach(z.shopX.token, b1.entry, 57), 'B1 tax invoice at once');
      const P1 = await keyOf('2026-10-15'), P2 = await keyOf('2026-11-15'), P3 = await keyOf('2026-12-15');
      const oct = await z.read(P1);
      expect(boxOf(oct, '1B') === 6000 && (oct.credit_waiting || {}).tax_minor === 6000, 'October (accrual): 1B ' + boxOf(oct, '1B') + ' waiting ' + JSON.stringify(oct.credit_waiting) + ', hand 6000 and 6000 (B1 claimed, B2 waits)');
      ok(await j('/api/books/gst/close', { method: 'POST', token: z.shopX.token, body: { period: P1, frequency: 'monthly' } }), 'close October');
      ok(await j('/api/books/gst/close', { method: 'POST', token: z.shopX.token, body: { period: P2, frequency: 'monthly' } }), 'close November');
      await z.payX(sZ, 132000, '2026-12-03', 'z');
      const decBefore = await z.read(P3);
      expect(boxOf(decBefore, '1B') === 0, 'December before B2 has its invoice: 1B ' + boxOf(decBefore, '1B') + ', hand 0 (B1 was claimed in October, B2 waits)');
      ok(await attach(z.shopX.token, b2.entry, 58), 'B2 tax invoice in December');
      const decAfter = await z.read(P3), octAfter = await z.read(P1);
      expect(boxOf(octAfter, '1B') === 6000, 'October moved: ' + boxOf(octAfter, '1B'));
      expect(boxOf(decAfter, '1B') === 6000, 'December 1B ' + boxOf(decAfter, '1B') + ' after B2 got its invoice, hand 6000 (B2 once; B1 not again)');
      return 'Oct 6000 · Dec before 0, after 6000';
    });
    await kase('CASH-10', 'the same entries on an ACCRUAL shop read exactly as before: 1A 10000, 1B 1750, waiting 5000 in 2 entries, payable 8250', async () => {
      const acc = await freshShop(RUN + 'a', 'Accrual wait', Object.assign({}, AU, { particulars: { period: 'monthly' } }));
      ok(await j('/api/books/enable', { method: 'POST', token: acc.token }), 'books on (accrual)');
      const s = ok(await j('/api/relationships/suppliers', { method: 'POST', token: acc.token, body: { name: 'Accrual supplier ' + RUN } }), 'supplier').b.supplier || {};
      const sid = s.supplier_identity_id || s.supplier_entity_id || s.party_id || s.id;
      const put = (event) => Books.postEntry(null, acc.entity, event);
      const typedA = (date, tag, price) => j('/api/books/events', { method: 'POST', token: acc.token, body: { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: ref(), narration: 'Accrual ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: false, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } } });
      { const r = await put({ type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit('0031'), by_rate: [{ rate: 10, taxable: 1000, gst: 100 }], paid: { cash: 1100 }, round_off: 0, source_ref: 'bill:' + RUN + ':as' }); expect(r && !r.refused && !r.error, 'sale not posted'); }
      ok(await typedA('2026-10-12', 'C1', 300), 'C1');
      { const r = await put({ type: 'purchase_bill', ref: 'A' + RUN, date: '2026-10-14', currency: 'AUD', party: sid, source_chit_id: chit('0032'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':ac2' }); expect(r && !r.refused && !r.error, 'C2 unpaid not posted'); }
      const c5a = ok(await typedA('2026-10-16', 'C5', 100), 'C5').b;
      ok(await attach(acc.token, c5a.entry_id, 91), 'C5 invoice');
      ok(await typedA('2026-10-17', 'C7', 75), 'C7');
      const got = await readerOf(acc.token)(OCT);
      expect(Number(got.payable_minor) === 8250 && boxOf(got, '1A') === 10000 && boxOf(got, '1B') === 1750 && (got.credit_waiting || {}).tax_minor === 5000 && (got.credit_waiting || {}).count === 2, 'accrual October: ' + JSON.stringify([boxOf(got, '1A'), boxOf(got, '1B'), got.payable_minor, got.credit_waiting && got.credit_waiting.tax_minor]));
      const { withEntity } = require('../db'), Period = require('../lib/books-period');
      const owed = await withEntity(acc.entity, async (handle) => (await Period.gstPayableAt(handle, acc.entity, { country: 'AU', currency: 'AUD' }, '2026-10-31', null)).payable_minor);
      expect(Number(owed) === 8250, 'accrual owed (gstPayableAt) ' + owed + ', hand 8250: equal to the BAS (develop reads the plain ledger balance, 3250)');
      const c2Ref = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [acc.entity, 'chit:' + RUN + ':ac2', 'bill'])).rows[0].ref;
      ok(await j('/api/books/events', { method: 'POST', token: acc.token, body: { event: { kind: 'debit_note', date: '2026-10-20', supplier: sid, supplier_gstin: '98765432122', against_ref: String(c2Ref), reason: 'rate', client_ref: RUN + '-adn', lines: [{ name: 'Price agreed lower', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'debit note against the waiting bill (accrual)');
      const refunded = await readerOf(acc.token)(OCT);
      expect(boxOf(refunded, '1B') === 1750 && (refunded.credit_waiting || {}).tax_minor === 4500, 'accrual after the refund of a waiting purchase: 1B ' + boxOf(refunded, '1B') + ' waiting ' + JSON.stringify(refunded.credit_waiting && refunded.credit_waiting.tax_minor) + ', hand 1750 and 4500 (accrual, develop and branch alike)');
      { const c3 = await put({ type: 'purchase_bill', ref: 'A3' + RUN, date: '2026-11-03', currency: 'AUD', party: sid, source_chit_id: chit('0033'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: {}, round_off: 0, source_ref: 'chit:' + RUN + ':ac3' }); expect(c3 && !c3.refused && !c3.error, 'C3 not posted');
        ok(await j('/api/books/payments', { method: 'POST', token: acc.token, body: { party_id: sid, direction: 'out', amount_minor: 22000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-11-04', client_ref: RUN + 'a3pay', acknowledge: true } }), 'C3 paid');
        const c3Ref = (await pg.query('SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref = p.against_ref AND p.ref_kind = $3', [acc.entity, 'chit:' + RUN + ':ac3', 'bill'])).rows[0].ref;
        const NOVA = await keyOf('2026-11-15'), a3Read = await readerOf(acc.token)(NOVA), a3Before = boxOf(a3Read, '1B'), a3Waiting = (a3Read.credit_waiting || {}).tax_minor;
        ok(await j('/api/books/events', { method: 'POST', token: acc.token, body: { event: { kind: 'debit_note', date: '2026-11-10', supplier: sid, supplier_gstin: '98765432122', against_ref: String(c3Ref), reason: 'rate', client_ref: RUN + '-adn3', lines: [{ name: 'Refund', qty: 1, unit_price: 50, gst_rate: 10 }] } } }), 'refund of the PAID waiting bill C3 (accrual)');
        const a3After = await readerOf(acc.token)(NOVA);
        expect(a3Before === 0 && boxOf(a3After, '1B') === 0, 'accrual November 1B before ' + a3Before + ' after ' + boxOf(a3After, '1B') + ', hand 0 and 0 (the October refund of C2 is not taken off in November; C3 waits)');
        expect(boxOf(a3After, '1B') === a3Before && (a3After.credit_waiting || {}).tax_minor === a3Waiting - 500, 'refund of a bill PAID in full that waits (accrual): 1B ' + a3Before + ' -> ' + boxOf(a3After, '1B') + ', waiting ' + a3Waiting + ' -> ' + (a3After.credit_waiting || {}).tax_minor + '; hand: 1B unchanged, waiting down by 500'); }
      return 'accrual 1A 10000 1B 1750 waiting 5000 payable 8250 owed ' + owed + '; after a refund of a waiting bill 1B ' + boxOf(refunded, '1B') + ' waiting ' + refunded.credit_waiting.tax_minor;
    });
  } finally { await pg.end(); }
  finish('books-cash-credit-wait');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
