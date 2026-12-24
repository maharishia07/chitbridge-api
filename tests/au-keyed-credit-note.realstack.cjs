'use strict';
/**
 * tests/au-keyed-credit-note.realstack.cjs - CREDITNOTE-1223 (the owner, 23 Dec 2026: "fix the partial credit note gap") ON REAL POSTGRES through the real routes: a credit note against a KEYED sale invoice, for part of it.
 * Fixture: one fresh AU shop on the ACCRUAL basis (GST registered, monthly), October 2026, and a second on the CASH basis for the refusal. HAND FIGURES (AUD, written before the run; GST 10% included = gross / 11):
 *   PAID    invoice INV-A A$2,200.00 on 5 Oct (sales 2,000.00 + GST 200.00), paid 1,100.00 on 6 Oct and 1,100.00 on 7 Oct.   Before the note: cash BAS G1 220000, 1A 20000.
 *           credit note A$550.00 on 20 Oct (sales 500.00 + GST 50.00): Dr sales returns 50000 · Dr GST collected 5000 · Cr debtors 55000.
 *           the customer is then OWED 550.00 (statement closing -55000: a credit held, the refund owed). Left to take back on the sale: 220000 - 55000 = 165000.
 *   UNPAID  invoice INV-B A$2,200.00 on 5 Oct, nothing paid; credit note A$550.00 on 20 Oct: to collect 220000 -> 165000 (statement closing 165000; the bill's owed 165000).
 *   CAP     a note of 165001 on the paid sale is refused REFUND_ABOVE_SALE (left 165000); the note itself is counted ONCE (a replay of its client_ref posts nothing more and changes no figure).
 *   ONE REVERSAL: the bank refund door refuses a sale that already has a credit note (REFUND_SALE_CREDITED): the credit is paid back with a payment, never a second `return`.
 *   BAS (accrual): both invoices count on their date, paid or not: G1 440000, 1A 40000 before; each note takes 55000 off G1 and 5000 off 1A (the note's own posted sales and tax rows): G1 330000, 1A 30000 after.
 *   CASH (second shop, AU pack 1.0.20): the unpaid invoice counts nothing, so its note adjusts nothing: G1 0, 1A 0 (before 1.0.20 the door refused CREDIT_NOTE_CASH_HELD). THE PROBE that decided that guard (SIT, 23 Dec 2026, cash shop, same two invoices: A paid, B unpaid): before G1 220000 / 1A 20000;
 *   after one note each G1 110000 / 1A 10000: the notes' own rows reached the cash BAS at once, even on the unpaid invoice that had counted nothing. Pack rule R9 (hold and list) did not fire. A pack version for the owner, not this PR.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/au-keyed-credit-note.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'cn' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };
const AU_CASH = Object.assign({}, AU, { particulars: { basis: 'cash', period: 'monthly' } });
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 500);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => [b.code, b.id, b.box, b.key].map(String).includes(code)); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : null; };

(async () => {
  console.log('\n== CREDITNOTE-1223 - a credit note against a keyed invoice, cash basis - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Credit note', AU), cashShop = await freshShop(RUN + 'c', 'Credit note cash', AU_CASH);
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

    await kase('CN-0', 'before any note: both invoices count on their date on the accrual BAS (G1 440000, 1A 40000) and the customer owes nothing on the paid INV-A', async () => {
      basBefore = await bas();
      probe('before', basBefore);
      expect(boxOf(basBefore, 'G1') === 440000 && boxOf(basBefore, '1A') === 40000, 'G1/1A ' + boxOf(basBefore, 'G1') + '/' + boxOf(basBefore, '1A') + ', hand 440000/40000');
      expect(await closing(buyerA) === 0, 'INV-A paid: closing ' + (await closing(buyerA)));
      return 'G1 440000 1A 40000';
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
      expect(JSON.stringify(over.b).indexOf('REFUND_ABOVE_SALE') >= 0 && (over.b || {}).ok === false, 'over-cap answered ' + said(over));
      const count = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_credit_note:' + RUN + ':a1'])).rows[0].n);
      const again = await credit(buyerA, 'INV-A', 550, 'a1');
      const after = Number((await pg.query(`SELECT COUNT(*) AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2`, [shop.entity, 'ev:sale_credit_note:' + RUN + ':a1'])).rows[0].n);
      expect(count === 1 && after === 1 && (again.b || {}).duplicate === true, 'replay: ' + count + '/' + after + ' ' + said(again));
      const exact = await credit(buyerA, 'INV-A', 1650, 'a3', '/preview');
      expect(exact.status === 200 && (exact.b || {}).ok !== false, 'exactly what is left (1650.00) is allowed: ' + said(exact));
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
    await kase('CN-5', 'the accrual BAS after both notes: each note takes its gross off G1 and its GST off 1A (G1 440000 -> 330000, 1A 40000 -> 30000)', async () => {
      const after = await bas();
      probe('after', after);
      expect(boxOf(after, 'G1') === 330000 && boxOf(after, '1A') === 30000, 'G1/1A ' + boxOf(after, 'G1') + '/' + boxOf(after, '1A') + ', hand 330000/30000');
      return 'G1 330000 1A 30000';
    });
    await kase('CN-6', 'a CASH-basis shop: the note posts and, the invoice being unpaid, the cash BAS stays G1 0 / 1A 0 (AU pack 1.0.20, rule R9a)', async () => {
      ok(await j('/api/books/enable', { method: 'POST', token: cashShop.token }), 'books on (cash shop)');
      const made = ok(await j('/api/relationships/customers', { method: 'POST', token: cashShop.token, body: { name: 'Cash buyer ' + RUN } }), 'cash customer').b.customer || {};
      const buyer = made.customer_identity_id || made.party_id || made.id;
      ok(await j('/api/books/events', { method: 'POST', token: cashShop.token, body: { kind: 'sale_invoice', customer: buyer, doc_no: 'INV-C', date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 2200, gst_rate: 10 }], client_ref: RUN + ':INV-C' } }), 'cash invoice');
      const noted = await j('/api/books/events', { method: 'POST', token: cashShop.token, body: { kind: 'sale_credit_note', customer: buyer, against_ref: 'INV-C', amount: 550, reason: 'Goods returned', date: '2026-10-20', client_ref: RUN + ':c1' } });
      ok(noted, 'the note posts on the cash basis (the AU pack 1.0.20 decides how it counts)');
      const periods = ok(await j('/api/books/returns?frequency=monthly&on=2026-10-15', { token: cashShop.token }), 'periods').b;
      const range = (periods.periods || []).find((q) => q.start <= '2026-10-15' && '2026-10-15' <= q.end);
      const basCash = ok(await j('/api/books/returns?frequency=monthly&period=' + encodeURIComponent(range.period), { token: cashShop.token }), 'cash BAS').b;
      probe('cash shop, unpaid invoice + note', basCash);
      expect(boxOf(basCash, 'G1') === 0 && boxOf(basCash, '1A') === 0, 'cash G1/1A ' + boxOf(basCash, 'G1') + '/' + boxOf(basCash, '1A') + ', hand 0/0 (the invoice counts nothing until paid, so the note adjusts nothing)');
      return 'posted; G1 0 1A 0';
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
