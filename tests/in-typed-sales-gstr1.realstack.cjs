'use strict';
/**
 * tests/in-typed-sales-gstr1.realstack.cjs - IN-new-5 PR 1 on a REAL Postgres as cb_app (RLS on), through the real doors: a sale typed into the books is COUNTED in GSTR-1, GSTR-3B 3.1(a) and /api/tax/ledger; what PR 1 does not count is NAMED.
 * (Written red first, 14 Dec: sit-au at 5ccc0016a showed 20 pass / 15 fail, every typed document missing. The interim then named them; PR 1 counts the sale invoices.)
 * THE PROOF'S MONTH IS BEFORE THE SHIPPED ONE: lib/typed-sales.COUNTED_FROM ships as the first month whose GSTR-1 is not yet due; this file runs in October 2026, so it sets the one constant to '2026-10' for its own process
 * (the app runs in this process: R.serve). It is the same constant the guard test reads; nothing else is changed.
 * A registered India shop (regular, GSTIN of state 29, same state as every customer: CGST + SGST, 18% included), each amount different so every figure traces:
 *   0 CONTROL  an ordinary counter sale as a CHIT (POST /api/chits/send, billed 20 Oct, one line gross 1,180.00 at 18%, walk-in)
 *   A  typed invoice TYP-A to a customer WITH a GSTIN (kind sale_invoice, 8 Oct, gross 11,800.00 included)
 *   B  typed invoice TYP-B to a customer with NO GSTIN (kind sale_invoice, 9 Oct, gross 2,360.00 included)
 *   C  a bank sale with GST (kind bank_sale, 12 Oct, net 3,000.00, tax 540.00 as heads 270.00 + 270.00): the door REFUSES it in India (books-bank-tax.js :287); PR 1 does not open it (the owner Q3: only with the reader that counts it)
 *   D  bank income with GST sent WITHOUT a rate (kind other_income, 14 Oct, net 1,500.00, tax 270.00 as heads 135.00 + 135.00): PR 2 (the owner 14 Dec, rule 2): the door ASKS the rate and posts nothing (counted with its rate: tests/in-bank-income-return.realstack.cjs)
 *   E  a credit note against A, in a LATER month (the entry's own reversal door, 5 Nov, the whole of A): NOT counted in PR 1, NAMED in November; October keeps A as it was filed
 * HAND FIGURES (taxable = gross x 100 / 118, tax = gross - taxable, split in two equal halves; rupees)
 *   doc        taxable    CGST     SGST   in the return
 *   0 chit      1,000.00    90.00    90.00  B2CS (walk-in)                                  3.1(a) 1,000 / 90 / 90
 *   A          10,000.00   900.00   900.00  B2B under the customer's GSTIN, inv value 11,800 3.1(a) +10,000 / 900 / 900
 *   B           2,000.00   180.00   180.00  B2CS (no GSTIN, within the state)               3.1(a) +2,000 / 180 / 180
 *   D           (refused: no rate, nothing posted)
 *   E (CN on A) -10,000   -900.00  -900.00  NOT in November's return; NAMED (credit note, net -900.00 per head)
 *   F           1,000.00    90.00    90.00  typed with NO number (customer with GSTIN, 15 Oct, gross 1,180.00): NUMBERED 26-27/0001 by the post, B2B under that number   3.1(a) +1,000 / 90 / 90
 *   G             500.00    45.00    45.00  typed with NO number (customer with no GSTIN, 16 Oct, gross 590.00): NUMBERED 26-27/0002 by the post, B2CS; Table 13 gains the one series 0001 to 0002   3.1(a) +500 / 45 / 45
 *   H           4,000.00   360.00   360.00  typed WITH the number 26-27/0003, the series' next one (customer with GSTIN, 17 Oct, gross 4,720.00): takes no number; B2B under 26-27/0003                    (after the month checks)
 *   I           6,000.00   540.00   540.00  typed with NO number (customer with GSTIN, 18 Oct, gross 7,080.00): NUMBERED 26-27/0004, never 0003 again; B2B under 26-27/0004; every inum of GSTR-1 B2B is there ONCE   (after the month checks)
 * H AND I (CNFOLLOW-1224, the India limit named in api #2087): an assigned number never equals one the shop typed earlier. They are posted AFTER the October and November checks below, so every hand total above stands as written;
 *   each is measured by its own before/after. The proof compares two CARRIED values: the number on the customer's bill (party_item.ref) and the inum of the GSTR-1 B2B row. Before the fix I was given 26-27/0003: one inum twice.
 * F AND G ARE COUNTED (the owner, 24 Dec 2026, PM/ATHI-DECISIONS.md "IN typed sale with no number", docs 9fdd92bfa): an India sale typed in with no number IS given an invoice number and IS reported in GSTR-1 / 3.1(a),
 *   as every taxable outward supply needs an invoice and a GSTR-1 row (CGST Act s31, s37, cited as the decision cites them). Until api #2087 this file expected them NAMED and left out; the expectation was corrected to the decision, the code was not bent to the test.
 *   The number is the seller's ONE invoice series (lib/books-invoice-number.js beforePost over lib/price-note.nextSequence + numberOf, the series the rail's invoices use), in the financial year of the invoice's own day (India FY 2026-27: 26-27/NNNN).
 *   The return reads it through its one reader (lib/typed-sales.numberOf: the entry's doc_ref). The proof compares two CARRIED values: the number on the customer's bill (party_item.ref) and the inum of the GSTR-1 B2B row.
 * OCTOBER  books output CGST/SGST = 90 + 900 + 180 + 90 + 45 = 1,305.00 each (D posts nothing); 3.1(a) = 14,500 / 1,305 / 1,305 (control + A + B + F + G); nothing typed is left out, so the notice is null.
 * NOVEMBER books movement = -900.00 each (E); 3.1(a) = 0; notice names the credit note: 1 entry, 1 credit note, -900.00 per head (-90000 minor).
 * THE CHECK WITHOUT HAND FIGURES (per month, per head, minor units): books output tax = GSTR-3B 3.1(a) output + what typed_not_in_return names (net). The books side is the OUTPUT-TAX LEDGER ACCOUNTS (journal_line on the output_* roles), split
 *   by the LITERAL source_ref prefix written here (chit:/walkin:/walkin-late:/bill: · the four typed kinds · everything else), NEVER through lib/offrail-itc; "everything else" must be 0 in this fixture and is printed, so a new kind shows red.
 * NOT COVERED BY PR 1 (expected NAMED, said here): bank income (D) and bank sales (C), a credit note of an earlier month's sale (E), a typed 0% sale (named, no tax), a typed line with no rate, a sale with IGST and no known place, foreign-currency lines.
 * STILL NAMED FOR NO NUMBER (not in this file): a bank-line sale to a customer with no invoice of ours (tests/books-bank-customer-sale-return.test.cjs); the numbering rule itself: tests/books-invoice-number.test.cjs and tests/au-invoice-number.realstack.cjs.
 * Throwaway database only. NOT RUN on the laptop (hook): run on a booked SIT box.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/in-typed-sales-gstr1.realstack.cjs
 * CARD      14-accounting/gst-returns
 */
