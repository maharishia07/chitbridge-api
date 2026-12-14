'use strict';
/**
 * tests/in-bank-income-return.realstack.cjs - IN-new-5 PR 2 on a REAL Postgres as cb_app (RLS on), through the real doors: bank income with GST is asked its RATE, and is COUNTED in GSTR-1 (B2CS by place and rate), GSTR-3B 3.1(a) and /api/tax/ledger, to the paisa.
 * (Written from the live case of 14 Dec on laptop2: four bank receipts, all 18% tax inside, 3.1(a) read 0.)
 * THE PROOF'S MONTH IS BEFORE THE SHIPPED ONE: lib/typed-sales.COUNTED_FROM is set to '2026-10' for this process only (same as tests/in-typed-sales-gstr1.realstack.cjs).
 * A registered India shop (regular, GSTIN of state 29). Door: POST /api/books/events kind other_income, class sundry_income, into bank, tax_rate 18, output_tax_minor and output_tax_heads_minor as the engine splits them, place_of_supply.
 * HAND FIGURES (rupees; tax inside 18%):
 *   #  gross     place   income    tax
 *   1  1,180.00  29 own  1,000.00  CGST 90.00, SGST 90.00
 *   2  1,180.00  27      1,000.00  IGST 180.00
 *   3  1,001.00  29 own    848.30  CGST 76.35, SGST 76.35
 *   4  1,001.00  27        848.31  IGST 152.69
 *   Sum: taxable 3,696.61, CGST 166.35, SGST 166.35, IGST 332.69.
 *   GSTR-1 B2CS: place 29 rate 18 taxable 1,848.30 (CGST 166.35, SGST 166.35); place 27 rate 18 taxable 1,848.31 (IGST 332.69). 3.1(a): 3,696.61 / IGST 332.69 / CGST 166.35 / SGST 166.35. Table 13 holds none of them; no invoice number is made up.
 * ALSO: no rate (or "eighteen") -> 400 in words, nothing posted; the same month's reversal of #1 (the entry's own reverse door) nets it out of every figure; a bank sale with GST stays refused in India (the door is shut until its own reader).
 * THE CHECK WITHOUT HAND FIGURES (per head, minor units): the books' output tax of the bank-income entries = the return's figure (3.1(a)), and the ledger equals 3.1(a).
 * Throwaway database only. NOT RUN on the laptop (hook): run on a booked SIT box.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/in-bank-income-return.realstack.cjs
 * CARD      14-accounting/gst-returns
 */
const S = require('./lib/in-realstack-shop.cjs');
const path = require('path');
require(path.join(__dirname, '..', 'lib', 'typed-sales')).COUNTED_FROM = '2026-10';
const R = S.rig('bi');
const { RUN, ok } = R;
const SHOP_GSTIN = S.gstin('29', 'AABCH4400A');
const OCT = '2026-10';
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

/** every object under a node that holds a `txval` and no deeper one: the rows of any GSTR section */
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

/** the books' output tax of the October bank-income entries, per head, in MINOR units, from the journal lines of the output-tax accounts; reversals of them are counted where they post */
async function booksBankIncome(M) {
  const r = await S.withEntity(M.id, (h) => h.query(
    `SELECT a.role, COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS minor
       FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
       LEFT JOIN journal_entry o ON o.entity_id = e.entity_id AND o.entry_id = e.reverses_entry_id
      WHERE e.entity_id = $1 AND a.role IN ('output_cgst', 'output_sgst', 'output_igst') AND (e.source_ref ~ '^ev:other_income:' OR o.source_ref ~ '^ev:other_income:')
        AND to_char(e.posting_date, 'YYYY-MM-DD') >= '2026-10-01' AND to_char(e.posting_date, 'YYYY-MM-DD') < '2026-11-01' GROUP BY 1`, [M.id]));
  const out = { cgst: 0, sgst: 0, igst: 0 };
  r.rows.forEach((row) => { out[String(row.role).replace('output_', '')] = Number(row.minor); });
  return out;
}
/** the rate stamped on the income line and the tax lines of the four entries: every line of an other_income entry that carries a rate carries 18 */
async function ratesOfIncome(M) {
  const r = await S.withEntity(M.id, (h) => h.query(
    `SELECT a.role, l.tax_rate, COUNT(*)::int AS n FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
      WHERE e.entity_id = $1 AND e.source_ref ~ '^ev:other_income:' AND e.reverses_entry_id IS NULL AND a.role IN ('sundry_income', 'output_cgst', 'output_sgst', 'output_igst') GROUP BY 1, 2 ORDER BY 1, 2`, [M.id]));
  return r.rows.map((row) => row.role + '=' + row.tax_rate + 'x' + row.n);
}

