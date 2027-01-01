'use strict';
/**
 * tests/au-typed-sales-bas.realstack.cjs - IN-new-5 sister proof for AUSTRALIA (written, not run): does the BAS (G1 total sales, 1A GST on sales) carry a sale typed into the books? Reading says YES: GET /api/books/returns
 * (lib/books-period.js taxReturn :1719) reads the books' own ledger rows (movementsBetween :1589 -> gst-returns returnFor), not chits, so it is the opposite of India's GSTR path (tax-copy ledgerFor). This file PROVES it with a live control.
 * An AU shop (GST registered, ABN 12345679016, quarterly, ACCRUAL basis, Australia/Sydney), every date in October 2026 (one BAS quarter, Oct-Dec; one day-of-the-month each; today is after them, so every period is closed to new facts only by the books, none locked).
 * BASIS TESTED: ACCRUAL (the setup says basis 'accrual'; the answer's tax_basis is null for accrual, so only the setup holds it). On accruals an invoice counts on its DATE, paid or not, so the unpaid typed invoice cannot blur the result as it would on cash (the cash reader counts the paid share only).
 * HAND FIGURES (GST 10% included: 1A = gross / 11, G1 = gross, A$)
 *   0 CONTROL counter sale, gross 220.00, billed 20 Oct, its day closed (a walk-in bill posts only at day close, books-hooks.js postWalkinChit :1887): G1 220.00, 1A 20.00
 *   A  typed invoice (sale_invoice, 8 Oct, gross 110.00 included, customer with no tax number): G1 110.00, 1A 10.00
 *   B  bank income with tax (other_income interest_received, 14 Oct, net 50.00 + output tax 5.00 = bank 55.00): G1 55.00, 1A 5.00   (GUESS: G1 counts the income ledger; if G1 reads 5.00 or 50.00 the assert names it)
 *   E  the typed invoice reversed (28 Oct): G1 -110.00, 1A -10.00
 *   FINAL (books): GST collected 20 + 10 + 5 - 10 = 25.00 (Cr 2500 minor); 1A = 25.00 = the books; G1 = 220 + 110 + 55 - 110 = 275.00.
 * EACH DOCUMENT is measured by before/after of the return and the books (the delta), and must count ONCE: the return's delta equals the books' delta, exactly.
 * NZ / UAE: the same path (books-period taxReturn, pack-driven); NOT added here: their setup answers (UAE emirate and VAT period, NZ period choices) are not read, so a blind set-up would make a red that proves nothing.
 * Throwaway database only. NOT RUN on the laptop (hook): run on a booked SIT box.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/au-typed-sales-bas.realstack.cjs
 * CARD      14-accounting/gst-returns
 */
const S = require('./lib/in-realstack-shop.cjs');
const R = S.rig('au');
const { RUN, ok } = R;
const near = (a, b) => Number(a) === Number(b);
const money = (minor) => (Number(minor) / 100).toFixed(2);

async function collected(M) {
  const r = await S.withEntity(M.id, (h) => h.query(
    `SELECT COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS minor
       FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
      WHERE e.entity_id = $1 AND a.role = 'gst_collected' AND to_char(e.posting_date, 'YYYY-MM-DD') BETWEEN '2026-10-01' AND '2026-12-31'`, [M.id]));
  return Number(r.rows[0].minor);
}