const S = require('./lib/in-realstack-shop.cjs');
const path = require('path');
require(path.join(__dirname, '..', 'lib', 'typed-sales')).COUNTED_FROM = '2026-10'; // this proof runs in October 2026 (before the shipped month): the same constant, set for this process
const R = S.rig('ts');
const { RUN, ok } = R;
const SHOP_GSTIN = S.gstin('29', 'AABCH4400A'), BUYER_GSTIN = S.gstin('29', 'AAKCC1234D');
const OCT = '2026-10', NOV = '2026-11';
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const HEADS = ['cgst', 'sgst', 'igst', 'cess'];

/** every object under a node that holds a `txval` and no deeper one: the rows of any GSTR section, whatever its nesting */
function leaves(node, out) {
  const found = out || [];
  if (Array.isArray(node)) node.forEach((x) => leaves(x, found));
  else if (node && typeof node === 'object') {
    const deeper = Object.keys(node).some((key) => node[key] && typeof node[key] === 'object' && leaves(node[key], []).length);
    if (typeof node.txval === 'number' && !deeper) found.push(node);
    else Object.keys(node).forEach((key) => { if (node[key] && typeof node[key] === 'object') leaves(node[key], found); });
  }
  return found;
}
const sumOf = (node) => leaves(node).reduce((t, r) => ({ txval: t.txval + (r.txval || 0), camt: t.camt + (r.camt || 0), samt: t.samt + (r.samt || 0), iamt: t.iamt + (r.iamt || 0) }), { txval: 0, camt: 0, samt: 0, iamt: 0 });
const OUTWARD = ['b2b', 'b2cl', 'b2cs'];
const together = (json, names) => names.reduce((t, name) => { const s = sumOf(json && json[name]); return { txval: t.txval + s.txval, camt: t.camt + s.camt, samt: t.samt + s.samt, iamt: t.iamt + s.iamt }; }, { txval: 0, camt: 0, samt: 0, iamt: 0 });
const monthDays = (month) => ({ from: month + '-01', to: month === OCT ? '2026-11-01' : '2026-12-01' });

