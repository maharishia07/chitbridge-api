'use strict';
/**
 * tests/in-typed-sales-gstr1.realstack.cjs - IN-new-5 (RED PROOF, nothing fixed) on a REAL Postgres as cb_app (RLS on), through the real doors: does a sale typed into the books reach GSTR-1, GSTR-3B 3.1(a) and /api/tax/ledger?
 * Reading, not running, says no: both returns are built from CHITS (lib/tax-copy.js ledgerFor: copiesFor + the off-rail PURCHASES of lib/offrail-itc.js); `sale_invoice` appears nowhere in tax-copy, tax-lines, tax-return-docs or routes/tax.js.
 * A registered India shop (regular, GSTIN of state 29, same state as every customer: CGST + SGST, 18% included), ALL in October 2026, each amount different so every figure traces:
 *   0 CONTROL  an ordinary counter sale as a CHIT (POST /api/chits/send, billed 20 Oct, one line gross 1,180.00 at 18%, walk-in)
 *   A  typed invoice TYP-A to a customer WITH a GSTIN (kind sale_invoice, 8 Oct, gross 11,800.00 included)
 *   B  typed invoice TYP-B to a customer with NO GSTIN (kind sale_invoice, 9 Oct, gross 2,360.00 included)
 *   C  a bank sale with GST (kind bank_sale, 12 Oct, net 3,000.00, tax 540.00 as heads 270.00 + 270.00)
 *   D  bank income with GST (kind other_income class sundry_income, 14 Oct, net 1,500.00, tax 270.00 as heads 135.00 + 135.00)
 *   E  a credit note against A (the entry's own reversal door, 28 Oct: the whole of A)
 * HAND FIGURES (taxable = gross x 100 / 118, tax = gross - taxable, split in two equal halves; rupees)
 *   doc      taxable    CGST     SGST    books output GST (Cr)            GSTR-1 where it belongs                      3B 3.1(a) adds
 *   0 chit    1,000.00    90.00    90.00  Cr output_cgst 90 / output_sgst 90   B2CS (walk-in, state 29, 18%)               txval 1,000  camt 90  samt 90      (a counter bill posts only when its DAY is closed: the test sends the day summary after the bill; setup STOPS the run unless the books moved by exactly 90 / 90)
 *   A        10,000.00   900.00   900.00  Cr 900 / 900                          B2B under the customer's GSTIN, inv value 11,800   txval 10,000 camt 900 samt 900
 *   B         2,000.00   180.00   180.00  Cr 180 / 180                          B2CS (no GSTIN, within the state, under the B2CL limit)  txval 2,000 camt 180 samt 180
 *   C         3,000.00   270.00   270.00  Cr 270 / 270  IF THE DOOR POSTS IT    NOT SURE which section (a day's takings: B2CS likely): only presence and amount are asserted   3,000 / 270 / 270
 *             GUESS: the door REFUSES it in India (books-bank-in-income-output.test.cjs:98 asserts bank_sale stays single-head and refuses heads). Then it is not a document; the refusal's words are printed.
 *   D         1,500.00   135.00   135.00  Cr 135 / 135                          NOT SURE which section (no invoice, no buyer): only presence and amount are asserted   1,500 / 135 / 135
 *   E (CN on A) -10,000 -900 -900  Dr 900 / 900 (net of A: 0)                    CDNR under the customer's GSTIN: note value 11,800 (taxable 10,000, 900 / 900)    3.1(a) LESS txval 10,000 camt 900 samt 900 (GUESS: the engine nets a credit note out of 3.1(a))
 *   HSN table: one row per HSN/rate of the outward documents; typed lines carry no HSN, so the row (if any) is read, not asserted. DOCUMENTS issued (doc_issue): the chit's number only; the typed numbers TYP-A/TYP-B are not asserted (SURE only that a typed document is not a chit).
 * BOOKS FINAL (if C is refused): Output CGST = 90 + 900 + 180 + 135 - 900 = 405.00; Output SGST the same 405.00; Output IGST 0. If C posts: 675.00 each.
 * RETURN FINAL (what the returns SHOULD say, the same as the books): 3.1(a) camt = samt = the books' output CGST/SGST; ledger.output.cgst/sgst the same.
 * EXPECTED RED (reading the code): every typed document (A, B, C-if-posted, D) is MISSING from GSTR-1, 3.1(a) and the ledger; the credit note E too (its original never counted: nothing to net). 0 (the chit) is IN and counted ONCE. The books' figures are GREEN.
 * HOW EACH DOCUMENT IS MEASURED: the three returns for October are read BEFORE and AFTER each door; the difference is that document's contribution (no section guessing; the sections that moved are printed).
 * WHAT THE SHOP IS TOLD: ledger.not_in_books / dropped / reversed / expense_no_tax, the GSTR-1 _cb (warnings, not_in_books) and the GSTR-3B _cb (warnings, note) are printed; the assertion is that SOME answer names the typed documents (by number or amount) or says that the books hold sales the return does not.
 * GUESSES TO WATCH ON THE FIRST RUN: the chit door under the stand-in sign-in (POST /api/chits/send may want more than x-test-as) · chit prices included or added · the credit note door (reverse is the only customer credit door found for a typed invoice) · bank_sale refused in India ·
 *   the shape of ledger.output (rupees by head assumed) · 3B netting a credit note · the customer door's GSTIN check (a PAN-shaped number with a true check character).
 * Throwaway database only. NOT RUN on the laptop (hook): run on a booked SIT box.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/in-typed-sales-gstr1.realstack.cjs
 * CARD      14-accounting/gst-returns
 */
