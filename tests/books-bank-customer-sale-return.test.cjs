/**
 * books-bank-customer-sale-return.test.cjs — a SALE from a bank line (kind bank_customer_sale, FIN-175 slice 1b) in GSTR-1 and GSTR-3B (cb-accounting owns lib/offrail-itc.js TYPED_OUTPUT and lib/typed-sales.js).
 * cb-country 19 Dec (law by recall; rule 46 / 59 / s.12-13 NOT read at source: needs a hand read): a tax invoice is expected per supply, so a bank sale with no invoice number of ours is NOT counted from the books entry alone: it is NAMED with the raise-the-invoice words (ATHI-DECISIONS 12: unmatched money is an exception with a reminder). Once it carries an invoice number it counts.
 * The real tax-copy / offrail-itc / typed-sales / tax-lines / gst-returns on a stubbed db (as in-new5-typed-sales-counted).
 * HAND FIGURES (December 2026, shop in state 29, INR 1,000.00 at 18% included = sales 847.46 + tax 152.54):
 *   no invoice number (intra or inter): NOT counted, 3.1(a) stays 0, NAMED: the notice holds CGST 76.27 + SGST 76.27 (intra) or IGST 152.54 (inter) and says it has no invoice number
 *   with an invoice number INV-9 (intra, buyer no GSTIN): counted once: taxable 847.46, CGST 76.27, SGST 76.27 -> GSTR-1 B2CS pos 29 rate 18 · 3B 3.1(a) 847.46 / 76.27 / 76.27
 *   with a number (inter, place 27 tagged): counted, IGST 152.54 · with a GSTIN buyer and a number: B2B under the buyer's number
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
  console.log('\n== FIN-175: a sale from a bank line in GSTR-1 and GSTR-3B ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));

  const un = await ledgerOf(intra('b0'));
  ok('intra, no invoice number: NOT counted (3.1(a) stays 0) and NAMED with CGST 76.27 + SGST 76.27 and the no-number words', un.ledger.output.taxable === 0 && un.ledger.typed_not_in_return && un.ledger.typed_not_in_return.entries === 1 && un.ledger.typed_not_in_return.no_number_entries === 1 && un.ledger.typed_not_in_return.tax_minor.cgst === 7627 && un.ledger.typed_not_in_return.tax_minor.sgst === 7627, JSON.stringify(un.ledger.typed_not_in_return));
  const unInter = await ledgerOf(inter('b00'), { tags: [{ entry: 'b00', state: '27' }] });
  ok('inter, no invoice number: NAMED with IGST 152.54, not counted', unInter.ledger.output.igst === 0 && unInter.ledger.typed_not_in_return && unInter.ledger.typed_not_in_return.tax_minor.igst === 15254, JSON.stringify(unInter.ledger.typed_not_in_return));

  const a = await ledgerOf(intra('b1', { doc_ref: 'INV-9' }));
  const g1 = T.gstr1(a.ledger, a.me, a.bounds.period), g3 = T.gstr3b(a.ledger, a.me, a.bounds.period), out = a.ledger.output, cs = g1.b2cs || [];
  ok('intra with INV-9: the ledger output is taxable 847.46, CGST 76.27, SGST 76.27 (hand figures)', out.taxable === 847.46 && out.cgst === 76.27 && out.sgst === 76.27 && out.igst === 0, JSON.stringify(out));
  ok('intra with INV-9: GSTR-1 B2CS at place 29, rate 18, taxable 847.46, CGST 76.27', cs.length === 1 && cs[0].pos === '29' && cs[0].rt === 18 && cs[0].txval === 847.46 && cs[0].camt === 76.27, JSON.stringify(g1.b2cs));
  const sup = g3.sup_details.osup_det;
  ok('intra with INV-9: GSTR-3B 3.1(a) carries 847.46 / CGST 76.27 / SGST 76.27, once', sup.txval === 847.46 && sup.camt === 76.27 && sup.samt === 76.27, JSON.stringify(sup));
  ok('intra with INV-9: nothing is left out', !('typed_not_in_return' in a.ledger) && a.ledger.typed_in_return && a.ledger.typed_in_return.entries === 1, JSON.stringify(a.ledger.typed_in_return));

  const b = await ledgerOf(inter('b2', { doc_ref: 'INV-10' }), { tags: [{ entry: 'b2', state: '27' }] });
  const h1 = T.gstr1(b.ledger, b.me, b.bounds.period), h3 = T.gstr3b(b.ledger, b.me, b.bounds.period), cs2 = h1.b2cs || [];
  ok('inter with a number: taxable 847.46, IGST 152.54, no CGST or SGST', b.ledger.output.taxable === 847.46 && b.ledger.output.igst === 152.54 && b.ledger.output.cgst === 0, JSON.stringify(b.ledger.output));
  ok('inter with a number: GSTR-1 B2CS place 27, IGST 152.54; GSTR-3B 3.1(a) igst 152.54', cs2.length === 1 && cs2[0].pos === '27' && cs2[0].iamt === 152.54 && h3.sup_details.osup_det.iamt === 152.54, JSON.stringify([h1.b2cs, h3.sup_details.osup_det]));

  const noPlace = await ledgerOf(inter('b3', { doc_ref: 'INV-11' }));
  ok('an IGST sale with a number but no place tag is NAMED, never guessed', noPlace.ledger.output.igst === 0 && noPlace.ledger.typed_not_in_return && noPlace.ledger.typed_not_in_return.entries === 1, JSON.stringify(noPlace.ledger.typed_not_in_return));

  const gstin = await ledgerOf(intra('b4', { party_id: P_GSTIN, doc_ref: 'INV-12' }));
  const k1 = T.gstr1(gstin.ledger, gstin.me, gstin.bounds.period);
  ok('a GSTIN buyer with a number is B2B under the buyer\'s number', (k1.b2b || []).length === 1 && k1.b2b[0].ctin === BUYER_GSTIN, JSON.stringify(k1.b2b));

  const itc = require(path.join(API, 'lib', 'offrail-itc'));
  ok('TYPED_OUTPUT reads source refs of this kind and not a made-up one', new RegExp(itc.TYPED_OUTPUT).test('ev:bank_customer_sale:X') && !new RegExp(itc.TYPED_OUTPUT).test('ev:bank_customer_salex:X'), itc.TYPED_OUTPUT);
  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
