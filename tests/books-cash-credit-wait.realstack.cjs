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
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash' } };
let n = 0;
const ref = () => RUN + '-' + ++n;
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
const PNG = (seed) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, seed)]);
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 400);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const typed = (token, date, tag, price) => j('/api/books/events', { method: 'POST', token, body: { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: ref(), narration: 'Cash wait ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: false, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } } });
const attach = (token, entry, seed) => j('/api/attachments', { method: 'POST', token, body: { entry_id: entry, name: 'tax-invoice.png', mime: 'image/png', data_base64: PNG(seed).toString('base64') } });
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
    const keyOf = async (day) => { const found = ((await table(day)).periods || []).find((p) => p.start <= day && day <= p.end); expect(found && found.period, 'no monthly period holds ' + day); return found.period; };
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
      const { withEntity } = require('../db'), StillOwed = require('../lib/books-still-owed');
      const shopRow = { country: 'AU', currency: 'AUD' }, pack = Books.packOf(shopRow, '2026-10-01');
      const still = await withEntity(shop.entity, (handle) => StillOwed.gstStillToPay(handle, shop.entity, shopRow, pack, { fy: '2026-27', period: 4, start: '2026-10-01', end: '2026-10-31' }, shopDayAt(0, ZONE)));
      expect(Number(still) === Number(octBefore.payable_minor) && Number(still) === 8250, 'still-to-pay ' + still + ' vs return ' + octBefore.payable_minor + ', hand 8250');
      return 'return ' + octBefore.payable_minor + ' = still-to-pay ' + still;
    });
    await kase('CASH-8', 'closing October: the close says payable 8250, the same as the return (two carried totals), and the credit-waiting claims are stored', async () => {
      const closed = ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: OCT, frequency: 'monthly' } }), 'close October').b;
      const payable = closed.payable_minor != null ? closed.payable_minor : (closed.out && closed.out.payable_minor);
      expect(Number(payable) === Number(octBefore.payable_minor), 'close payable ' + payable + ' vs return ' + octBefore.payable_minor + ' (develop: the close sets off 6750 of input)');
      return 'close payable ' + payable + ' = return ' + octBefore.payable_minor;
    });
    await kase('CASH-6', 'the tax invoice of C1 arrives after October is closed: October reads exactly as before; the period holding today claims it (1B 3000), the waiting credit falls to 2000', async () => {
      ok(await attach(shop.token, c1.entry_id, 61), 'C1 tax invoice attached after the close');
      const octAfter = await bas(OCT);
      expect(boxOf(octAfter, '1A') === boxOf(octBefore, '1A') && boxOf(octAfter, '1B') === boxOf(octBefore, '1B') && Number(octAfter.payable_minor) === Number(octBefore.payable_minor), 'October moved: ' + JSON.stringify([boxOf(octBefore, '1B'), boxOf(octAfter, '1B'), octBefore.payable_minor, octAfter.payable_minor]));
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
  } finally { await pg.end(); }
  finish('books-cash-credit-wait');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