/** the books' output tax of [from, to) per head and per source bucket, in MINOR units, straight from the journal lines of the output-tax accounts (never through offrail-itc) */
async function booksOutput(M, month) {
  const { from, to } = monthDays(month);
  const r = await S.withEntity(M.id, (h) => h.query(
    `SELECT CASE WHEN e.source_ref ~ '^(chit|walkin|walkin-late|bill):' THEN 'chit' WHEN e.source_ref ~ '^ev:(sale_invoice|other_income|bank_sale|bank_sales_return):' OR o.source_ref ~ '^ev:(sale_invoice|other_income|bank_sale|bank_sales_return):' THEN 'typed' ELSE 'other' END AS bucket,
            a.role, COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS minor
       FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
       LEFT JOIN journal_entry o ON o.entity_id = e.entity_id AND o.entry_id = e.reverses_entry_id
      WHERE e.entity_id = $1 AND a.role IN ('output_cgst', 'output_sgst', 'output_igst', 'output_cess') AND to_char(e.posting_date, 'YYYY-MM-DD') >= $2 AND to_char(e.posting_date, 'YYYY-MM-DD') < $3 GROUP BY 1, 2`, [M.id, from, to]));
  const out = { chit: { cgst: 0, sgst: 0, igst: 0, cess: 0 }, typed: { cgst: 0, sgst: 0, igst: 0, cess: 0 }, other: { cgst: 0, sgst: 0, igst: 0, cess: 0 } };
  r.rows.forEach((row) => { out[row.bucket][String(row.role).replace('output_', '')] = Number(row.minor); });
  return out;
}
const totalOf = (out, head) => out.chit[head] + out.typed[head] + out.other[head];

