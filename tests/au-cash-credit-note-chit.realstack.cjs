'use strict';
/**
 * tests/au-cash-credit-note-chit.realstack.cjs - CREDITNOTE-1223 (23 Dec 2026): the CHIT credit note (the Day book's "Credit note" and the till's return, both purpose credit_note through lib/books-hooks returnEventOf)
 * on an AU CASH-basis shop, REAL Postgres. The finding (cb-accounting by code read; the keyed-note probe agreed): the engine `return` with a customer reaches the cash BAS at once, whether or not the sale was paid.
 * HAND FIGURES (AUD, GST 10% on 2,000.00 net: gross 2,200.00 = 220000 minor, GST 20000; note 0.25 x 2,000.00 = 500.00 net, GST 50.00, gross 550.00 = 55000):
 *   UNPAID  a credit sale of 2,200.00 (nothing paid) and a credit note of 550.00 on account in the same quarter: cash basis counts the sale on payment, so the sale counts NOTHING and the note adjusts nothing:
 *           G1 0, 1A 0.   THE BUG (red until the engine pack 1.0.20 is adopted): the note's own posted rows reach 1A at once: 1A -5000, G1 -55000.
 *   PAID    a second credit sale of 2,200.00 paid in full on the same day, then a credit note of 550.00 on account: the sale counted 220000 / 20000 when paid; the note is a decreasing adjustment in the period it is held:
 *           1A 20000 - 5000 = 15000, G1 220000 - 55000 = 165000 (printed as PROBE and asserted after the adoption; the unpaid case is the red proof).
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/au-cash-credit-note-chit.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, bill, creditNote, freshShop, finish, pause } = H;
const tax = require('../lib/tax');

const RUN = 'cc' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU_CASH = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'quarterly' } };
const piece = { id: undefined, name: 'Steel box ' + RUN, unit: 'piece', price: 2000, gst_rate: 10 };
const party = () => ({ Abn: '12345679016', LglNm: 'Cash note', Country: 'AU', RegType: 'regular' });
const invoiceOf = (qty) => Object.assign(tax.determine({ seller: party(), buyer: party(), country: 'AU', lines: [{ name: 'Steel box', qty, unit_price: 2000, rate: 10, kind: 'standard' }] }), { currency: 'AUD' });
const SALE_INV = invoiceOf(1), NOTE_INV = invoiceOf(0.25);
const send = (shop, body) => j('/api/chits/send', { method: 'POST', token: shop.token, body });
const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => [b.code, b.id, b.box, b.key].map(String).includes(code)); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : null; };

(async () => {
  console.log('\n== CREDITNOTE-1223 - the chit credit note on a CASH-basis AU shop - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: H.DB });
  await pg.connect();
  try {
    const bas = async (shop) => {
      const today = require('./lib/shop-day.cjs').shopToday(AU_CASH.timezone);
      const t = ok(await j('/api/books/returns?frequency=quarterly&on=' + today, { token: shop.token }), 'periods').b;
      const p = (t.periods || []).find((q) => q.start <= today && today <= q.end) || (t.periods || [])[0];
      return ok(await j('/api/books/returns?frequency=quarterly&period=' + encodeURIComponent(p.period), { token: shop.token }), 'BAS').b;
    };
    const shopWith = async (tag) => {
      const S = await freshShop(RUN + tag, 'Cash note ' + tag, AU_CASH);
      ok(await j('/api/books/enable', { method: 'POST', token: S.token, body: { walkin_grain: 'bill' } }), 'books on');
      const made = ok(await j('/api/relationships/customers', { method: 'POST', token: S.token, body: { name: 'Buyer ' + tag + ' ' + RUN } }), 'customer').b;
      const id = made.customer && (made.customer.customer_identity_id || made.customer.party_id || made.customer.id);
      return { S, customer: { name: 'Buyer ' + tag + ' ' + RUN, identity_id: id, phone: null }, id };
    };
    const note = async (c, no, against, againstId) => ok(await send(c.S, creditNote(no, against, [[piece, 0.25]], { againstId, invoice: NOTE_INV, parts: [], customer: c.customer })), 'note ' + no);

    const A = await shopWith('u');
    let saleA;
    await kase('CC-1', 'UNPAID credit sale + credit note on account, same quarter, cash basis: hand G1 0 / 1A 0 (the sale counts on payment, the note adjusts nothing)', async () => {
      saleA = idOf(await send(A.S, bill('S1/' + RUN, [[piece, 1]], { invoice: SALE_INV, customer: A.customer, parts: [{ how: 'On credit', amount: 2200 }], slip: 'credit', terms: { due_date: '2099-12-01' } })));
      expect(!!saleA, 'the sale posted no chit id');
      await note(A, 'CN1/' + RUN, 'S1/' + RUN, saleA);
      await pause(3500);
      const r = await bas(A.S);
      const rows = (await pg.query(`SELECT p.ref_kind, p.kind, p.ref, p.against_ref, p.amount_minor::text AS amt, p.entry_id IS NOT NULL AS has_entry FROM party_item p WHERE p.entity_id = $1 ORDER BY p.item_id`, [A.S.entity])).rows;
      console.log('  PROBE party items ' + JSON.stringify(rows));
      console.log('  PROBE unpaid sale + note: G1 ' + boxOf(r, 'G1') + ' 1A ' + boxOf(r, '1A') + ' (hand 0 / 0; the bug reads -55000 / -5000)');
      expect(boxOf(r, 'G1') === 0 && boxOf(r, '1A') === 0, 'G1/1A ' + boxOf(r, 'G1') + '/' + boxOf(r, '1A') + ', hand 0/0');
      return 'G1 0 1A 0';
    });

    await kase('CC-3', "the payer's kind, entry and posting day come from ONE row, in either physical order of the party items (the repeatable-links defect: an unordered LIMIT 1 per column)", async () => {
      const Docs = require('../lib/books-cash-docs');
      const read = (handle) => Docs.allocationRows(handle, A.S.entity, [saleA]);
      const straight = await read(pg);
      expect(straight.length === 1 && straight[0].payer_kind === 'return' && !!straight[0].payer_entry, 'one note allocation, kind return, with its entry: ' + JSON.stringify(straight));
      const day = (await pg.query('SELECT posting_date::text AS d FROM journal_entry WHERE entry_id = $1', [straight[0].payer_entry])).rows[0].d;
      expect(straight[0].payer_posting_day === day, 'the posting day is the payer entry\'s own: ' + straight[0].payer_posting_day + ' vs ' + day);
      await pg.query('CREATE TEMP TABLE pi_reversed AS SELECT * FROM party_item ORDER BY item_id DESC'); /* the same rows in the opposite physical order */
      const reversed = await read({ query: (sql, params) => pg.query(sql.replace(/party_item/g, 'pi_reversed'), params) });
      expect(JSON.stringify(reversed) === JSON.stringify(straight), 'the answer changed with the physical order: ' + JSON.stringify(reversed));
      return 'same row either way';
    });

    const B = await shopWith('p');
    await kase('CC-2', 'PAID in full, then a credit note on account: the note is a decreasing adjustment in the period it is held: hand G1 165000 / 1A 15000', async () => {
      const saleB = idOf(await send(B.S, bill('S2/' + RUN, [[piece, 1]], { invoice: SALE_INV, customer: B.customer, parts: [{ how: 'On credit', amount: 2200 }], slip: 'credit', terms: { due_date: '2099-12-01' } })));
      expect(!!saleB, 'the sale posted no chit id');
      /* the chit's books entry is written a moment after the send: wait for the sale's party item before paying it (CI, 24 Dec: the payment arrived first and was answered 409 "nothing is owed") */
      const billed = async () => Number((await pg.query(`SELECT COUNT(*) AS n FROM party_item WHERE entity_id = $1 AND kind = 'sale' AND entry_id IS NOT NULL`, [B.S.entity])).rows[0].n);
      for (let tries = 0; tries < 30 && (await billed()) === 0; tries++) await pause(500);
      expect((await billed()) === 1, 'the sale did not reach the books within 15 s');
      ok(await j('/api/books/payments', { method: 'POST', token: B.S.token, body: { party_id: B.id, direction: 'in', amount_minor: 220000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', client_ref: RUN + 'pay', acknowledge: true } }), 'payment in full');
      await note(B, 'CN2/' + RUN, 'S2/' + RUN, saleB);
      await pause(3500);
      const r = await bas(B.S);
      console.log('  PROBE paid sale + note: G1 ' + boxOf(r, 'G1') + ' 1A ' + boxOf(r, '1A') + ' (hand 165000 / 15000)');
      expect(boxOf(r, 'G1') === 165000 && boxOf(r, '1A') === 15000, 'G1/1A ' + boxOf(r, 'G1') + '/' + boxOf(r, '1A') + ', hand 165000/15000');
      return 'G1 165000 1A 15000';
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
