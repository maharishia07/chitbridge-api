// @guard
/**
 * tests/acc-478-expense-not-outward.test.cjs - ACC-478: A GST-FREE TILL EXPENSE IS NEVER AN OUTWARD INVOICE (India GSTR-1).
 *
 * OWNS      the proof that a till expense with no input tax is money paid out: not in GSTR-1 _cb.summary.invoices, not in Table 13 (doc_issue), not a ledger row, and still NAMED
 *           (expense_no_tax); that a taxed expense is unchanged (its ITC counts, no outward row); that nil-rated, exempt and zero-rated (SEZ) SALES are still counted as issued; and
 *           that a non-IN shop's ledger takes the same one rule (tax-lines leftOutKind 'expense', set by tax-copy unclaimedExpense).
 * CALLED BY the test library (api T1). SIT / CI only.
 * CARD      14-accounting/gst-returns
 */
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111', CUST = '22222222-2222-4222-8222-222222222222';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = (country) => ({ identity_id: SHOP, gstn: '33AAAAA0000A1Z5', display_name: 'Mayur Traders', country, timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } });
const AT = new Date().toISOString();
const month = require('../lib/books-hooks').dayOf(AT, 'Asia/Kolkata').slice(0, 7);
const id = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const party = { role: 'sender', entity_id: SHOP, display_name: 'Mayur Traders' };
const expense = (n, amount, extra) => ({ chit_id: id(n), sender_entity_id: SHOP, purpose: 'expense', all_recipients: [party], business_json: { till: { id: 'T1' }, doc: 'expense', slip: 'expense', bill_no: 'EXP-' + n, billed_at: AT, expense: Object.assign({ what: 'Bank charges', mode: 'Cash', amount }, extra || {}) }, summary_json: {}, sent_at: AT, created_at: AT, line_items: [], currency_code: 'INR' });
const T = require(path.join(API, 'lib', 'tax'));
const gparty = (gstin, name) => ({ Gstin: gstin, LglNm: name, State: '33', Pos: '33', RegType: 'regular', Country: 'IN' });
const seller = gparty('33AAAAA0000A1Z5', 'Mayur Traders'), buyer = gparty('33BBBBB0000B1Z5', 'Chola Auto Care');
/** a sale to a registered buyer, one line at `rate` (0 = nil-rated / exempt line) */
const sale = (n, rate, extraBusiness) => ({ chit_id: id(n), purpose: 'invoice', role: 'Sender', currency_code: 'INR', summary_json: {}, line_items: [], created_at: AT, sent_at: AT, current_status: 'delivered', sender_entity_id: SHOP,
  all_recipients: [{ role: 'sender', entity_id: SHOP }, { role: 'receiver', entity_id: CUST }],
  business_json: Object.assign({ bill_no: 'S-' + n, billed_at: AT, invoice: T.determine({ seller, buyer, lines: [{ name: 'Item', hsn: '9999', qty: 1, unit_price: 100, rate }] }) }, extraBusiness || {}) });