async function main() {
  const M = await R.business('m');
  const server = await R.serve({ '/api/books': 'books.js', '/api/tax': 'tax.js', '/api/relationships': 'relationships.js', '/api/chits': 'chits.js' });
  try {
    await R.registered(M, SHOP_GSTIN);
    const own = (method, route, b) => R.call(S.ownerOf(M), method, route, b);
    ok('setup: the ledger is on for a registered India shop', (await own('POST', '/api/books/enable', {})).status === 200);

    const snap = async (month) => {
      const [one, three, led, books] = await Promise.all([own('GET', '/api/tax/gstr?month=' + month + '&form=gstr1'), own('GET', '/api/tax/gstr?month=' + month + '&form=gstr3b'), own('GET', '/api/tax/ledger?month=' + month), booksOutput(M, month)]);
      const out = (led.body && led.body.output) || {};
      return { one, three, led, books, month, outward: together(one.body, OUTWARD), b3: sumOf(three.body && three.body.sup_details && three.body.sup_details.osup_det),
        ledger: { cgst: Number(out.cgst || 0), sgst: Number(out.sgst || 0) }, notice: (led.body && led.body.typed_not_in_return) || null, counted: (led.body && led.body.typed_in_return) || null };
    };
    const first = await snap(OCT);
    ok('setup: GSTR-1, GSTR-3B and the ledger answer 200 for an empty October', first.one.status === 200 && first.three.status === 200 && first.led.status === 200, JSON.stringify([first.one.status, first.three.status, first.led.status, first.one.body]));

    /* one document: its door, then before/after of the books and the three returns of ITS month */
    const measure = async (name, month, door) => {
      const before = await snap(month), said = await door();
      let after = await snap(month);
      for (let tries = 0; tries < 12 && name.startsWith('0') && totalOf(after.books, 'cgst') === totalOf(before.books, 'cgst'); tries++) { await new Promise((r) => setTimeout(r, 500)); after = await snap(month); } /* the chit's entry is written a moment after the send */
      return { name, said, before, after, books: { cgst: (totalOf(after.books, 'cgst') - totalOf(before.books, 'cgst')) / 100, sgst: (totalOf(after.books, 'sgst') - totalOf(before.books, 'sgst')) / 100 },
        g1: { txval: after.outward.txval - before.outward.txval, camt: after.outward.camt - before.outward.camt, samt: after.outward.samt - before.outward.samt },
        g3: { txval: after.b3.txval - before.b3.txval, camt: after.b3.camt - before.b3.camt, samt: after.b3.samt - before.b3.samt }, led: { cgst: after.ledger.cgst - before.ledger.cgst, sgst: after.ledger.sgst - before.ledger.sgst } };
    };
    const show = (f) => f.txval + ' / ' + f.camt + ' / ' + f.samt;
    /** the document is COUNTED: the books carry its tax and GSTR-1, 3.1(a) and the ledger carry the same */
    const counted = (m, txval, tax) => {
      ok(m.name + ': the books carry exactly its output GST (Cr CGST ' + tax + ', SGST ' + tax + ')', near(m.books.cgst, tax) && near(m.books.sgst, tax), JSON.stringify(m.books));
      ok(m.name + ': GSTR-1 outward (B2B/B2CL/B2CS) carries it (' + txval + ' / ' + tax + ' / ' + tax + ')', near(m.g1.txval, txval) && near(m.g1.camt, tax) && near(m.g1.samt, tax), JSON.stringify(m.g1));
      ok(m.name + ': GSTR-3B 3.1(a) carries it (' + txval + ' / ' + tax + ' / ' + tax + ')', near(m.g3.txval, txval) && near(m.g3.camt, tax) && near(m.g3.samt, tax), JSON.stringify(m.g3));
      ok(m.name + ': /api/tax/ledger output carries it (CGST ' + tax + ', SGST ' + tax + ')', near(m.led.cgst, tax) && near(m.led.sgst, tax), JSON.stringify(m.led));
    };
    /** the document is NAMED, not counted: the books carry it, the three returns do not move */
    const named = (m, tax) => {
      ok(m.name + ': the books carry its output GST (Cr CGST ' + tax + ', SGST ' + tax + ')', near(m.books.cgst, tax) && near(m.books.sgst, tax), JSON.stringify(m.books));
      ok(m.name + ': GSTR-1, 3.1(a) and the ledger are NOT moved by it (PR 1 does not count this kind)', near(m.g1.camt, 0) && near(m.g3.camt, 0) && near(m.led.cgst, 0), JSON.stringify([m.g1, m.g3, m.led]));
    };

    /* 0 CONTROL: a counter sale as a chit, billed in October */
    const chitBody = { recipients: [{ self: true, name: 'self' }], purpose: 'order', subject: 'Counter sale ' + RUN, manual_subject: 'Counter sale ' + RUN, client_ref: 'ts-chit-' + RUN,
      business_json: { customer: { name: 'Walk-in' }, till: { id: 'C1', name: 'Counter 1', host: 'browser' }, bill_no: 'TS-C-' + RUN, billed_at: '2026-10-20T06:30:00.000Z', payment: { mode: 'cash', paid: 1180, change: 0, parts: [{ how: 'cash', amount: 1180 }] }, slip: 'cash' },
      line_items: [{ particulars: 'Control item', quantity: 1, unit: 'nos', price: 1180, total: 1180, gst_rate: 18 }] };
    /* a counter (walk-in) bill reaches the books only when its DAY is closed: the counter's day-summary chit (business_json.summary { period: 'day', key, till }) posts that day. The door is the till's own: bill, then day close. */
    const daySummary = { recipients: [{ self: true, name: 'self' }], purpose: 'general', subject: 'Day summary 2026-10-20 ' + RUN, manual_subject: 'Day summary 2026-10-20 ' + RUN, client_ref: 'ts-day-' + RUN,
      business_json: { summary: { period: 'day', key: '2026-10-20', till: { id: 'C1', name: 'Counter 1' }, summarised_at: '2026-10-20T16:00:00.000Z', totals: { bills: 1, count: 1, total: 1180 } } }, line_items: [] };
    let closed = null;
    const control = await measure('0 CONTROL chit sale (1,180.00, 20 Oct, day closed)', OCT, async () => { const sent = await own('POST', '/api/chits/send', chitBody); closed = await own('POST', '/api/chits/send', daySummary); return sent; });
    ok('setup: the counter bill and its day summary are sent (200 each)', control.said.status === 200 && closed && closed.status === 200, JSON.stringify([control.said.status, closed && closed.status, closed && closed.body]).slice(0, 500));
    const alive = near(control.books.cgst, 90) && near(control.books.sgst, 90);
    ok('setup: the control moved the books by exactly 1,000.00 taxable, CGST 90.00, SGST 90.00 (a dead control stops the run here)', alive, JSON.stringify([control.books, closed && closed.body]).slice(0, 500));
    if (!alive) { console.log('  STOP: the control sale did not reach the books, so no return figure below proves anything'); return R.finish(); }
    counted(control, 1000, 90);

    /* the two customers, through the real door */
    const withGstin = await own('POST', '/api/relationships/customers', { name: 'Kaveri Traders ' + RUN, gstin: BUYER_GSTIN });
    const withoutGstin = await own('POST', '/api/relationships/customers', { name: 'Walk-in Buyer ' + RUN });
    const idOf = (r) => r.body && r.body.customer && r.body.customer.customer_identity_id;
    ok('setup: the two customers are added (200, an id each)', idOf(withGstin) && idOf(withoutGstin), JSON.stringify([withGstin.status, withGstin.body, withoutGstin.status, withoutGstin.body]));
    const invoice = (id, ref, date, gross) => ({ kind: 'sale_invoice', customer: id, doc_no: ref, date, price_includes_tax: true, lines: [{ name: 'Goods ' + ref, qty: 1, unit_price: gross, gst_rate: 18 }], client_ref: ref + ':' + RUN });

    /* A typed invoice, customer with a GSTIN: COUNTED, B2B under the buyer's number, numbered TYP-A */
    let entryA = null;
    const A = await measure('A typed invoice TYP-A (customer with GSTIN, 8 Oct)', OCT, async () => { const r = await own('POST', '/api/books/events', invoice(idOf(withGstin), 'TYP-A', '2026-10-08', 11800)); entryA = r.body && r.body.entry_id; return r; });
    ok('setup: TYP-A posts (200, an entry)', A.said.status === 200 && entryA, JSON.stringify([A.said.status, A.said.body]));
    counted(A, 10000, 900);
    const afterA = await snap(OCT), b2bText = JSON.stringify(afterA.one.body && afterA.one.body.b2b);
    ok('A is B2B under the buyer GSTIN with its own number TYP-A (not a made-up one)', b2bText.includes(BUYER_GSTIN) && b2bText.includes('TYP-A'), b2bText);

    /* B typed invoice, customer with no GSTIN: COUNTED, B2CS */
    const B = await measure('B typed invoice TYP-B (customer with NO GSTIN, 9 Oct)', OCT, () => own('POST', '/api/books/events', invoice(idOf(withoutGstin), 'TYP-B', '2026-10-09', 2360)));
    ok('setup: TYP-B posts (200)', B.said.status === 200, JSON.stringify([B.said.status, B.said.body]));
    counted(B, 2000, 180);

    /* C bank sale with GST: the door refuses it in India and PR 1 does not open it */
    const C = await measure('C bank sale with GST (12 Oct)', OCT, () => own('POST', '/api/books/events', { kind: 'bank_sale', date: '2026-10-12', amount: 3000, into: 'bank', tax_rate: 18, output_tax_minor: 54000, output_tax_heads_minor: { cgst: 27000, sgst: 27000 }, place_of_supply: '29', client_ref: 'ts-bank-sale-' + RUN, narration: 'Card takings, typed' }));
    const cPosted = C.said.status === 200;
    if (cPosted) named(C, 270);
    else ok('C: the bank sale with GST is still refused in India (Athi Q3: opened only with the reader that counts it), in words, and moved nothing', near(C.books.cgst, 0) && near(C.g1.camt, 0) && !!(C.said.body && (C.said.body.detail || C.said.body.message || C.said.body.error)), JSON.stringify(C.said.body));

    /* D bank income with output GST and NO rate: the door asks the rate and posts nothing (IN-new-5 PR 2, rule 2) */
    const Dd = await measure('D bank income with GST, no rate (other_income, 14 Oct)', OCT, () => own('POST', '/api/books/events', { kind: 'other_income', class: 'sundry_income', date: '2026-10-14', amount: 1500, into: 'bank', output_tax_minor: 27000, output_tax_heads_minor: { cgst: 13500, sgst: 13500 }, place_of_supply: '29', client_ref: 'ts-income-' + RUN, narration: 'Bank statement: sundry receipt' }));
    ok('D: the door asks the GST rate in words (400) and posts nothing: books and returns do not move', Dd.said.status === 400 && /rate/i.test(JSON.stringify(Dd.said.body)) && near(Dd.books.cgst, 0) && near(Dd.g1.camt, 0) && near(Dd.g3.camt, 0), JSON.stringify([Dd.said.status, Dd.said.body, Dd.books]));

    /* F and G: typed sale invoices with NO invoice number (doc_no left out). Athi 24 Dec 2026 (PM/ATHI-DECISIONS.md): the post gives each the next number of the seller's invoice series and the return COUNTS it:
       F in B2B under that number, G in B2CS, both in 3.1(a) and the ledger, and Table 13 (doc_issue) gains the one series they make. No client key and no entry number ever stands in for the number. */
    /** the number on the customer's bill for one typed invoice (party_item.ref, by the entry's source_ref): the carried value the GSTR-1 row is compared with */
    const billNumberOf = async (ref) => (await S.withEntity(M.id, (h) => h.query(`SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id AND e.entity_id = p.entity_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref_kind = 'bill'`, [M.id, 'ev:sale_invoice:' + ref + ':' + RUN]))).rows.map((row) => row.ref);
    /** table 13 as a comparable list: every series row with its nature, without its position (a new series may sort before an old one) */
    const seriesOf = (one) => ((one.body && one.body.doc_issue && one.body.doc_issue.doc_det) || []).reduce((all, group) => all.concat((group.docs || []).map((row) => JSON.stringify([group.doc_typ, row.from, row.to, row.totnum, row.cancel, row.net_issue]))), []).sort();
    const noNumberBody = (id, ref, date, gross) => ({ kind: 'sale_invoice', customer: id, date, price_includes_tax: true, lines: [{ name: 'Goods ' + ref, qty: 1, unit_price: gross, gst_rate: 18 }], client_ref: ref + ':' + RUN });
    const docsBefore = seriesOf((await snap(OCT)).one);
    const F = await measure('F typed invoice with NO number (customer with GSTIN, 15 Oct)', OCT, () => own('POST', '/api/books/events', noNumberBody(idOf(withGstin), 'NONUM-F', '2026-10-15', 1180)));
    ok('setup: F posts (200)', F.said.status === 200, JSON.stringify([F.said.status, F.said.body]));
    counted(F, 1000, 90);
    const G = await measure('G typed invoice with NO number (customer with no GSTIN, 16 Oct)', OCT, () => own('POST', '/api/books/events', noNumberBody(idOf(withoutGstin), 'NONUM-G', '2026-10-16', 590)));
    ok('setup: G posts (200)', G.said.status === 200, JSON.stringify([G.said.status, G.said.body]));
    counted(G, 500, 45);
    const afterFG = await snap(OCT), oneText = JSON.stringify(afterFG.one.body);
    const numberF = await billNumberOf('NONUM-F'), numberG = await billNumberOf('NONUM-G');
    ok('F and G are numbered from the one invoice series, in the year of their own day: 26-27/0001 then 26-27/0002 (the hand figure; A and B typed their own number and took none)', numberF.length === 1 && numberG.length === 1 && numberF[0] === '26-27/0001' && numberG[0] === '26-27/0002', JSON.stringify([numberF, numberG]));
    const rowsOfBuyer = (((afterFG.one.body && afterFG.one.body.b2b) || []).find((group) => group.ctin === BUYER_GSTIN) || {}).inv || [];
    const rowF = rowsOfBuyer.filter((row) => row.inum === numberF[0]);
    ok('F: the GSTR-1 B2B row under the buyer GSTIN carries the SAME number as the customer\'s bill, once, dated 15-10-2026, invoice value 1,180.00', numberF.length === 1 && rowF.length === 1 && rowF[0].idt === '15-10-2026' && near(rowF[0].val, 1180), JSON.stringify([numberF, rowsOfBuyer]).slice(0, 600));
    ok('G (no GSTIN) is in B2CS, never in B2B: its number is on no B2B row', numberG.length === 1 && !JSON.stringify(afterFG.one.body && afterFG.one.body.b2b).includes(JSON.stringify(numberG[0])), JSON.stringify([numberG, afterFG.one.body && afterFG.one.body.b2cs]).slice(0, 600));
    ok('F and G: no stand-in number reaches GSTR-1 (no ev:, no T000, no JV/, no typed-, no NONUM client key)', !/ev:sale_invoice|"T0000|JV\/|typed-|NONUM/.test(oneText), oneText.slice(0, 400));
    const seriesFG = JSON.stringify(['Invoices for outward supply', numberF[0], numberG[0], 2, 0, 2]), docsAfter = seriesOf(afterFG.one);
    ok('Table 13 (doc_issue) gains exactly the one series F and G make (from F to G, 2 issued, 0 cancelled, 2 net) and every earlier row is as it was', docsAfter.includes(seriesFG) && !docsBefore.includes(seriesFG) && JSON.stringify(docsAfter.filter((row) => row !== seriesFG)) === JSON.stringify(docsBefore), JSON.stringify([docsBefore, docsAfter]));

    /* E credit note against A in a LATER month: November. NOT counted; October keeps A */
    const E = await measure('E credit note against TYP-A (reverse door, 5 Nov: a later month)', NOV, () => own('POST', '/api/books/entries/' + entryA + '/reverse', { reason: 'Credit note: goods returned', date: '2026-11-05' }));
    ok('setup: the credit note posts (200)', E.said.status === 200 && E.said.body && E.said.body.ok !== false, JSON.stringify([E.said.status, E.said.body]));
    ok('E: the books carry the credit note in November (Dr CGST 900, SGST 900) and the returns of November do not move (PR 1 does not count credit notes)', near(E.books.cgst, -900) && near(E.books.sgst, -900) && near(E.g3.camt, 0) && near(E.led.cgst, 0), JSON.stringify([E.books, E.g3, E.led]));

    /* the two months, whole */
    const oct = await snap(OCT), nov = await snap(NOV);
    console.log('  OCTOBER books (minor) ' + JSON.stringify(oct.books) + ' | 3.1(a) ' + show(oct.b3) + ' | ledger ' + JSON.stringify(oct.ledger) + ' | GSTR-1 outward ' + show(oct.outward));
    console.log('  NOVEMBER books (minor) ' + JSON.stringify(nov.books) + ' | 3.1(a) ' + show(nov.b3) + ' | ledger ' + JSON.stringify(nov.ledger));
    const octTax = 90 + 900 + 180 + 90 + 45 + (cPosted ? 270 : 0);
    ok('OCTOBER the books: output CGST and SGST are each ' + octTax + ' (the hand figure)', totalOf(oct.books, 'cgst') === octTax * 100 && totalOf(oct.books, 'sgst') === octTax * 100 && totalOf(oct.books, 'igst') === 0, JSON.stringify(oct.books));
    ok('OCTOBER 3.1(a) = control + A + B + F + G: 14,500.00 taxable, CGST 1,305.00, SGST 1,305.00 (the chit once, each typed sale once)', near(oct.b3.txval, 14500) && near(oct.b3.camt, 1305) && near(oct.b3.samt, 1305), JSON.stringify(oct.b3));
    ok('OCTOBER GSTR-1 outward (B2B + B2CL + B2CS) is the same 14,500.00 / 1,305.00 / 1,305.00', near(oct.outward.txval, 14500) && near(oct.outward.camt, 1305) && near(oct.outward.samt, 1305), JSON.stringify(oct.outward));
    ok('OCTOBER the ledger output equals 3.1(a) (CGST 1,305.00)', near(oct.ledger.cgst, 1305) && near(oct.ledger.sgst, 1305), JSON.stringify(oct.ledger));
    ok('OCTOBER the return says what it counts: typed_in_return 4 invoices (A, B, F, G), taxable 1,350,000 minor, CGST and SGST 121,500 minor each; the two to a registered buyer (A, F) carry no HSN', oct.counted && oct.counted.entries === 4 && oct.counted.taxable_minor === 1350000 && oct.counted.tax_minor.cgst === 121500 && oct.counted.tax_minor.sgst === 121500 && oct.counted.b2b_no_hsn === 2, JSON.stringify(oct.counted));
    /* F and G are numbered and counted (Athi 24 Dec), so nothing typed in October is left out and the notice is null. Only a bank sale that posted (never in India today) would be named: 1 entry, 27000 minor per head, no rated sales line so taxable null. */
    const wantEntries = cPosted ? 1 : 0;
    if (cPosted) ok('OCTOBER typed_not_in_return names only the bank sale (1 entry, 27000 minor per head, no entry named for a missing number)', oct.notice && oct.notice.checked === true && oct.notice.entries === 1 && oct.notice.credit_notes === 0 && oct.notice.no_number_entries === 0 && oct.notice.tax_minor.cgst === 27000 && oct.notice.tax_minor.sgst === 27000 && oct.notice.taxable_minor === null, JSON.stringify(oct.notice));
    else ok('OCTOBER typed_not_in_return is null: nothing typed is left out of the return (F and G are numbered and counted)', oct.notice === null, JSON.stringify(oct.notice));
    ok('NOVEMBER 3.1(a) is 0 (the credit note is NOT counted by PR 1) and the notice names it: 1 entry, 1 credit note, -90000 minor per head', near(nov.b3.camt, 0) && nov.notice && nov.notice.entries === 1 && nov.notice.credit_notes === 1 && nov.notice.tax_minor.cgst === -90000 && nov.notice.tax_minor.sgst === -90000 && /stays in the month it was posted/.test(nov.notice.words), JSON.stringify([nov.b3, nov.notice]));

    /* THE CHECK WITHOUT HAND FIGURES: per month, per head, in minor units: books output tax = GSTR-3B output + what the notice names (net) */
    const reconcile = (snapOf) => ['cgst', 'sgst'].map((head) => {
      const booksMinor = totalOf(snapOf.books, head), returnMinor = Math.round(snapOf.b3[head === 'cgst' ? 'camt' : 'samt'] * 100), namedMinor = snapOf.notice && snapOf.notice.tax_minor ? snapOf.notice.tax_minor[head] : 0;
      return { head, books: booksMinor, returned: returnMinor, named: namedMinor, gap: booksMinor - returnMinor - namedMinor };
    });
    [oct, nov].forEach((snapOf) => {
      const rows = reconcile(snapOf);
      console.log('  CHECK ' + snapOf.month + ' books = 3.1(a) + named (minor): ' + JSON.stringify(rows) + ' | books by bucket ' + JSON.stringify(snapOf.books));
      ok(snapOf.month + ': books output tax = GSTR-3B output + what the notice names, for every head (gap 0)', rows.every((row) => row.gap === 0), JSON.stringify(rows));
      ok(snapOf.month + ': the books side holds NOTHING in "everything else" (no new source kind hides in the figure)', HEADS.every((head) => snapOf.books.other[head] === 0), JSON.stringify(snapOf.books.other));
    });
    ok('OCTOBER the chit bucket equals the control chit\'s own figure (CGST 9000 minor)', oct.books.chit.cgst === 9000 && oct.books.chit.sgst === 9000, JSON.stringify(oct.books.chit));

    /* what the shop is told, printed whole for the first run */
    const told = { oct_notice: oct.notice, oct_counted: oct.counted, nov_notice: nov.notice, g1_cb_warnings: oct.one.body && oct.one.body._cb && oct.one.body._cb.warnings, g1_cb_not_in_books: oct.one.body && oct.one.body._cb && oct.one.body._cb.not_in_books, g3_note: oct.three.body && oct.three.body._cb && oct.three.body._cb.note };
    console.log('  TOLD ' + JSON.stringify(told, null, 1).slice(0, 2500));
    ['GSTR-1', 'GSTR-3B'].forEach((form, at) => {
      const cb = (at ? oct.three : oct.one).body && (at ? oct.three : oct.one).body._cb;
      const left = cb && cb.typed_not_in_return ? cb.typed_not_in_return.entries : 0; /* nothing left out: the notice is absent or null, as on the ledger */
      ok(form + ' _cb carries the same typed_in_return (4 invoices) and typed_not_in_return (' + wantEntries + ' left out) as the ledger', cb && cb.typed_in_return && cb.typed_in_return.entries === 4 && left === wantEntries, JSON.stringify([cb && cb.typed_in_return, cb && cb.typed_not_in_return]));
    });

    /* H and I (CNFOLLOW-1224, the India limit of api #2087): the shop TYPES the series' next number, 26-27/0003, on an invoice (F and G took 0001 and 0002); the next invoice with NO number must be given 0004, never 0003 again.
       After the month checks above, so their hand figures stand; each is measured by its own before/after. */
    const TYPED_NEXT = '26-27/0003', HAND_AFTER = '26-27/0004';
    const H = await measure('H typed invoice numbered ' + TYPED_NEXT + ' by the shop (customer with GSTIN, 17 Oct)', OCT, () => own('POST', '/api/books/events', Object.assign(invoice(idOf(withGstin), 'TYP-H', '2026-10-17', 4720), { doc_no: TYPED_NEXT })));
    ok('setup: H posts (200)', H.said.status === 200, JSON.stringify([H.said.status, H.said.body]));
    counted(H, 4000, 360);
    const I = await measure('I typed invoice with NO number, after ' + TYPED_NEXT + ' was typed (customer with GSTIN, 18 Oct)', OCT, () => own('POST', '/api/books/events', noNumberBody(idOf(withGstin), 'NONUM-I', '2026-10-18', 7080)));
    ok('setup: I posts (200)', I.said.status === 200, JSON.stringify([I.said.status, I.said.body]));
    counted(I, 6000, 540);
    const afterHI = await snap(OCT);
    const numberH = await billNumberOf('TYP-H'), numberI = await billNumberOf('NONUM-I');
    ok('H keeps the number the shop typed (' + TYPED_NEXT + ') and I is given the one after it (' + HAND_AFTER + '), never ' + TYPED_NEXT + ' again', numberH.length === 1 && numberH[0] === TYPED_NEXT && numberI.length === 1 && numberI[0] === HAND_AFTER, JSON.stringify([numberH, numberI]));
    const everyInum = ((afterHI.one.body && afterHI.one.body.b2b) || []).reduce((all, group) => all.concat((group.inv || []).map((row) => row.inum)), []);
    console.log('  GSTR-1 B2B inum ' + JSON.stringify(everyInum));
    ok('GSTR-1 B2B: every inum is there ONCE (no invoice number is reported twice)', everyInum.length > 0 && new Set(everyInum).size === everyInum.length, JSON.stringify(everyInum));
    const rowsHI = (((afterHI.one.body && afterHI.one.body.b2b) || []).find((group) => group.ctin === BUYER_GSTIN) || {}).inv || [];
    const rowH = rowsHI.filter((row) => row.inum === numberH[0]), rowI = rowsHI.filter((row) => row.inum === numberI[0]);
    ok('H: one B2B row under the SAME number as its bill, dated 17-10-2026, invoice value 4,720.00', numberH.length === 1 && rowH.length === 1 && rowH[0].idt === '17-10-2026' && near(rowH[0].val, 4720), JSON.stringify([numberH, rowH]));
    ok('I: one B2B row under the SAME number as its bill, dated 18-10-2026, invoice value 7,080.00', numberI.length === 1 && rowI.length === 1 && rowI[0].idt === '18-10-2026' && near(rowI[0].val, 7080), JSON.stringify([numberI, rowI]));
  } finally { server.close(); }
  R.finish();
}
main().catch((e) => { console.error(e); process.exit(2); });