const S = require('./lib/in-realstack-shop.cjs');
const R = S.rig('ts');
const { RUN, ok } = R;
const SHOP_GSTIN = S.gstin('29', 'AABCH4400A'), BUYER_GSTIN = S.gstin('29', 'AAKCC1234D');
const MONTH = '2026-10';
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const money = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

/** every object under a node that holds a `txval` and no deeper one: the rows of any GSTR section, whatever its nesting (b2b inv.itms.itm_det, b2cs rows, cdnr nt.itms.itm_det, hsn.data rows) */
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
const OUTWARD = ['b2b', 'b2cl', 'b2cs'], NOTES = ['cdnr', 'cdnur'];
const together = (json, names) => names.reduce((t, name) => { const s = sumOf(json && json[name]); return { txval: t.txval + s.txval, camt: t.camt + s.camt, samt: t.samt + s.samt, iamt: t.iamt + s.iamt }; }, { txval: 0, camt: 0, samt: 0, iamt: 0 });
const minus = (after, before) => ({ txval: after.txval - before.txval, camt: after.camt - before.camt, samt: after.samt - before.samt });
const showFig = (f) => f.txval + ' / ' + f.camt + ' / ' + f.samt;

async function booksOutput(M) {
  const r = await S.withEntity(M.id, (h) => h.query(
    `SELECT a.role, COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS minor
       FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
      WHERE e.entity_id = $1 AND a.role IN ('output_cgst', 'output_sgst', 'output_igst') AND to_char(e.posting_date, 'YYYY-MM-DD') <= '2026-10-31' GROUP BY a.role`, [M.id]));
  const by = {};
  r.rows.forEach((row) => { by[row.role] = Number(row.minor) / 100; });
  return { cgst: by.output_cgst || 0, sgst: by.output_sgst || 0, igst: by.output_igst || 0 };
}