function loadWith(rows, posted, country) {
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const handle = { query: async (sql, args) => { if (!/a\.role = ANY/.test(sql)) return { rows }; return { rows: [].concat(...args[1].map((chit) => Object.entries((posted || {})[chit] || {}).map(([role, minor]) => ({ chit_id: chit, role, minor })))) }; } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [IDENTITY(country || 'IN')] : [] }), withEntity: async (e, fn) => fn(handle) } };
  delete require.cache[tcPath];
  return require(tcPath);
}
const issuedCount = (g) => ((g.doc_issue && g.doc_issue.doc_det) || []).reduce((n, d) => n + d.docs.reduce((m, x) => m + x.totnum, 0), 0);
const issuedShape = (g) => JSON.stringify((g.doc_issue && g.doc_issue.doc_det) || []);
(async () => {
  console.log('\n== ACC-478: a GST-free expense is not an outward invoice ==\n');
  const TL = require(path.join(API, 'lib', 'tax-lines'));
  const sales = () => [sale(1, 18), sale(2, 0), sale(3, 18)];
  const base = await loadWith(sales(), {}).ledgerFor(SHOP, month);
  const free = await loadWith(sales().concat([expense(9, 334.5)]), {}).ledgerFor(SHOP, month);
  const gBase = TL.gstr1(base.ledger, base.me, base.bounds.period), gFree = TL.gstr1(free.ledger, free.me, free.bounds.period);
  ok('control: 3 sales count 3 invoices', gBase._cb.summary.invoices === 3 && issuedCount(gBase) === 3, JSON.stringify([gBase._cb.summary, gBase.doc_issue]));
  ok('a free expense beside the 3 sales: invoices still 3 (two carried totals agree)', gFree._cb.summary.invoices === gBase._cb.summary.invoices, JSON.stringify(gFree._cb.summary));
  ok('  Table 13 holds the same documents with and without the expense', issuedShape(gFree) === issuedShape(gBase), issuedShape(gFree) + ' vs ' + issuedShape(gBase));
  ok('  the ledger counts the sales only', free.ledger.count === base.ledger.count, free.ledger.count + ' vs ' + base.ledger.count);
  ok('  the expense is still NAMED (expense_no_tax) and nothing is dropped', (free.expense_no_tax || []).length === 1 && free.expense_no_tax[0].chit_id === id(9) && free.dropped.length === 0, JSON.stringify([free.expense_no_tax, free.dropped_why]));
  ok('  tax and taxable unchanged', gFree._cb.summary.tax === gBase._cb.summary.tax && gFree._cb.summary.taxable === gBase._cb.summary.taxable, JSON.stringify([gFree._cb.summary, gBase._cb.summary]));

  const noLines = Object.assign(expense(8, 100), { line_items: null }), zeroMoney = Object.assign(expense(7, 100), { summary_json: { money: { total: 0 } } });
  const odd = await loadWith(sales().concat([noLines, zeroMoney]), {}).ledgerFor(SHOP, month);
  ok('an expense with line_items null, and one stating money.total 0: both still named, none dropped, none counted', (odd.expense_no_tax || []).length === 2 && odd.dropped.length === 0 && odd.ledger.count === base.ledger.count, JSON.stringify([odd.expense_no_tax, odd.dropped_why, odd.ledger.count]));

  const taxed = await loadWith(sales().concat([expense(9, 11800, { input_tax: { cgst: 900, sgst: 900 } })]), { [id(9)]: { input_cgst: 90000, input_sgst: 90000 } }).ledgerFor(SHOP, month);
  const gTaxed = TL.gstr1(taxed.ledger, taxed.me, taxed.bounds.period);
  ok('a TAXED expense month: invoices 3, ITC 900 + 900 still claimed, nothing named', gTaxed._cb.summary.invoices === 3 && TL.gstr3b(taxed.ledger, taxed.me, taxed.bounds.period).itc_elg.itc_net.camt === 900 && (taxed.expense_no_tax || []).length === 0, JSON.stringify([gTaxed._cb.summary, taxed.expense_no_tax]));

  /* the other direction: nil-rated / exempt / zero-rated SALES stay issued invoices */
  const sez = sale(2, 18);
  sez.business_json.invoice.TranDtls = Object.assign({}, sez.business_json.invoice.TranDtls, { SupTyp: 'SEZWOP' });
  const zl = await loadWith([sale(1, 0), sez], {}).ledgerFor(SHOP, month);
  const gZero = TL.gstr1(zl.ledger, zl.me, zl.bounds.period);
  ok('a nil-rated / exempt sale and a zero-rated (SEZ) sale are STILL issued: Table 13 holds both', issuedCount(gZero) === 2, JSON.stringify(gZero.doc_issue));

  /* a non-IN shop: the same ledger rule, no per-country code */
  const au = await loadWith([expense(9, 334.5)], {}, 'AU').ledgerFor(SHOP, month);
  ok('an AU shop: a free expense is no ledger row either', au.ledger.count === 0 && au.ledger.rows.length === 0, JSON.stringify([au.ledger.count, au.expense_no_tax, au.dropped_why]));
  /* a sale that merely carries an expense key is NOT hidden */
  const kept = await loadWith([sale(5, 18, { expense: { what: 'x', amount: 5 } })], {}).ledgerFor(SHOP, month);
  ok('a sale carrying an expense key stays a counted sale', kept.ledger.count === 1, String(kept.ledger.count));
  console.log('\n' + pass + ' passed, ' + fail + ' failed\n\n' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
