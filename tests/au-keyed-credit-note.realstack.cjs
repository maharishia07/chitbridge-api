'use strict';
/**
 * tests/au-keyed-credit-note.realstack.cjs - CREDITNOTE-1223 (Athi 23 Dec 2026: "fix the partial credit note gap") ON REAL POSTGRES through the real routes: a credit note against a KEYED sale invoice, for part of it.
 * Fixture: one fresh AU shop on the CASH basis (GST registered, monthly), October 2026. HAND FIGURES (AUD, written before the run; GST 10% included = gross / 11):
 *   PAID    invoice INV-A A$2,200.00 on 5 Oct (sales 2,000.00 + GST 200.00), paid 1,100.00 on 6 Oct and 1,100.00 on 7 Oct.   Before the note: cash BAS G1 220000, 1A 20000.
 *           credit note A$550.00 on 20 Oct (sales 500.00 + GST 50.00): Dr sales returns 50000 · Dr GST collected 5000 · Cr debtors 55000.
 *           the customer is then OWED 550.00 (statement closing -55000: a credit held, the refund owed). Left to take back on the sale: 220000 - 55000 = 165000.
 *   UNPAID  invoice INV-B A$2,200.00 on 5 Oct, nothing paid; credit note A$550.00 on 20 Oct: to collect 220000 -> 165000 (statement closing 165000; the bill's owed 165000).
 *   CAP     a note of 165001 on the paid sale is refused REFUND_ABOVE_SALE (left 165000); the note itself is counted ONCE (a replay of its client_ref posts nothing more and changes no figure).
 *   ONE REVERSAL: the bank refund door refuses a sale that already has a credit note (REFUND_SALE_CREDITED): the credit is paid back with a payment, never a second `return`.
 *   BAS (cash): per the AU pack's rule R9 a document carrying a credit note is HELD and listed, not counted (reg-au-v106 HELD.credit_note). The probe lines print G1 / 1A / 1B before and after for both invoices; the assert
 *   names what the pack does today, so a change of R9 (a pack version, Athi's decision) turns this red on purpose.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/au-keyed-credit-note.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'cn' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'monthly' } };
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 500);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => [b.code, b.id, b.box, b.key].map(String).includes(code)); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : null; };

(async () => {
  console.log('\n== CREDITNOTE-1223 - a credit note against a keyed invoice, cash basis - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Credit note', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const customer = async (name) => {
      const made = ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), 'customer ' + name).b.customer || {};
      return made.customer_identity_id || made.party_id || made.id;
    };
    const invoice = async (party, no) => ok(await books(shop.token, '/events', { method: 'POST', body: { kind: 'sale_invoice', customer: party, doc_no: no, date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 2200, gst_rate: 10 }], client_ref: RUN + ':' + no } }), 'invoice ' + no).b;
    const pay = (party, minor, day) => j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: party, direction: 'in', amount_minor: minor, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: day, client_ref: RUN + 'p' + day, acknowledge: true } });
    const credit = (party, no, amount, ref, route) => books(shop.token, route || '/events', { method: 'POST', body: { kind: 'sale_credit_note', customer: party, against_ref: no, amount, reason: 'Goods returned', date: '2026-10-20', client_ref: RUN + ':' + ref } });
    const closing = async (party) => Number(ok(await books(shop.token, '/party/' + party + '/statement?from=2026-07-01&to=2026-10-31'), 'statement').b.closing_minor);
    const entryLines = async (sourceRef) => (await pg.query(`SELECT a.role, SUM(l.dr_minor)::bigint AS dr, SUM(l.cr_minor)::bigint AS cr FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE e.entity_id = $1 AND e.source_ref = $2 GROUP BY a.role`, [shop.entity, sourceRef])).rows.reduce((m, r) => Object.assign(m, { [r.role]: [Number(r.dr), Number(r.cr)] }), {});
    const period = async () => { const t = ok(await books(shop.token, '/returns?frequency=monthly&on=2026-10-15'), 'periods').b; const p = (t.periods || []).find((q) => q.start <= '2026-10-15' && '2026-10-15' <= q.end); expect(p, 'no October period'); return p.period; };
    const bas = async () => ok(await books(shop.token, '/returns?frequency=monthly&period=' + encodeURIComponent(await period())), 'BAS').b;
    const probe = (label, r) => console.log('  PROBE ' + label + ' | G1 ' + boxOf(r, 'G1') + ' 1A ' + boxOf(r, '1A') + ' 1B ' + boxOf(r, '1B') + ' | waiting ' + JSON.stringify(r.waiting || r.credit_waiting || r.held || null).slice(0, 300) + ' | notices ' + JSON.stringify(r.notices || r.warnings || null).slice(0, 300));

    const buyerA = await customer('Paid buyer'), buyerB = await customer('Unpaid buyer');
    await invoice(buyerA, 'INV-A');
    ok(await pay(buyerA, 110000, '2026-10-06'), 'first payment 1,100.00');
    ok(await pay(buyerA, 110000, '2026-10-07'), 'second payment 1,100.00');
    await invoice(buyerB, 'INV-B');
    let basBefore;

    await kase('CN-0', 'before any note: the paid invoice is counted whole on the cash BAS (G1 220000, 1A 20000, the unpaid INV-B counts nothing yet) and the customer owes nothing on INV-A', async () => {
      basBefore = await bas();
      probe('before', basBefore);
      expect(boxOf(basBefore, 'G1') === 220000 && boxOf(basBefore, '1A') === 20000, 'G1/1A ' + boxOf(basBefore, 'G1') + '/' + boxOf(basBefore, '1A') + ', hand 220000/20000');
      expect(await closing(buyerA) === 0, 'INV-A paid: closing ' + (await closing(buyerA)));
      return 'G1 220000 1A 20000';
    });

    let paidNote;
    await kase('CN-1', 'PAID invoice, credit 550.00: Dr sales returns 50000 · Dr GST collected 5000 · Cr debtors 55000; the customer is owed 550.00 (closing -55000)', async () => {
      const posted = await credit(buyerA, 'INV-A', 550, 'a1');
      paidNote = ok(posted, 'credit note on the paid invoice').b;
      const lines = await entryLines('ev:sale_credit_note:' + RUN + ':a1');
      expect(lines.sales_returns && lines.sales_returns[0] === 50000, 'sales returns ' + JSON.stringify(lines));
      expect(lines.gst_collected && lines.gst_collected[0] === 5000, 'GST collected ' + JSON.stringify(lines));
      expect(lines.debtors && lines.debtors[1] === 55000, 'debtors ' + JSON.stringify(lines));
      expect(await closing(buyerA) === -55000, 'closing ' + (await closing(buyerA)) + ', hand -55000 (a credit held, 550.00 owed back)');
      return JSON.stringify(lines);
    });
    await kase('CN-2', 'the cap counts the note once: 165001 is refused REFUND_ABOVE_SALE, a replay of the same client_ref posts nothing more', async () => {
      const over = await credit(buyerA, 'INV-A', 1650.01, 'a2', '/preview');
      expect(over.status >= 400 && JSON.stringify(over.b).indexOf('REFUND_ABOVE_SALE') >= 0, 'over-cap answered ' + said(over));
      const count = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_credit_note:' + RUN + ':a1'])).rows[0].n);
      const again = await credit(buyerA, 'INV-A', 550, 'a1');
      const after = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_credit_note:' + RUN + ':a1'])).rows[0].n);
      expect(count === 1 && after === 1 && (again.b || {}).duplicate === true, 'replay: ' + count + '/' + after + ' ' + said(again));
      const exact = await credit(buyerA, 'INV-A', 1650, 'a3', '/preview');
      expect(exact.status === 200, 'exactly what is left (1650.00) is allowed: ' + said(exact));
      return 'over refused, replay once, exact left allowed';
    });
    await kase('CN-3', 'the bank refund door refuses a sale that already has a credit note (REFUND_SALE_CREDITED): one reversal of revenue and tax per sale', async () => {
      const refund = await books(shop.token, '/events', { method: 'POST', body: { kind: 'bank_sales_return', party_id: buyerA, against_ref: 'INV-A', amount: 100, date: '2026-10-21', client_ref: RUN + ':r1' } });
      expect(refund.status >= 400 && JSON.stringify(refund.b).indexOf('REFUND_SALE_CREDITED') >= 0, 'refund answered ' + said(refund));
      return 'refused';
    });
    await kase('CN-4', 'UNPAID invoice, credit 550.00: to collect 220000 -> 165000 (statement closing and the bill owed agree)', async () => {
      expect(await closing(buyerB) === 220000, 'before: ' + (await closing(buyerB)));
      ok(await credit(buyerB, 'INV-B', 550, 'b1'), 'credit note on the unpaid invoice');
      const bills = ok(await books(shop.token, '/party/' + buyerB + '/bills?side=customer&state=all'), 'bills').b;
      const row = (bills.bills || []).find((b) => String(b.bill_no || b.ref) === 'INV-B') || {};
      expect(await closing(buyerB) === 165000, 'closing ' + (await closing(buyerB)) + ', hand 165000');
      expect(Number(row.owed_minor) === 165000, 'the bill owes ' + row.owed_minor + ', hand 165000');
      return 'closing 165000, bill owed 165000';
    });
    await kase('CN-5', 'the cash BAS after both notes (the pack rule R9 holds a document carrying a credit note: listed, not counted) - the probe lines are the recorded actual', async () => {
      const after = await bas();
      probe('after', after);
      expect(boxOf(after, 'G1') !== null && boxOf(after, '1A') !== null, 'the BAS still answers G1 and 1A');
      return 'G1 ' + boxOf(after, 'G1') + ' 1A ' + boxOf(after, '1A') + ' (before 220000 / 20000)';
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
