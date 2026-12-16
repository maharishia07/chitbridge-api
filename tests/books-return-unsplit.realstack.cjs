'use strict';
/**
 * tests/books-return-unsplit.realstack.cjs - BAS-G1-LINES-1 (15 Dec 2026) ON REAL POSTGRES through the real routes: a return box whose ledger lines do not add up to it shows NO lines and says so in the return's notes;
 * a box whose lines do add up shows them. Never a list of lines that disagree with their box.
 * OWNER     cb-accounting
 * RISK      money
 * Fixture (AUD, hand figures written before the run): one AU shop, October 2026, one sales invoice of A$110.00 (GST 10.00) on a named customer, dated 5 Oct.
 *   UNPAID cash basis     G1 0 (nothing is paid, so nothing counts on cash); no lines; the note says the breakdown for G1 is not available
 *   PART   cash basis     A$20.00 of the A$110.00 received on 10 Oct: G1 2000; a box with lines has lines adding to 2000, else no lines and the note
 *   ACCRUAL               the same invoice on an accrual shop: G1 11000; its lines add up to 11000 (split_ok true); no note
 * The clean split by ledger on the cash basis needs the pack (engine rows carry a role, no ledger code): a queue row, not built here.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-return-unsplit.realstack.cjs   (a named SIT box)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const Books = require('../lib/books');

const RUN = 'ul' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = (basis) => ({ country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis, period: 'monthly' } });
let n = 0;
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
const boxOf = (answer, code) => (answer.boxes || []).find((b) => String(b.code) === code);
const noteAbout = (answer, code) => (answer.notes || []).map(String).find((x) => { const hit = x.match(/breakdown by account does not add up to boxes? (.+?), so it is not shown/); return !!hit && hit[1].split(/, | and /).indexOf(String(code)) >= 0; }); /* ONE sentence names every box whose lines were hidden (P1-CLOSE-1217) */

/** a fresh AU shop on `basis` with one A$110.00 invoice on a customer (dated 5 Oct), and its October return reader */
async function shopWithInvoice(tag, basis) {
  const shop = await freshShop(RUN + tag, 'Unsplit ' + tag, AU(basis));
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on ' + tag);
  const made = ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Buyer ' + RUN + tag, phone: '98400' + String(Date.now()).slice(-5) } }), 'customer').b;
  const party = made.customer && (made.customer.customer_identity_id || made.customer.party_id || made.customer.id);
  expect(party, 'no customer id ' + JSON.stringify(made).slice(0, 200));
  const sold = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: '2026-10-05', currency: 'AUD', party, source_chit_id: chit('00' + (40 + ++n)), by_rate: [{ rate: 10, taxable: 100, gst: 10 }], paid: {}, round_off: 0, source_ref: 'bill:' + RUN + tag });
  expect(sold && !sold.refused && !sold.error, 'invoice not posted: ' + JSON.stringify(sold).slice(0, 300));
  const key = async () => { const table = ok(await j('/api/books/returns?frequency=monthly&on=2026-10-15', { token: shop.token }), 'periods').b; const found = (table.periods || []).find((p) => p.start <= '2026-10-15' && '2026-10-15' <= p.end); expect(found && found.period, 'no October period'); return found.period; };
  const read = async () => ok(await j('/api/books/returns?frequency=monthly&period=' + encodeURIComponent(await key()), { token: shop.token }), 'October return').b;
  return { shop, party, read };
}