async function main() {
  const M = await R.business('m');
  const server = await R.serve({ '/api/books': 'books.js', '/api/tax': 'tax.js', '/api/relationships': 'relationships.js', '/api/chits': 'chits.js' });
  try {
    await R.registered(M, SHOP_GSTIN);
    const own = (method, route, b) => R.call(S.ownerOf(M), method, route, b);
    ok('setup: the ledger is on for a registered India shop', (await own('POST', '/api/books/enable', {})).status === 200);

    const snap = async () => {
      const [one, three, led, books] = await Promise.all([own('GET', '/api/tax/gstr?month=' + MONTH + '&form=gstr1'), own('GET', '/api/tax/gstr?month=' + MONTH + '&form=gstr3b'), own('GET', '/api/tax/ledger?month=' + MONTH), booksOutput(M)]);
      const out = (led.body && led.body.output) || {};
      return { one, three, led, books,
        outward: together(one.body, OUTWARD), notes: together(one.body, NOTES), hsn: sumOf(one.body && one.body.hsn), b3: sumOf(three.body && three.body.sup_details && three.body.sup_details.osup_det),
        ledger: { cgst: Number(out.cgst || 0), sgst: Number(out.sgst || 0), igst: Number(out.igst || 0) },
        sections: Object.keys(one.body || {}).filter((k) => ['b2b', 'b2cl', 'b2cs', 'cdnr', 'cdnur'].includes(k)).map((k) => [k, sumOf(one.body[k]).txval]) };
    };
    const first = await snap();
    ok('setup: GSTR-1, GSTR-3B and the ledger answer 200 for an empty October', first.one.status === 200 && first.three.status === 200 && first.led.status === 200, JSON.stringify([first.one.status, first.three.status, first.led.status, first.one.body]));

    /* one document: its door, then before/after of the books and the three returns */
    const measure = async (name, hand, door) => {
      const before = await snap(), said = await door();
      let after = await snap();
      for (let tries = 0; tries < 12 && name.startsWith('0') && near(after.books.cgst, before.books.cgst); tries++) { await new Promise((r) => setTimeout(r, 500)); after = await snap(); } /* the chit's entry is written a moment after the send */
      return { name, hand, said, before, after, books: { cgst: after.books.cgst - before.books.cgst, sgst: after.books.sgst - before.books.sgst },
        g1: minus(after.outward, before.outward), cn: minus(after.notes, before.notes), g3: minus(after.b3, before.b3), led: { cgst: after.ledger.cgst - before.ledger.cgst, sgst: after.ledger.sgst - before.ledger.sgst },
        moved: after.sections.filter(([k, v]) => v !== ((before.sections.find(([bk]) => bk === k) || [0, 0])[1])).map(([k]) => k) };
    };
    const verdict = (m, want, kind) => {
      const got = kind === 'cn' ? m.cn : m.g1, g3want = want.g3 || want.g1;
      const g1ok = near(got.txval, want.g1.txval) && near(got.camt, want.g1.camt) && near(got.samt, want.g1.samt);
      const g3ok = near(m.g3.txval, g3want.txval) && near(m.g3.camt, g3want.camt) && near(m.g3.samt, g3want.samt);
      const ledOk = near(m.led.cgst, want.led.cgst) && near(m.led.sgst, want.led.sgst);
      return { g1ok, g3ok, ledOk, text: (g1ok && g3ok && ledOk) ? 'in the return' : (!got.txval && !m.g3.txval && !m.led.cgst) ? 'missing' : 'in the return, but not as expected' };
    };
    const line = (m, want, v, kind) => console.log('  DOC ' + m.name + ' | ' + m.hand + '\n      books Cr CGST/SGST exp ' + want.books.cgst + ' / ' + want.books.sgst + ' got ' + money(m.books.cgst) + ' / ' + money(m.books.sgst)
      + '\n      GSTR-1 ' + (kind === 'cn' ? 'credit notes' : 'outward') + ' txval/cgst/sgst exp ' + showFig(want.g1) + ' got ' + showFig(kind === 'cn' ? m.cn : m.g1) + ' (sections moved: ' + (m.moved.join(', ') || 'none') + ')'
      + '\n      GSTR-3B 3.1(a) exp ' + showFig(want.g3 || want.g1) + ' got ' + showFig(m.g3) + '\n      ledger output cgst/sgst exp ' + want.led.cgst + ' / ' + want.led.sgst + ' got ' + money(m.led.cgst) + ' / ' + money(m.led.sgst) + '\n      => ' + v.text.toUpperCase());
    const check = (m, want, kind) => {
      const v = verdict(m, want, kind);
      line(m, want, v, kind);
      ok(m.name + ': the books carry exactly its output GST (Cr CGST ' + want.books.cgst + ', SGST ' + want.books.sgst + ')', near(m.books.cgst, want.books.cgst) && near(m.books.sgst, want.books.sgst), JSON.stringify(m.books));
      ok(m.name + ': GSTR-1 ' + (kind === 'cn' ? 'credit notes (CDNR/CDNUR)' : 'outward (B2B/B2CL/B2CS)') + ' carry it (' + showFig(want.g1) + ')', v.g1ok, JSON.stringify(kind === 'cn' ? m.cn : m.g1));
      ok(m.name + ': GSTR-3B 3.1(a) carries it (' + showFig(want.g3 || want.g1) + ')', v.g3ok, JSON.stringify(m.g3));
      ok(m.name + ': /api/tax/ledger output carries it (CGST ' + want.led.cgst + ', SGST ' + want.led.sgst + ')', v.ledOk, JSON.stringify(m.led));
      return v;
    };
    const fig = (txval, tax) => ({ txval, camt: tax, samt: tax });
    const D = (txval, tax) => ({ g1: fig(txval, tax), g3: fig(txval, tax), led: { cgst: tax, sgst: tax }, books: { cgst: tax, sgst: tax } });

    /* 0 CONTROL: a counter sale as a chit, billed in October */
    const chitBody = { recipients: [{ self: true, name: 'self' }], purpose: 'order', subject: 'Counter sale ' + RUN, manual_subject: 'Counter sale ' + RUN, client_ref: 'ts-chit-' + RUN,
      business_json: { customer: { name: 'Walk-in' }, till: { id: 'C1', name: 'Counter 1', host: 'browser' }, bill_no: 'TS-C-' + RUN, billed_at: '2026-10-20T06:30:00.000Z', payment: { mode: 'cash', paid: 1180, change: 0, parts: [{ how: 'cash', amount: 1180 }] }, slip: 'cash' },
      line_items: [{ particulars: 'Control item', quantity: 1, unit: 'nos', price: 1180, total: 1180, gst_rate: 18 }] };
    /* a counter (walk-in) bill reaches the books only when its DAY is closed (lib/books-hooks.js postWalkinChit :1887 answers "waiting: day close" and logs books.walkin-waiting-day-close): the counter's day-summary chit
       (business_json.summary { period: 'day', key, till }) is what posts that day (daySummaryVerdict :749, postDayChit :1859). The first run sent the bill alone, so the books never moved. The door is the till's own: bill, then day close. */
    const daySummary = { recipients: [{ self: true, name: 'self' }], purpose: 'general', subject: 'Day summary 2026-10-20 ' + RUN, manual_subject: 'Day summary 2026-10-20 ' + RUN, client_ref: 'ts-day-' + RUN,
      business_json: { summary: { period: 'day', key: '2026-10-20', till: { id: 'C1', name: 'Counter 1' }, summarised_at: '2026-10-20T16:00:00.000Z', totals: { bills: 1, count: 1, total: 1180 } } }, line_items: [] };
    let closed = null;
    const control = await measure('0 CONTROL chit sale (1,180.00, 20 Oct, day closed)', 'hand: taxable 1,000 + 90 + 90 (18% included)', async () => { const sent = await own('POST', '/api/chits/send', chitBody); closed = await own('POST', '/api/chits/send', daySummary); return sent; });
    ok('setup: the counter bill and its day summary are sent (200 each)', control.said.status === 200 && closed && closed.status === 200, JSON.stringify([control.said.status, closed && closed.status, closed && closed.body]).slice(0, 500));
    const alive = near(control.books.cgst, 90) && near(control.books.sgst, 90);
    ok('setup: the control moved the books by exactly 1,000.00 taxable, CGST 90.00, SGST 90.00 (a dead control stops the run here)', alive, JSON.stringify([control.books, closed && closed.body]).slice(0, 500));
    if (!alive) { console.log('  STOP: the control sale did not reach the books, so no return figure below proves anything'); return R.finish(); }
    const cWant = D(1000, 90);
    check(control, cWant, 'out');
    ok('0 CONTROL: counted ONCE (GSTR-1 outward is 1,000.00 / 90.00 / 90.00, once, not twice)', near(control.g1.txval, 1000) && near(control.g1.camt, 90) && near(control.g1.samt, 90), JSON.stringify([control.g1, control.books]));

    /* the two customers, through the real door */
    const withGstin = await own('POST', '/api/relationships/customers', { name: 'Kaveri Traders ' + RUN, gstin: BUYER_GSTIN });
    const withoutGstin = await own('POST', '/api/relationships/customers', { name: 'Walk-in Buyer ' + RUN });
    const idOf = (r) => r.body && r.body.customer && r.body.customer.customer_identity_id;
    ok('setup: the two customers are added (200, an id each)', idOf(withGstin) && idOf(withoutGstin), JSON.stringify([withGstin.status, withGstin.body, withoutGstin.status, withoutGstin.body]));
    const invoice = (id, ref, date, gross) => ({ kind: 'sale_invoice', customer: id, doc_no: ref, date, price_includes_tax: true, lines: [{ name: 'Goods ' + ref, qty: 1, unit_price: gross, gst_rate: 18 }], client_ref: ref + ':' + RUN });

    /* A typed invoice, customer with a GSTIN */
    let entryA = null;
    const A = await measure('A typed invoice TYP-A (customer with GSTIN, 8 Oct)', 'hand: taxable 10,000 + 900 + 900, B2B', async () => { const r = await own('POST', '/api/books/events', invoice(idOf(withGstin), 'TYP-A', '2026-10-08', 11800)); entryA = r.body && r.body.entry_id; return r; });
    ok('setup: TYP-A posts (200, an entry)', A.said.status === 200 && entryA, JSON.stringify([A.said.status, A.said.body]));
    check(A, D(10000, 900), 'out');

    /* B typed invoice, customer with no GSTIN */
    const B = await measure('B typed invoice TYP-B (customer with NO GSTIN, 9 Oct)', 'hand: taxable 2,000 + 180 + 180, B2CS', () => own('POST', '/api/books/events', invoice(idOf(withoutGstin), 'TYP-B', '2026-10-09', 2360)));
    ok('setup: TYP-B posts (200)', B.said.status === 200, JSON.stringify([B.said.status, B.said.body]));
    check(B, D(2000, 180), 'out');

    /* C bank sale with GST: the door may refuse it in India (said) */
    const C = await measure('C bank sale with GST (12 Oct)', 'hand: taxable 3,000 + 270 + 270 (section NOT SURE: only presence and amount)', () => own('POST', '/api/books/events', { kind: 'bank_sale', date: '2026-10-12', amount: 3000, into: 'bank', tax_rate: 18, output_tax_minor: 54000, output_tax_heads_minor: { cgst: 27000, sgst: 27000 }, place_of_supply: '29', client_ref: 'ts-bank-sale-' + RUN, narration: 'Card takings, typed' }));
    if (C.said.status === 200) check(C, D(3000, 270), 'out');
    else {
      console.log('  DOC ' + C.name + ' | the door REFUSED it (' + C.said.status + '): ' + JSON.stringify(C.said.body).slice(0, 300) + '\n      => NO DOCUMENT (a bank sale with GST cannot be recorded in India from here; not a return gap, a door gap)');
      ok('C: a refused bank sale moved nothing in the books or the returns, and said why in words', near(C.books.cgst, 0) && near(C.g1.txval, 0) && !!(C.said.body && (C.said.body.detail || C.said.body.message || C.said.body.error)), JSON.stringify(C.said.body));
    }

    /* D bank income with output GST */
    const Dd = await measure('D bank income with GST (other_income, 14 Oct)', 'hand: taxable 1,500 + 135 + 135 (section NOT SURE: only presence and amount)', () => own('POST', '/api/books/events', { kind: 'other_income', class: 'sundry_income', date: '2026-10-14', amount: 1500, into: 'bank', output_tax_minor: 27000, output_tax_heads_minor: { cgst: 13500, sgst: 13500 }, place_of_supply: '29', client_ref: 'ts-income-' + RUN, narration: 'Bank statement: sundry receipt' }));
    ok('setup: the bank income posts (200)', Dd.said.status === 200, JSON.stringify([Dd.said.status, Dd.said.body]));
    check(Dd, D(1500, 135), 'out');

    /* E credit note against A: the entry's own reversal, dated in October */
    const E = await measure('E credit note against TYP-A (reverse door, 28 Oct)', 'hand: note taxable 10,000 + 900 + 900, CDNR; 3.1(a) less the same', () => own('POST', '/api/books/entries/' + entryA + '/reverse', { reason: 'Credit note: goods returned', date: '2026-10-28' }));
    ok('setup: the credit note posts (200)', E.said.status === 200 && E.said.body && E.said.body.ok !== false, JSON.stringify([E.said.status, E.said.body]));
    check(E, { g1: fig(10000, 900), g3: fig(-10000, -900), led: { cgst: -900, sgst: -900 }, books: { cgst: -900, sgst: -900 } }, 'cn');

    /* the month, whole */
    const end = await snap();
    const posted = C.said.status === 200;
    const finalTax = 90 + 900 + 180 + 135 - 900 + (posted ? 270 : 0);
    console.log('  FINAL books output CGST/SGST ' + money(end.books.cgst) + ' / ' + money(end.books.sgst) + ' (hand ' + finalTax + ' = 90 control + 900 A + 180 B + 135 D - 900 credit note' + (posted ? ' + 270 C' : '') + ') | 3.1(a) ' + showFig(end.b3) + ' | ledger ' + JSON.stringify(end.ledger) + ' | GSTR-1 outward ' + showFig(end.outward) + ' notes ' + showFig(end.notes) + ' hsn ' + showFig(end.hsn));
    ok('FINAL the books: output CGST and SGST are each ' + finalTax + ' (the hand figure; the control 90 is proved at setup)', near(end.books.cgst, finalTax) && near(end.books.sgst, finalTax) && near(end.books.igst, 0), JSON.stringify(end.books));
    ok('FINAL the return equals the books: 3.1(a) camt/samt = the books output CGST/SGST', near(end.b3.camt, end.books.cgst) && near(end.b3.samt, end.books.sgst), JSON.stringify([end.b3, end.books]));
    ok('FINAL the ledger equals the books: output cgst/sgst', near(end.ledger.cgst, end.books.cgst) && near(end.ledger.sgst, end.books.sgst), JSON.stringify([end.ledger, end.books]));

    /* what the shop is told */
    const told = { ledger_not_in_books: end.led.body && end.led.body.not_in_books, ledger_dropped: end.led.body && end.led.body.dropped_why, ledger_reversed: end.led.body && end.led.body.reversed, expense_no_tax: end.led.body && end.led.body.expense_no_tax,
      g1_warnings: end.one.body && end.one.body._cb && end.one.body._cb.warnings, g1_not_in_books: end.one.body && end.one.body._cb && end.one.body._cb.not_in_books, g3_warnings: end.three.body && end.three.body._cb && end.three.body._cb.warnings, g3_not_in_books: end.three.body && end.three.body._cb && end.three.body._cb.not_in_books, g3_note: end.three.body && end.three.body._cb && end.three.body._cb.note };
    const inCb = (body) => (body && body._cb && body._cb.typed_not_in_return) || null;
    Object.assign(told, { led_notice: (end.led.body && end.led.body.typed_not_in_return) || null, g1_notice: inCb(end.one.body), g3_notice: inCb(end.three.body) });
    console.log('  TOLD ' + JSON.stringify(told, null, 1).slice(0, 2500));
    /* IN-NEW-5 INTERIM: the key `typed_not_in_return`, on all three answers. October holds A (sale) + E (its same-month reversal) + B + D (+ C if it posted): ALL named (a sale and its reversal count, net 0); the control chit is not typed and is not named.
       Hand: tax per head = 900 - 900 + 180 + 135 = 315.00 (+ 270.00 if C), so 31500 minor; the books hold 405.00 and the return 90.00 per head: 315.00 is exactly the gap. taxable is null (D holds no rate). */
    const wantEntries = posted ? 5 : 4, wantMinor = posted ? 58500 : 31500;
    ['led_notice', 'g1_notice', 'g3_notice'].forEach((name) => {
      const got = told[name];
      ok('TOLD ' + name + ': typed_not_in_return names ' + wantEntries + ' entries, 1 credit note, CGST and SGST ' + wantMinor + ' minor each, taxable null, October 2026', got && got.checked === true && got.entries === wantEntries && got.credit_notes === 1 && got.tax_minor.cgst === wantMinor && got.tax_minor.sgst === wantMinor && got.taxable_minor === null && /October 2026/.test(got.words), JSON.stringify(got));
    });
    ok('TOLD the notice moved no figure: 3.1(a) CGST is still the control chit\'s 90.00 beside the books\' ' + money(end.books.cgst * 100) + ' (the gap named is ' + wantMinor / 100 + ' per head)', near(end.b3.camt, 90) && near(end.books.cgst - end.b3.camt, wantMinor / 100), JSON.stringify([end.b3, end.books]));
    const words = JSON.stringify(told).toLowerCase();
    const names = ['typ-a', 'typ-b', 'sale_invoice', 'typed', 'keyed', 'sundry', '11800', '11,800', '2360', '2,360'].some((w) => words.includes(w)) || /(sales?|invoices?)[^"]{0,60}(not (in|counted)|left out|missing)/.test(words);
    ok('TOLD: some answer names the typed sales the return leaves out (by number, amount or in words), so the shop is not told a short month is whole', names, 'nothing in not_in_books, dropped, warnings or the note names a typed sale; the 3B note says "off-rail purchases are not here" and is silent on sales');
  } finally { server.close(); }
  R.finish();
}
main().catch((e) => { console.error(e); process.exit(2); });
