/**
 * books-bank-customer-sale-return.test.cjs — a SALE from a bank line (kind bank_customer_sale, FIN-175 slice 1b) is COUNTED by the return builders: GSTR-1 and GSTR-3B 3.1(a) carry it once (cb-critic change 1; cb-accounting owns lib/offrail-itc.js TYPED_OUTPUT and lib/typed-sales.js).
 * The real tax-copy / offrail-itc / typed-sales / tax-lines / gst-returns on a stubbed db (as in-new5-typed-sales-counted): the ONE statement answers the typed rows, the buyer and place lookups answer from stubs.
 * HAND FIGURES (December 2026, shop in state 29, INR 1,000.00 at 18% included = sales 847.46 + tax 152.54):
 *   intra  (buyer with no number, state 29): taxable 847.46, CGST 76.27, SGST 76.27 -> GSTR-1 B2CS pos 29 rate 18 · 3B 3.1(a) 847.46 / 76.27 / 76.27
 *   inter  (place of supply 27 tagged on the entry): taxable 847.46, IGST 152.54 -> GSTR-1 B2CS pos 27 · 3B 3.1(a) igst 152.54
 *   a buyer WITH a tax number has no invoice number of ours: the sale is NAMED (never filed as B2CS), refused from the count in words
 *   no place tag on an IGST sale: NAMED, never guessed · no number is needed for the others (a bank receipt is no issued invoice)
 * Run: node tests/books-bank-customer-sale-return.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/offrail-itc.js (monthFor, TYPED_OUTPUT) · lib/typed-sales.js · lib/tax-lines.js · lib/books-bank-sale.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const P_NONE = 'a0000000-0000-4000-8000-000000000002', P_GSTIN = 'a0000000-0000-4000-8000-000000000001', BUYER_GSTIN = '29AAKCC1234D1ZP';
const DEC = '2026-12';
const row = (entry, role, rate, minor, extra) => Object.assign({ entry_id: entry, role, is_tax: /^output_/.test(role), rate, minor: String(minor), kind: 'bank_customer_sale', day: '2026-12-08', reverses: null, entry_no: 'SV-' + entry, doc_ref: null, party_id: P_NONE, foreign_money: false }, extra || {});
const intra = (entry, extra) => [row(entry, 'sales', '18', 84746, extra), row(entry, 'output_cgst', '18', 7627, extra), row(entry, 'output_sgst', '18', 7627, extra), row(entry, 'debtors', null, -100000, extra)];
const inter = (entry, extra) => [row(entry, 'sales', '18', 84746, extra), row(entry, 'output_igst', '18', 15254, extra), row(entry, 'debtors', null, -100000, extra)];

function loadWith(typedRows, opts) {
  const o = opts || {};
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const handle = { query: async (sql) => {
    if (/UNION ALL/.test(sql)) return { rows: typedRows };
    if (/FROM entity_governance/.test(sql)) return { rows: [] };
    if (/FROM books_change_log/.test(sql)) return { rows: (o.tags || []).map((t) => ({ row_id: t.entry, new: JSON.stringify({ v: 1, state: t.state, source: 'given', assumed: false }) })) };
    if (/JOIN identities i/.test(sql)) return { rows: o.parties || [] };
    if (/FROM party_tax_id/.test(sql)) return { rows: o.taxIds || [] };
    return { rows: [] };
  } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle), trySavepoint: async (db, fn, fallback) => { try { return await fn(); } catch (_) { return fallback; } } } };
  ['tax-copy', 'offrail-itc', 'tax-copy-words', 'typed-sales', 'books-store', 'books-store-parties', 'party-tax-ids', 'place-of-supply-tag'].forEach((name) => { try { delete require.cache[require.resolve(path.join(API, 'lib', name))]; } catch (_) { /* a module that is not loaded yet */ } });
  return require(tcPath);
}
const PARTIES = [{ party_id: P_NONE, name: 'Walk-in Buyer', nickname: null, gstin: null, legal_name: null, state_code: '29' }, { party_id: P_GSTIN, name: 'Kaveri Traders', nickname: null, gstin: null, legal_name: 'Kaveri Traders', state_code: '29' }];
const TAXIDS = [{ party_id: P_GSTIN, scheme: 'GSTIN', value: BUYER_GSTIN }];
const ledgerOf = async (rows, opts) => { const tc = loadWith(rows, Object.assign({ parties: PARTIES, taxIds: TAXIDS }, opts)); return tc.ledgerFor(SHOP, DEC); };

