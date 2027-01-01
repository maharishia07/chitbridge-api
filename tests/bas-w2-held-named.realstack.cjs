'use strict';
/**
 * tests/bas-w2-held-named.realstack.cjs - on the cash basis a bill or invoice with a credit note is held on BOTH sides, leaves no half behind, and the return NAMES it.
 * Fixture: a fresh AU shop on the cash basis for each case; one bill (a purchase) or invoice (a sale) of A$330.55 on 5 Oct 2026, a note of A$55.10 on 7 Oct, then the net A$275.45 paid on 9 Oct.
 * HAND FIGURES (written before the run): the document is held (pack rule R9), so 1A 0.00 and 1B 0.00 both before and after the payment - never 1B -5.01 (330.55 left out, the note left in) -
 * and the answer names 1 document of A$330.55, with tax_basis 'cash' (the reply used to drop tax_basis and cash_waiting).
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/bas-w2-held-named.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'w2' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'quarterly' } };
const books = (token, path, body) => j('/api/books' + path, body === undefined ? { token } : { method: 'POST', token, body });
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => String(b.code) === code); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : 0; };
const LINES = (price) => [{ name: 'Goods', qty: 1, unit_price: price, gst_rate: 10 }];

(async () => {
  console.log('\n== W2 - a noted bill or invoice on the cash basis is held and named - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const open = async (tag) => {
      const shop = await freshShop(RUN + tag, 'Noted ' + tag, AU);
      ok(await books(shop.token, '/enable', {}), 'books on');
      await pg.query("UPDATE books_setting SET enabled_at = '2026-01-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
      const made = ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: tag + ' ' + RUN } }), 'the party').b.customer || {};
      return { shop, party: made.customer_identity_id || made.party_id || made.id };
    };
    const pay = async (one, direction) => ok(await j('/api/books/payments', { method: 'POST', token: one.shop.token, body: { party_id: one.party, direction, amount_minor: 27545, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-09', client_ref: RUN + ':pay' + direction, acknowledge: true } }), 'paid ' + direction);
    const bas = async (one) => {
      const table = ok(await books(one.shop.token, '/returns?frequency=quarterly&on=2026-10-15'), 'periods').b;
      const period = (table.periods || []).find((p) => p.start <= '2026-10-15' && '2026-10-15' <= p.end);
      return ok(await books(one.shop.token, '/returns?frequency=quarterly&period=' + encodeURIComponent(period.period)), 'BAS').b;
    };
    const heldAndNamed = async (one, when) => {
      const answer = await bas(one), waiting = answer.cash_waiting || {};
      expect(boxOf(answer, '1A') === 0 && boxOf(answer, '1B') === 0, when + ': 1A/1B ' + boxOf(answer, '1A') + '/' + boxOf(answer, '1B') + ', hand 0/0');
      expect(answer.tax_basis === 'cash' && waiting.count === 1 && waiting.amount_minor === 33055, when + ': basis ' + answer.tax_basis + ' held ' + waiting.count + ' ' + waiting.amount_minor);
      expect((answer.notes || []).some((note) => /Not counted yet/.test(note) && /330\.55/.test(note)), when + ': not named ' + JSON.stringify(answer.notes).slice(0, 300));
    };

    await kase('W2-P', 'a purchase bill with a note: held and named before and after the net is paid', async () => {
      const one = await open('supplier');
      ok(await books(one.shop.token, '/events', { kind: 'supplier_bill', supplier: one.party, class: 'repairs', doc_no: 'B-1', date: '2026-10-05', price_includes_tax: true, tax_invoice: 'held', supplier_gstin: '12345679016', lines: LINES(330.55), client_ref: RUN + ':bill' }), 'bill');
      ok(await books(one.shop.token, '/tax-invoice/confirm', { all: true, from: '2026-07-01', to: '2026-12-31' }), 'tax invoice held');
      const item = (await pg.query("SELECT ref FROM party_item WHERE entity_id = $1 AND ref_kind = 'bill' AND ref = against_ref", [one.shop.entity])).rows[0];
      ok(await books(one.shop.token, '/events', { kind: 'debit_note', supplier: one.party, against_ref: item.ref, date: '2026-10-07', price_includes_tax: true, supplier_gstin: '12345679016', lines: LINES(55.10), client_ref: RUN + ':note' }), 'note');
      await heldAndNamed(one, 'noted, unpaid');
      await pay(one, 'out');
      await heldAndNamed(one, 'net paid');
      return '1B 0.00, named';
    });

    await kase('W2-S', 'a sale invoice with a note reads the same way', async () => {
      const one = await open('customer');
      ok(await books(one.shop.token, '/events', { kind: 'sale_invoice', customer: one.party, doc_no: 'S-1', date: '2026-10-05', price_includes_tax: true, lines: LINES(330.55), client_ref: RUN + ':inv' }), 'invoice');
      ok(await books(one.shop.token, '/events', { kind: 'sale_credit_note', customer: one.party, against_ref: 'S-1', amount: 55.10, reason: 'Goods returned', date: '2026-10-07', client_ref: RUN + ':cn' }), 'credit note');
      await heldAndNamed(one, 'noted, unpaid');
      await pay(one, 'in');
      await heldAndNamed(one, 'net paid');
      return '1A 0.00, named';
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