(async () => {
  console.log('\n== BAS-G1-LINES-1 - a box shows lines only when they add up to it - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('G1-CASH-UNPAID', 'cash basis, one unpaid invoice of A$110.00: G1 0.00 ties to its empty lines: no lines, no count, NO note (a box that is 0 says nothing)', async () => {
      const w = await shopWithInvoice('a', 'cash');
      const answer = await w.read(), g1 = boxOf(answer, 'G1');
      expect(g1 && Number(g1.amount_minor) === 0, 'G1 ' + JSON.stringify(g1 && g1.amount_minor) + ', hand 0');
      expect((g1.accounts || []).length === 0 && g1.accounts_n === 0 && g1.split_ok === true, 'G1 0 ties to no lines: ' + JSON.stringify(g1));
      (answer.boxes || []).forEach((b) => expect(!noteAbout(answer, b.code), 'box ' + b.code + ' is 0 and must carry no note: ' + JSON.stringify(answer.notes)));
      return 'G1 0 · no lines · no note';
    });
    await kase('G1-CASH-PART', 'cash basis, A$20.00 of the A$110.00 received: G1 2000; its lines add up to 2000, or there are none and the note says so', async () => {
      const w = await shopWithInvoice('b', 'cash');
      ok(await j('/api/books/payments', { method: 'POST', token: w.shop.token, body: { party_id: w.party, direction: 'in', amount_minor: 2000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-10', client_ref: RUN + 'pb', acknowledge: true } }), 'A$20.00 received');
      const answer = await w.read(), g1 = boxOf(answer, 'G1');
      expect(g1 && Number(g1.amount_minor) === 2000, 'G1 ' + JSON.stringify(g1 && g1.amount_minor) + ', hand 2000');
      const shown = (g1.accounts || []).reduce((sum, item) => sum + Number(item.amount_minor || 0), 0);
      expect((g1.accounts || []).length ? shown === 2000 && g1.split_ok === true : !!noteAbout(answer, 'G1'), 'lines ' + JSON.stringify(g1.accounts) + ' add to ' + shown + ' against a box of 2000, split_ok ' + g1.split_ok + ', notes ' + JSON.stringify(answer.notes));
      (answer.boxes || []).forEach((b) => expect((b.accounts || []).length === 0 || b.split_ok === true, 'box ' + b.code + ' lists lines that do not add up'));
      (answer.boxes || []).forEach((b) => expect((b.accounts_n === null) === !!noteAbout(answer, b.code), 'box ' + b.code + ': a note exactly when its lines were hidden (accounts_n ' + b.accounts_n + ', split_ok ' + b.split_ok + ')'));
      return 'G1 2000 · lines ' + (g1.accounts || []).length + ' summing ' + shown;
    });
    await kase('G1-CASH-PAID', 'cash basis, the A$110.00 invoice paid in full on 10 Oct: G1 11000, 1A 1000, box 9 1000; every box ties, its lines add to it, no note on any box', async () => {
      const w = await shopWithInvoice('d', 'cash');
      ok(await j('/api/books/payments', { method: 'POST', token: w.shop.token, body: { party_id: w.party, direction: 'in', amount_minor: 11000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-10', client_ref: RUN + 'pd', acknowledge: true } }), 'A$110.00 received');
      const answer = await w.read();
      [['G1', 11000], ['1A', 1000], ['9', 1000], ['1B', 0]].forEach(([code, hand]) => expect(Number((boxOf(answer, code) || {}).amount_minor) === hand, 'box ' + code + ' hand ' + hand + ', got ' + JSON.stringify((boxOf(answer, code) || {}).amount_minor)));
      (answer.boxes || []).forEach((b) => expect(b.split_ok === true && !noteAbout(answer, b.code) && (b.accounts || []).reduce((sum, item) => sum + Number(item.amount_minor || 0), 0) + Number(b.accounts_more_amount_minor || 0) === Number(b.amount_minor), 'box ' + b.code + ' must tie to its lines with no note: ' + JSON.stringify(b)));
      return 'G1 11000 · 1A 1000 · 9 1000 · every box ties';
    });
    await kase('G1-ACCRUAL', 'accrual shop, the same invoice: G1 11000, its lines add up to 11000, no note', async () => {
      const w = await shopWithInvoice('c', 'accrual');
      const answer = await w.read(), g1 = boxOf(answer, 'G1');
      expect(g1 && Number(g1.amount_minor) === 11000, 'G1 ' + JSON.stringify(g1 && g1.amount_minor) + ', hand 11000');
      const shown = (g1.accounts || []).reduce((sum, item) => sum + Number(item.amount_minor || 0), 0);
      expect(g1.split_ok === true && shown === 11000, 'lines ' + JSON.stringify(g1.accounts) + ' add to ' + shown + ', hand 11000, split_ok ' + g1.split_ok);
      expect(!noteAbout(answer, 'G1'), 'no note expected when the lines add up: ' + JSON.stringify(answer.notes));
      return 'G1 11000 · ' + (g1.accounts || []).length + ' lines summing 11000';
    });
  } finally {
    await pg.end();
  }
  finish('books-return-unsplit');
})().catch((error) => { console.error(error); process.exit(1); });