(async () => {
  console.log('\n== FIN-175: a sale from a bank line is in GSTR-1 and GSTR-3B ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));

  const a = await ledgerOf(intra('b1'));
  const g1 = T.gstr1(a.ledger, a.me, a.bounds.period), g3 = T.gstr3b(a.ledger, a.me, a.bounds.period), out = a.ledger.output, cs = g1.b2cs || [];
  ok('intra: the ledger output is taxable 847.46, CGST 76.27, SGST 76.27 (hand figures)', out.taxable === 847.46 && out.cgst === 76.27 && out.sgst === 76.27 && out.igst === 0, JSON.stringify(out));
  ok('intra: GSTR-1 B2CS at place 29, rate 18, taxable 847.46, CGST 76.27', cs.length === 1 && cs[0].pos === '29' && cs[0].rt === 18 && cs[0].txval === 847.46 && cs[0].camt === 76.27, JSON.stringify(g1.b2cs));
  const sup = g3.sup_details.osup_det;
  ok('intra: GSTR-3B 3.1(a) carries 847.46 / CGST 76.27 / SGST 76.27, once', sup.txval === 847.46 && sup.camt === 76.27 && sup.samt === 76.27, JSON.stringify(sup));
  ok('intra: nothing is left out (the notice key is absent)', !('typed_not_in_return' in a.ledger) && a.ledger.typed_in_return && a.ledger.typed_in_return.entries === 1, JSON.stringify(a.ledger.typed_in_return));

  const b = await ledgerOf(inter('b2'), { tags: [{ entry: 'b2', state: '27' }] });
  const h1 = T.gstr1(b.ledger, b.me, b.bounds.period), h3 = T.gstr3b(b.ledger, b.me, b.bounds.period), cs2 = h1.b2cs || [];
  ok('inter: the ledger output is taxable 847.46, IGST 152.54 and no CGST or SGST', b.ledger.output.taxable === 847.46 && b.ledger.output.igst === 152.54 && b.ledger.output.cgst === 0, JSON.stringify(b.ledger.output));
  ok('inter: GSTR-1 B2CS at place 27, taxable 847.46, IGST 152.54', cs2.length === 1 && cs2[0].pos === '27' && cs2[0].txval === 847.46 && cs2[0].iamt === 152.54, JSON.stringify(h1.b2cs));
  ok('inter: GSTR-3B 3.1(a) igst 152.54, taxable 847.46', h3.sup_details.osup_det.iamt === 152.54 && h3.sup_details.osup_det.txval === 847.46, JSON.stringify(h3.sup_details.osup_det));

  const noPlace = await ledgerOf(inter('b3'));
  ok('an IGST sale with no place tag is NAMED, never guessed: 3.1(a) stays 0', noPlace.ledger.output.igst === 0 && noPlace.ledger.typed_not_in_return && noPlace.ledger.typed_not_in_return.entries === 1 && !('typed_in_return' in noPlace.ledger), JSON.stringify(noPlace.ledger.typed_not_in_return));

  const withNumber = await ledgerOf(intra('b4', { party_id: P_GSTIN }));
  ok('a sale to a buyer WITH a tax number has no invoice number of ours: NAMED, refused from the count, never filed as B2CS', withNumber.ledger.output.taxable === 0 && withNumber.ledger.typed_not_in_return && withNumber.ledger.typed_not_in_return.entries === 1 && !(withNumber.ledger.b2cs || []).length, JSON.stringify(withNumber.ledger.typed_not_in_return));

  const itc = require(path.join(API, 'lib', 'offrail-itc'));
  ok('TYPED_OUTPUT reads source refs of this kind and not a made-up one', new RegExp(itc.TYPED_OUTPUT).test('ev:bank_customer_sale:X') && !new RegExp(itc.TYPED_OUTPUT).test('ev:bank_customer_salex:X'), itc.TYPED_OUTPUT);
  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
