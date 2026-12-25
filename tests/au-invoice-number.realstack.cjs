'use strict';
/**
 * tests/au-invoice-number.realstack.cjs - INVNO-1223 (the owner, 23 Dec 2026; finance review: a keyed invoice has no number, screens show "web-...") ON REAL POSTGRES through the real routes.
 * Fixture: one fresh IN shop (docnumber.rules IN is verified: keyed invoices are numbered) and one fresh AU shop (not verified: no number is made up; the entry number is what shows).
 * HAND FIGURES (written before the run): the invoice series of a fresh shop starts at 1, and counts one per ASSIGNED number only.
 *   N-1  three keyed invoices with no typed number take sequence 1, 2, 3 (the party item's ref ends in 1, 2, 3; counter next_no 4); the number passes docnumber.check (16 characters at most).
 *   N-2  a replay of invoice 1's client_ref answers duplicate with the SAME number and takes none (next_no still 4).
 *   N-3  two PARALLEL saves of one new client_ref post ONE entry with ONE number (next_no 5, one party item ref).
 *   N-4  a typed number wins and takes none (the ref is the typed text, next_no still 5).
 *   N-5  the AU shop: no number is made up (no party item ref looks like a series number); the bill shows its entry number (MJ/...), never the client key ("web-...").
 *   N-6  TODAY, a typed number used twice is NOT refused (two invoices, one number): printed as PROBE; the check is a proposal in the PR, not built.
 *   N-7  CNFOLLOW-1224 (the India limit of api #2087): the shop TYPES the series' next number (sequence 5) on an invoice, taking none (next_no still 5); the next invoice with no number is given 6, never 5 again
 *        (next_no 7); number 5 is on ONE bill and number 6 on ONE bill. Before the fix the assigned number was 5: two bills under one number, one inum twice in GSTR-1.
 *   N-8  five typed numbers in a row (7, 8, 9, 10, 11) hold every next number: the save with no number is refused in words (422 INVOICE_NUMBER_NONE_FREE) after price-note.ASSIGN_TRIES = 5 takes, no entry is written,
 *        next_no 12 (the five passed over are on documents, none goes back); the same save again is given 12 (next_no 13).
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/au-invoice-number.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'in' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const IN = { country: 'IN', currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' } };
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 400);

(async () => {
  console.log('\n== INVNO-1223 - keyed invoice numbers from the invoice series - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Numbered', IN), auShop = await freshShop(RUN + 'a', 'Numbered AU', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on (IN)');
    ok(await j('/api/books/enable', { method: 'POST', token: auShop.token }), 'books on (AU)');
    const customer = async (who, name) => {
      const made = ok(await j('/api/relationships/customers', { method: 'POST', token: who.token, body: { name: name + ' ' + RUN } }), 'customer ' + name).b.customer || {};
      return made.customer_identity_id || made.party_id || made.id;
    };
    const keyed = (who, party, ref, extra) => j('/api/books/events', { method: 'POST', token: who.token, body: Object.assign({ kind: 'sale_invoice', customer: party, date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 1180, gst_rate: 18 }], client_ref: ref }, extra || {}) });
    const refOf = async (who, clientRef) => (await pg.query(`SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id AND e.entity_id = p.entity_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref_kind = 'bill'`, [who.entity, 'ev:sale_invoice:' + clientRef])).rows.map((r) => r.ref);
    const nextNo = async (who) => Number(((await pg.query(`SELECT next_no FROM books_counter WHERE entity_id = $1 AND series = 'invoice'`, [who.entity])).rows[0] || {}).next_no || 1);
    const tail = (text) => Number(String(text).match(/(\d+)$/)[1]);

    const buyer = await customer(shop, 'Numbered buyer');
    let first;
    await kase('N-1', 'three keyed invoices with no typed number take 1, 2, 3 from the invoice series (next_no 4), each number within the 16-character cap', async () => {
      const refs = [];
      for (const n of [1, 2, 3]) {
        ok(await keyed(shop, buyer, RUN + ':n' + n), 'invoice ' + n);
        refs.push(await refOf(shop, RUN + ':n' + n));
      }
      console.log('  PROBE numbers ' + JSON.stringify(refs));
      expect(refs.every((r) => r.length === 1) && [1, 2, 3].every((n, at) => tail(refs[at][0]) === n), 'tails ' + JSON.stringify(refs));
      expect(refs.every((r) => r[0].length <= 16 && !/^web-|ev:/.test(r[0])), 'a number over 16 characters or a client key: ' + JSON.stringify(refs));
      expect(await nextNo(shop) === 4, 'next_no ' + (await nextNo(shop)) + ', hand 4');
      first = refs[0][0];
      return JSON.stringify(refs);
    });
    await kase('N-2', 'a replay of the first client_ref answers duplicate with the SAME number and takes none (next_no still 4)', async () => {
      const again = await keyed(shop, buyer, RUN + ':n1');
      expect((again.b || {}).duplicate === true, 'replay answered ' + said(again));
      const refs = await refOf(shop, RUN + ':n1');
      expect(refs.length === 1 && refs[0] === first && await nextNo(shop) === 4, 'refs ' + JSON.stringify(refs) + ' next_no ' + (await nextNo(shop)));
      return 'same number, none taken';
    });
    await kase('N-3', 'two PARALLEL saves of one new client_ref post ONE entry with ONE number (next_no 5)', async () => {
      const both = await Promise.all([keyed(shop, buyer, RUN + ':par'), keyed(shop, buyer, RUN + ':par')]);
      expect(both.every((r) => r.status === 200), 'answers ' + both.map(said).join(' | '));
      const entries = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_invoice:' + RUN + ':par'])).rows[0].n);
      const refs = await refOf(shop, RUN + ':par');
      expect(entries === 1 && refs.length === 1 && tail(refs[0]) === 4 && await nextNo(shop) === 5, 'entries ' + entries + ' refs ' + JSON.stringify(refs) + ' next_no ' + (await nextNo(shop)) + ', hand 1 / [..4] / 5');
      return 'one entry, ' + refs[0];
    });
    await kase('N-4', 'a typed number wins and takes none (the ref is the typed text, next_no still 5)', async () => {
      ok(await keyed(shop, buyer, RUN + ':typed', { doc_no: 'ACME-77' }), 'typed invoice');
      const refs = await refOf(shop, RUN + ':typed');
      expect(refs.length === 1 && refs[0] === 'ACME-77' && await nextNo(shop) === 5, 'refs ' + JSON.stringify(refs) + ' next_no ' + (await nextNo(shop)));
      return 'ACME-77, none taken';
    });
    await kase('N-5', 'the AU shop (number rule not verified): no number is made up; the bill shows its entry number, never the client key', async () => {
      const au = await customer(auShop, 'AU buyer');
      const key = 'web-' + RUN;
      ok(await keyed(auShop, au, key, { lines: [{ name: 'Goods', qty: 1, unit_price: 1100, gst_rate: 10 }] }), 'AU invoice');
      const entry = (await pg.query(`SELECT entry_no FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [auShop.entity, 'ev:sale_invoice:' + key])).rows[0];
      const bills = ok(await j('/api/books/party/' + au + '/bills?side=customer&state=all', { token: auShop.token }), 'bills').b;
      const row = (bills.bills || [])[0] || {};
      console.log('  PROBE AU bill_no ' + JSON.stringify(row.bill_no) + ' entry ' + entry.entry_no + ' series next ' + (await nextNo(auShop)));
      expect(row.bill_no === entry.entry_no && !/web-/.test(JSON.stringify(row.bill_no)), 'bill_no ' + JSON.stringify(row.bill_no) + ', hand ' + entry.entry_no);
      expect(await nextNo(auShop) === 1, 'AU took a series number: next_no ' + (await nextNo(auShop)));
      return 'bill shows ' + entry.entry_no;
    });
    await kase('N-6', 'PROBE, not a fix: a typed number used twice (two keyed invoices, one doc_no) is not refused today', async () => {
      const a = await keyed(shop, buyer, RUN + ':dup1', { doc_no: 'DUP-1' }), b = await keyed(shop, buyer, RUN + ':dup2', { doc_no: 'DUP-1' });
      console.log('  PROBE duplicate typed number: first ' + said(a) + ' | second ' + said(b));
      expect(a.status === 200 && b.status === 200, 'answers ' + said(a) + ' | ' + said(b));
      return 'second answered ' + b.status + ' (the check is a proposal)';
    });
    const numbered = (n) => first.replace(/\d+$/, (digits) => String(n).padStart(digits.length, '0')); /* the series' number n, written as the first one was */
    const holdersOf = async (number) => Number((await pg.query(`SELECT COUNT(DISTINCT entry_id) AS n FROM party_item WHERE entity_id = $1 AND ref_kind = 'bill' AND ref = $2`, [shop.entity, number])).rows[0].n);
    await kase('N-7', 'CNFOLLOW-1224: the shop TYPED the series\' next number (5) on an earlier invoice; the next invoice with no number passes over it and takes 6 (next_no 7); number 5 is on ONE bill', async () => {
      expect(await nextNo(shop) === 5, 'before: next_no ' + (await nextNo(shop)) + ', hand 5');
      ok(await keyed(shop, buyer, RUN + ':typed5', { doc_no: numbered(5) }), 'the invoice typed as ' + numbered(5));
      expect(await nextNo(shop) === 5, 'a typed number took one from the series: next_no ' + (await nextNo(shop)));
      ok(await keyed(shop, buyer, RUN + ':after5'), 'the next invoice, no number typed');
      const refs = await refOf(shop, RUN + ':after5');
      expect(refs.length === 1 && refs[0] === numbered(6), 'assigned ' + JSON.stringify(refs) + ', hand ' + numbered(6) + ' (red before the fix: ' + numbered(5) + ' again)');
      expect(await holdersOf(numbered(5)) === 1 && await holdersOf(numbered(6)) === 1, 'bills under ' + numbered(5) + ': ' + (await holdersOf(numbered(5))) + ', under ' + numbered(6) + ': ' + (await holdersOf(numbered(6))) + ', hand 1 and 1');
      expect(await nextNo(shop) === 7, 'next_no ' + (await nextNo(shop)) + ', hand 7');
      return 'typed ' + numbered(5) + ', assigned ' + refs[0];
    });
    await kase('N-8', 'CNFOLLOW-1224: five typed numbers in a row (7 to 11) hold every next number: the save is refused in words (422 INVOICE_NUMBER_NONE_FREE), nothing is posted, next_no 12; saving again takes 12 (next_no 13)', async () => {
      for (const n of [7, 8, 9, 10, 11]) ok(await keyed(shop, buyer, RUN + ':typed' + n, { doc_no: numbered(n) }), 'the invoice typed as ' + numbered(n));
      const refusedSave = await keyed(shop, buyer, RUN + ':after11');
      expect(refusedSave.status === 422 && /INVOICE_NUMBER_NONE_FREE/.test(JSON.stringify(refusedSave.b)), 'answered ' + said(refusedSave) + ', hand 422 INVOICE_NUMBER_NONE_FREE');
      const entries = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_invoice:' + RUN + ':after11'])).rows[0].n);
      expect(entries === 0 && await nextNo(shop) === 12, 'entries ' + entries + ' next_no ' + (await nextNo(shop)) + ', hand 0 / 12 (the five passed over are on documents: none went back)');
      ok(await keyed(shop, buyer, RUN + ':after11'), 'the same save again');
      const refs = await refOf(shop, RUN + ':after11');
      expect(refs.length === 1 && refs[0] === numbered(12) && await nextNo(shop) === 13, 'assigned ' + JSON.stringify(refs) + ' next_no ' + (await nextNo(shop)) + ', hand ' + numbered(12) + ' / 13');
      return 'refused once, then ' + refs[0];
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