async function main() {
  const M = await R.business('m');
  const server = await R.serve({ '/api/books': 'books.js', '/api/tax': 'tax.js' });
  try {
    await R.registered(M, SHOP_GSTIN);
    const own = (method, route, b) => R.call(S.ownerOf(M), method, route, b);
    ok('setup: the ledger is on for a registered India shop', (await own('POST', '/api/books/enable', {})).status === 200);
    const snap = async () => {
      const [one, three, led, books] = await Promise.all([own('GET', '/api/tax/gstr?month=' + OCT + '&form=gstr1'), own('GET', '/api/tax/gstr?month=' + OCT + '&form=gstr3b'), own('GET', '/api/tax/ledger?month=' + OCT), booksBankIncome(M)]);
      return { one, three, led, books, b3: sumOf(three.body && three.body.sup_details && three.body.sup_details.osup_det), b2cs: leaves(one.body && one.body.b2cs), out: (led.body && led.body.output) || {}, counted: (led.body && led.body.typed_in_return) || null, notice: (led.body && led.body.typed_not_in_return) || null };
    };
    const first = await snap();
    ok('setup: GSTR-1, GSTR-3B and the ledger answer 200 for an empty October', first.one.status === 200 && first.three.status === 200 && first.led.status === 200, JSON.stringify([first.one.status, first.three.status, first.led.status]));

    const income = (ref, amount, cgst, sgst, igst, place, extra) => Object.assign({ kind: 'other_income', class: 'sundry_income', date: '2026-10-14', into: 'bank', amount, tax_rate: 18, output_tax_minor: cgst + sgst + igst,
      output_tax_heads_minor: igst ? { igst } : { cgst, sgst }, place_of_supply: place, client_ref: 'bi-' + ref + '-' + RUN, narration: 'Bank statement: sundry receipt' }, extra || {});

    /* no rate / an unusable rate: asked in words, nothing posted */
    const noRate = await own('POST', '/api/books/events', income('norate', 1000, 9000, 9000, 0, '29', { tax_rate: undefined }));
    ok('no rate: the door asks it in words (400) and posts nothing', noRate.status === 400 && /rate/i.test(JSON.stringify(noRate.body)) && /Nothing was posted/.test(JSON.stringify(noRate.body)), JSON.stringify([noRate.status, noRate.body]));
    const badRate = await own('POST', '/api/books/events', income('badrate', 1000, 9000, 9000, 0, '29', { tax_rate: 'eighteen' }));
    ok('a rate that is no number: asked again (400)', badRate.status === 400, JSON.stringify([badRate.status, badRate.body]));
    ok('a bank sale with GST is still refused in India (the door stays shut until its own reader)', (await own('POST', '/api/books/events', { kind: 'bank_sale', date: '2026-10-12', amount: 3000, into: 'bank', tax_rate: 18, output_tax_minor: 54000, output_tax_heads_minor: { cgst: 27000, sgst: 27000 }, place_of_supply: '29', client_ref: 'bi-sale-' + RUN })).status >= 400);
    const empty = await snap();
    ok('nothing moved yet: 3.1(a) and the ledger are still 0', near(empty.b3.camt, 0) && near(empty.out.cgst || 0, 0), JSON.stringify([empty.b3, empty.out]));

    /* the four rows of the live case */
    const rows = [['1', 1000, 9000, 9000, 0, '29'], ['2', 1000, 0, 0, 18000, '27'], ['3', 848.3, 7635, 7635, 0, '29'], ['4', 848.31, 0, 0, 15269, '27']];
    let entry1 = null;
    for (const row of rows) {
      const said = await own('POST', '/api/books/events', income(row[0], row[1], row[2], row[3], row[4], row[5]));
      ok('row ' + row[0] + ' posts (200)', said.status === 200, JSON.stringify([said.status, said.body]));
      if (row[0] === '1') entry1 = said.body && said.body.entry_id;
    }
    const after = await snap();
    const b = after.b3;
    ok('3.1(a): taxable 3,696.61 · IGST 332.69 · CGST 166.35 · SGST 166.35', near(b.txval, 3696.61) && near(b.iamt, 332.69) && near(b.camt, 166.35) && near(b.samt, 166.35), JSON.stringify(b));
    ok('the ledger output carries the same: taxable 3,696.61, CGST 166.35, SGST 166.35, IGST 332.69', near(after.out.taxable, 3696.61) && near(after.out.cgst, 166.35) && near(after.out.sgst, 166.35) && near(after.out.igst, 332.69), JSON.stringify(after.out));
    const at = (pos) => after.b2cs.filter((row) => String(row.pos) === pos && Number(row.rt) === 18);
    ok('GSTR-1 B2CS place 29 rate 18: taxable 1,848.30, CGST 166.35, SGST 166.35 (the own-state ones)', at('29').length === 1 && near(at('29')[0].txval, 1848.3) && near(at('29')[0].camt, 166.35) && near(at('29')[0].samt, 166.35), JSON.stringify(after.b2cs));
    ok('GSTR-1 B2CS place 27 rate 18: taxable 1,848.31, IGST 332.69', at('27').length === 1 && near(at('27')[0].txval, 1848.31) && near(at('27')[0].iamt, 332.69), JSON.stringify(after.b2cs));
    const oneText = JSON.stringify(after.one.body);
    ok('no made-up number and no internal id reaches GSTR-1: no unissued:, no ev:other_income, no T000; Table 13 is empty; no B2B or B2CL row', !/unissued|ev:other_income|T0000/.test(oneText) && leaves(after.one.body && after.one.body.b2b).length === 0 && leaves(after.one.body && after.one.body.b2cl).length === 0 && JSON.stringify(after.one.body && after.one.body.doc_issue || null).indexOf('"from"') < 0, oneText.slice(0, 500));
    ok('the shop is told what is counted: typed_in_return 4 entries, taxable 369,661 minor, CGST 16,635, SGST 16,635, IGST 33,269; nothing is named', after.counted && after.counted.entries === 4 && after.counted.taxable_minor === 369661 && after.counted.tax_minor.cgst === 16635 && after.counted.tax_minor.sgst === 16635 && after.counted.tax_minor.igst === 33269 && !after.notice, JSON.stringify([after.counted, after.notice]));
    const cb = after.one.body && after.one.body._cb;
    ok('the file does not count them as issued invoices (_cb.summary.invoices 0)', cb && cb.summary && cb.summary.invoices === 0, JSON.stringify(cb && cb.summary));
    const told = (snapshot) => (((snapshot.one.body && snapshot.one.body._cb) || {}).warnings || []).filter((line) => /Table 13 \(documents issued\) lists no documents/.test(String(line)));
    ok('a month with bank receipts only: the file says ONCE that Table 13 lists no documents and the portal will not accept it; the empty month before them says nothing', told(after).length === 1 && told(first).length === 0, JSON.stringify([cb && cb.warnings, first.one.body && first.one.body._cb && first.one.body._cb.warnings]));
    const rates = await ratesOfIncome(M);
    ok('the books carry the rate on the income line and the tax lines: every one is 18 (none blank)', rates.length === 4 && rates.every((r) => /=18x\d+$/.test(r)), JSON.stringify(rates));

    /* the check without hand figures: books = return, per head, in minor units */
    const books = after.books, ret = { cgst: Math.round(b.camt * 100), sgst: Math.round(b.samt * 100), igst: Math.round(b.iamt * 100) };
    console.log('  CHECK books (minor) ' + JSON.stringify(books) + ' | 3.1(a) (minor) ' + JSON.stringify(ret));
    ok('books output tax of the bank-income entries = GSTR-3B 3.1(a), every head, to the paisa', books.cgst === ret.cgst && books.sgst === ret.sgst && books.igst === ret.igst, JSON.stringify([books, ret]));

    /* the same month's reversal of row 1: netted out of every figure */
    const rev = await own('POST', '/api/books/entries/' + entry1 + '/reverse', { reason: 'Entered by mistake', date: '2026-10-20' });
    ok('row 1 is reversed in the same month (200)', rev.status === 200 && rev.body && rev.body.ok !== false, JSON.stringify([rev.status, rev.body]));
    const net = await snap();
    ok('after the reversal 3.1(a) is CGST 76.35, SGST 76.35, IGST 332.69, taxable 2,696.61, and the books still equal the return', near(net.b3.camt, 76.35) && near(net.b3.samt, 76.35) && near(net.b3.iamt, 332.69) && near(net.b3.txval, 2696.61) && net.books.cgst === Math.round(net.b3.camt * 100) && net.books.igst === Math.round(net.b3.iamt * 100), JSON.stringify([net.b3, net.books]));
    ok('the reversal is not shown as a leftover: typed_in_return 3 entries, nothing named', net.counted && net.counted.entries === 3 && !net.notice, JSON.stringify([net.counted, net.notice]));
  } finally { server.close(); }
  R.finish();
}
main().catch((e) => { console.error(e); process.exit(2); });