async function main() {
  const M = await R.business('m', { country: 'AU', currency: 'AUD' });
  const server = await R.serve({ '/api/books': 'books.js', '/api/relationships': 'relationships.js', '/api/chits': 'chits.js' });
  try {
    await R.setup(M, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } });
    const own = (method, route, b) => R.call(S.ownerOf(M), method, route, b);
    ok('setup: the ledger is on for a registered AU shop', (await own('POST', '/api/books/enable', {})).status === 200);
    /* ARM: every date here is in October 2026, so the shop's books begin on 1 October; switched on today, the quarter would lie before its books from 1 January on */
    await S.withEntity(M.id, (h) => h.query("UPDATE books_setting SET enabled_at = '2026-10-01T02:00:00Z' WHERE entity_id = $1", [M.id]));
    await S.withEntity(M.id, (h) => h.query("UPDATE entity_governance SET minted_at = '2026-10-01T02:00:00Z' WHERE entity_id = $1", [M.id])); /* made on that day too: while its books hold no entry, a shop made today owes no earlier quarter (books-return-registration) */
    require('../lib/books-hooks').forget(M.id);

    const box = (ret, code) => ((ret.body && ret.body.boxes) || []).find((b) => b.code === code) || {};
    const bas = async () => {
      const table = await own('GET', '/api/books/returns?on=2026-10-20');
      const holding = ((table.body && table.body.periods) || []).find((q) => q.start <= '2026-10-20' && '2026-10-20' <= q.end);
      const ret = holding ? await own('GET', '/api/books/returns?period=' + encodeURIComponent(holding.period)) : table;
      return { ret, g1: Number(box(ret, 'G1').amount_minor || 0), a1: Number(box(ret, '1A').amount_minor || 0), basis: JSON.stringify(ret.body && ret.body.tax_basis), period: holding && holding.period };
    };
    const first = await bas();
    ok('setup: the BAS for the October quarter answers 200 with a period and G1 and 1A boxes (the basis is the one SET at setup, accrual; the tax_basis key of the answer is null for an accrual shop, so it is not read)', first.ret.status === 200 && !!first.period && box(first.ret, 'G1').code === 'G1' && box(first.ret, '1A').code === '1A', JSON.stringify([first.ret.status, first.period, first.basis]).slice(0, 400));

    const measure = async (name, hand, door, want) => {
      const before = await bas(), gstBefore = await collected(M), said = await door();
      let after = await bas(), gstAfter = await collected(M);
      for (let tries = 0; tries < 12 && name.startsWith('0') && gstAfter === gstBefore; tries++) { await new Promise((r) => setTimeout(r, 500)); after = await bas(); gstAfter = await collected(M); }
      const got = { books: gstAfter - gstBefore, g1: after.g1 - before.g1, a1: after.a1 - before.a1 };
      const inReturn = got.g1 === want.g1 && got.a1 === want.a1;
      console.log('  DOC ' + name + ' | ' + hand + '\n      books GST collected exp ' + money(want.a1) + ' got ' + money(got.books) + '\n      BAS G1 exp ' + money(want.g1) + ' got ' + money(got.g1) + ' | 1A exp ' + money(want.a1) + ' got ' + money(got.a1) + '\n      => ' + (inReturn ? 'IN THE RETURN' : (!got.g1 && !got.a1 ? 'MISSING' : 'IN THE RETURN, BUT NOT AS EXPECTED')));
      ok(name + ': the books carry exactly its GST (' + money(want.a1) + ')', near(got.books, want.a1), JSON.stringify(got));
      ok(name + ': BAS G1 moves by ' + money(want.g1) + ' and 1A by ' + money(want.a1) + ' (counted once)', inReturn, JSON.stringify(got));
      return Object.assign({ said }, got);
    };

    /* 0 CONTROL: a counter sale as a chit, its day closed */
    const chitBody = { recipients: [{ self: true, name: 'self' }], purpose: 'order', subject: 'Counter sale ' + RUN, manual_subject: 'Counter sale ' + RUN, client_ref: 'au-chit-' + RUN,
      business_json: { customer: { name: 'Walk-in' }, till: { id: 'C1', name: 'Counter 1', host: 'browser' }, bill_no: 'AU-C-' + RUN, billed_at: '2026-10-20T01:00:00.000Z', payment: { mode: 'cash', paid: 220, change: 0, parts: [{ how: 'cash', amount: 220 }] }, slip: 'cash' },
      line_items: [{ particulars: 'Control item', quantity: 1, unit: 'nos', price: 220, total: 220, gst_rate: 10 }] };
    const daySummary = { recipients: [{ self: true, name: 'self' }], purpose: 'general', subject: 'Day summary 2026-10-20 ' + RUN, manual_subject: 'Day summary 2026-10-20 ' + RUN, client_ref: 'au-day-' + RUN,
      business_json: { summary: { period: 'day', key: '2026-10-20', till: { id: 'C1', name: 'Counter 1' }, summarised_at: '2026-10-20T08:00:00.000Z', totals: { bills: 1, count: 1, total: 220 } } }, line_items: [] };
    let closed = null;
    const control = await measure('0 CONTROL counter sale 220.00 (20 Oct, day closed)', 'hand: G1 220.00, 1A 20.00', async () => { const sent = await own('POST', '/api/chits/send', chitBody); closed = await own('POST', '/api/chits/send', daySummary); return sent; }, { g1: 22000, a1: 2000 });
    ok('setup: the control bill and its day summary are sent (200 each)', control.said.status === 200 && closed && closed.status === 200, JSON.stringify([control.said.status, closed && closed.status, closed && closed.body]).slice(0, 400));
    if (control.books !== 2000) { console.log('  STOP: the control sale did not move the books by exactly 20.00 of GST, so nothing below proves anything'); return R.finish(); }

    /* A typed invoice */
    const customer = await own('POST', '/api/relationships/customers', { name: 'Typed Buyer ' + RUN });
    const customerId = customer.body && customer.body.customer && customer.body.customer.customer_identity_id;
    ok('setup: the customer is added (200, an id)', !!customerId, JSON.stringify([customer.status, customer.body]).slice(0, 300));
    let entryA = null;
    const A = await measure('A typed invoice 110.00 (8 Oct)', 'hand: G1 110.00, 1A 10.00', async () => { const r = await own('POST', '/api/books/events', { kind: 'sale_invoice', customer: customerId, doc_no: 'AU-TYP-A', date: '2026-10-08', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 110, gst_rate: 10 }], client_ref: 'au-typ-a:' + RUN }); entryA = r.body && r.body.entry_id; return r; }, { g1: 11000, a1: 1000 });
    ok('setup: the typed invoice posts (200, an entry)', A.said.status === 200 && entryA, JSON.stringify([A.said.status, A.said.body]).slice(0, 400));

    /* B bank income with GST */
    const B = await measure('B bank income with GST 55.00 (14 Oct)', 'hand: G1 55.00, 1A 5.00 (GUESS: G1 counts the income ledger)', () => own('POST', '/api/books/events', { kind: 'other_income', class: 'interest_received', date: '2026-10-14', amount: 50, into: 'bank', output_tax_minor: 500, client_ref: 'au-income-' + RUN, narration: 'Bank statement: fee income' }), { g1: 5500, a1: 500 });
    ok('setup: the bank income posts (200)', B.said.status === 200, JSON.stringify([B.said.status, B.said.body]).slice(0, 400));

    /* E the typed invoice reversed */
    const E = await measure('E typed invoice reversed (28 Oct)', 'hand: G1 -110.00, 1A -10.00', () => own('POST', '/api/books/entries/' + entryA + '/reverse', { reason: 'Credit note: goods returned', date: '2026-10-28' }), { g1: -11000, a1: -1000 });
    ok('setup: the reversal posts (200)', E.said.status === 200 && E.said.body && E.said.body.ok !== false, JSON.stringify([E.said.status, E.said.body]).slice(0, 400));

    const end = await bas(), gst = await collected(M);
    console.log('  FINAL books GST collected ' + money(gst) + ' (hand 25.00) | BAS 1A ' + money(end.a1) + ' | G1 ' + money(end.g1) + ' (hand 275.00) | basis ' + end.basis);
    ok('FINAL the books: GST collected is 25.00 (20 + 10 + 5 - 10)', gst === 2500, String(gst));
    ok('FINAL the return equals the books: 1A is the books\' GST collected, exactly', end.a1 === gst, JSON.stringify([end.a1, gst]));
    ok('FINAL G1 is 275.00 (220 + 110 + 55 - 110)', end.g1 === 27500, String(end.g1));
  } finally { server.close(); }
  R.finish();
}
main().catch((e) => { console.error(e); process.exit(2); });
