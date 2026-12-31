'use strict';
/**
 * tests/bas-cash-note-close.realstack.cjs - on the cash basis, a document with a credit note reads the SAME in the BAS, in "still to pay" and in the close (both sides); a note's GST-free line leaves G11 with its bill.
 * Each case is a fresh AU shop, cash basis, monthly, October 2026. HAND FIGURES (written before the run):
 *  NOTE-P  sale 330.00 paid (1A 30.00) · bill A 110.00 half paid, debit note 55.00 · bill B 110.00 paid, both invoices held. A is held: 1B 10.00 (B only) · payable 20.00 = still to pay = close.
 *  NOTE-PAID  sale 330.00 paid · bill C 110.00 paid in full, THEN debit note 55.00 (on account), invoice held. C is not held: 1B 10.00 - 5.00 = 5.00 · payable 25.00 = still to pay = close.
 *  NOTE-S  sale S 110.00 half paid, credit note 55.00 · sale T 110.00 paid. S is held: 1A 10.00 (T only) · payable 10.00 = still to pay = close.
 *  NOTE-G11  bill 110.00 taxed + 50.00 GST-free, no tax invoice, half paid; debit note 55.00 taxed + 20.00 GST-free. The bill waits, the note leaves with it: G11 0.00, 1B 0.00.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/bas-cash-note-close.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const Books = require('../lib/books');

const RUN = 'nc' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'monthly' } };
const books = (token, path, body) => j('/api/books' + path, body === undefined ? { token } : { method: 'POST', token, body });
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => String(b.code) === code); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : 0; };
const totalOf = (x) => (x && typeof x === 'object' ? Object.values(x).reduce((sum, v) => sum + Number(v || 0), 0) : Number(x));
const line = (price, rate) => ({ name: 'Goods ' + price, qty: 1, unit_price: price, gst_rate: rate });
let n = 0;
const ref = () => RUN + ':' + ++n;
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;

(async () => {
  console.log('\n== a noted document on the cash basis: BAS = still to pay = close - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const open = async (tag) => {
      const shop = await freshShop(RUN + tag, 'Cash note ' + tag, AU);
      ok(await books(shop.token, '/enable', {}), 'books on');
      await pg.query("UPDATE books_setting SET enabled_at = '2026-10-01T00:00:00Z' WHERE entity_id = $1", [shop.entity]);
      const party = async (kind, name) => { const made = ok(await j('/api/relationships/' + kind, { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), name).b[kind === 'suppliers' ? 'supplier' : 'customer'] || {}; return made.supplier_identity_id || made.customer_identity_id || made.supplier_entity_id || made.party_id || made.id; };
      return { shop, party };
    };
    const post = async (one, event, what) => ok(await books(one.shop.token, '/events', Object.assign({ client_ref: ref() }, event)), what);
    const cashSale = async (one, taxable, gst, tag) => { /* postEntry takes whole money, not minor units */ const r = await Books.postEntry(null, one.shop.entity, { type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party: null, source_chit_id: chit(tag), by_rate: [{ rate: 10, taxable, gst }], paid: { cash: taxable + gst }, round_off: 0, source_ref: 'bill:' + RUN + ':' + tag }); expect(r && !r.refused && !r.error, 'sale not posted'); };
    const pay = async (one, party, direction, minor, day) => ok(await j('/api/books/payments', { method: 'POST', token: one.shop.token, body: { party_id: party, direction, amount_minor: minor, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: day, client_ref: ref(), acknowledge: true } }), 'paid ' + minor);
    const bill = async (one, supplier, lines, docNo) => { await post(one, { kind: 'supplier_bill', supplier, class: 'repairs', doc_no: docNo, date: '2026-10-06', price_includes_tax: true, supplier_gstin: '12345679016', lines }, 'bill ' + docNo); };
    const held = async (one) => ok(await books(one.shop.token, '/tax-invoice/confirm', { all: true, from: '2026-10-01', to: '2026-10-31' }), 'tax invoices held');
    const debitNote = async (one, supplier, day, lines) => {
      const item = (await pg.query("SELECT ref FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref_kind = 'bill' AND ref = against_ref", [one.shop.entity, supplier])).rows[0];
      await post(one, { kind: 'debit_note', supplier, against_ref: item.ref, date: day, price_includes_tax: true, supplier_gstin: '12345679016', lines }, 'debit note');
    };
    const read = async (one, more) => {
      const table = ok(await books(one.shop.token, '/returns?frequency=monthly&on=2026-10-15'), 'periods').b;
      const period = (table.periods || []).find((p) => p.start <= '2026-10-15' && '2026-10-15' <= p.end);
      return ok(await books(one.shop.token, '/returns?frequency=monthly&period=' + encodeURIComponent(period.period) + (more || '')), 'BAS').b;
    };
    /* the three figures of one quarter: the BAS payable, "still to pay" at the last day, what the close sets off */
    const three = async (one, hand) => {
      const answer = await read(one), Period = require('../lib/books-period'), { withEntity } = require('../db');
      const owed = await withEntity(one.shop.entity, async (handle) => (await Period.gstPayableAt(handle, one.shop.entity, { country: 'AU', currency: 'AUD' }, '2026-10-31', null)).payable_minor);
      const table = ok(await books(one.shop.token, '/returns?frequency=monthly&on=2026-10-15'), 'periods').b;
      const key = (table.periods || []).find((p) => p.start <= '2026-10-15' && '2026-10-15' <= p.end).period;
      const closed = ok(await j('/api/books/gst/close', { method: 'POST', token: one.shop.token, body: { period: key, frequency: 'monthly' } }), 'close October').b;
      const close = totalOf(closed.payable_minor != null ? closed.payable_minor : (closed.out && closed.out.payable_minor));
      const found = { a1: boxOf(answer, '1A'), b1: boxOf(answer, '1B'), bas: Number(answer.payable_minor), owed: Number(owed), close };
      const said = '1A ' + found.a1 + ' 1B ' + found.b1 + ' BAS ' + found.bas + ' still to pay ' + found.owed + ' close ' + found.close;
      expect(found.a1 === hand.a1 && found.b1 === hand.b1 && found.bas === hand.pay && found.owed === hand.pay && found.close === hand.pay, said + ', hand 1A ' + hand.a1 + ' 1B ' + hand.b1 + ' and ' + hand.pay + ' three times');
      return said;
    };

    await kase('NOTE-P', 'purchase: a half paid bill with a note, another paid: BAS = still to pay = close', async () => {
      const one = await open('p'), a = await one.party('suppliers', 'A'), b = await one.party('suppliers', 'B');
      await cashSale(one, 300, 30, '0061');
      await bill(one, a, [line(110, 10)], 'A-1');
      await bill(one, b, [line(110, 10)], 'B-1');
      await held(one);
      await pay(one, a, 'out', 5500, '2026-10-08');
      await pay(one, b, 'out', 11000, '2026-10-08');
      await debitNote(one, a, '2026-10-10', [line(55, 10)]);
      return three(one, { a1: 3000, b1: 1000, pay: 2000 });
    });

    await kase('NOTE-PAID', 'purchase: a note on a bill already paid in full stays on account', async () => {
      const one = await open('q'), c = await one.party('suppliers', 'C');
      await cashSale(one, 300, 30, '0062');
      await bill(one, c, [line(110, 10)], 'C-1');
      await held(one);
      await pay(one, c, 'out', 11000, '2026-10-08');
      await debitNote(one, c, '2026-10-10', [line(55, 10)]);
      return three(one, { a1: 3000, b1: 500, pay: 2500 });
    });

    await kase('NOTE-S', 'sale: a half paid invoice with a credit note, another paid: BAS = still to pay = close', async () => {
      const one = await open('s'), s = await one.party('customers', 'S');
      await post(one, { kind: 'sale_invoice', customer: s, doc_no: 'S-1', date: '2026-10-05', price_includes_tax: true, lines: [line(110, 10)] }, 'invoice');
      await pay(one, s, 'in', 5500, '2026-10-08');
      await post(one, { kind: 'sale_credit_note', customer: s, against_ref: 'S-1', amount: 55, reason: 'Price agreed lower', date: '2026-10-10' }, 'credit note');
      await cashSale(one, 100, 10, '0063');
      return three(one, { a1: 1000, b1: 0, pay: 1000 });
    });

    await kase('NOTE-G11', 'a waiting bill with a GST-free line and a note with one: both leave, G11 0.00', async () => {
      const one = await open('g'), g = await one.party('suppliers', 'G');
      await bill(one, g, [line(110, 10), line(50, 0)], 'G-1');
      await pay(one, g, 'out', 8000, '2026-10-08');
      await debitNote(one, g, '2026-10-10', [line(55, 10), line(20, 0)]);
      const answer = await read(one, '&simpler=0');
      expect((answer.boxes || []).some((box) => String(box.code) === 'G11'), 'no G11 box in the full BAS');
      expect(boxOf(answer, 'G11') === 0 && boxOf(answer, '1B') === 0, 'G11 ' + boxOf(answer, 'G11') + ' 1B ' + boxOf(answer, '1B') + ', hand 0 and 0');
      return 'G11 0, 1B 0';
    });
  } finally {
    await pg.end();
  }
  finish('bas-cash-note-close');
})().catch((error) => { console.error(error); process.exit(1); });
