/**
 * ad-f04-rail-tax-invoice.test.cjs — AD-F-04: a rail bill from a GST-registered supplier (sealed chit with the supplier's ABN, a date, items and GST) IS the tax invoice: the Day book / BAS 1B flag is not raised on it.
 * Pure and offline. Run: node tests/ad-f04-rail-tax-invoice.test.cjs
 */
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const Evidence = require(path.join(API, 'lib', 'books-evidence'));
const pack = require(path.join(API, 'lib', 'country')).packFor('AU');
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };

const invoice = { SellerDtls: { Gstin: '98765432122', LglNm: 'B Pty' }, DocDtls: { Typ: 'INV', Dt: '2026-11-05' }, ItemList: [{ PrdDesc: 'x', Qty: 10 }], ValDtls: { TotInvVal: 110, TaxVal: 10 } };
const packOf = (c) => require(path.join(API, 'lib', 'country')).packFor(c);
const sent = '2026-11-05T01:00:00Z';
const ctx = { pack, cur: 'AUD' };
const entry = { event_type: 'purchase_bill', doc_date: '2026-11-05', posting_date: '2026-11-05' };
const lines = [{ account_role: 'gst_paid', dr_minor: 1000 }, { account_role: 'purchases', dr_minor: 10000 }];

(async () => {
  ok('railTaxInvoice is exported', typeof Evidence.railTaxInvoice === 'function');
  ok('a sealed bill with ABN, date, items and GST is a tax invoice', Evidence.railTaxInvoice({ sent_at: sent, invoice }, pack) === true);
  ok('an unsealed draft is not', Evidence.railTaxInvoice({ sent_at: null, invoice }, pack) === false);
  ok('no tax on it (unregistered seller) is not', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { ValDtls: { TaxVal: 0 } }) }, pack) === false);
  ok('no ABN is not', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { SellerDtls: { LglNm: 'B' } }) }, pack) === false);
  ok('an ABN that fails the check is not', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { SellerDtls: { Gstin: '98765432123', LglNm: 'B' } }) }, pack) === false);
  ok('no date is not', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { DocDtls: {} }) }, pack) === false);
  ok('no items is not', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { ItemList: [] }) }, pack) === false);
  /* IN-F1 (29 Nov): the India invoice (IRP ValDtls) carries CgstVal/SgstVal/IgstVal/CesVal and no TaxVal; the tax is the sum of the heads carried (tax-lines.heads) */
  const inGstin = '29AAACH7409R1ZX';
  const inInv = (val) => ({ SellerDtls: { Gstin: inGstin, LglNm: 'W Pvt' }, DocDtls: { Typ: 'INV', Dt: '2026-10-06' }, ItemList: [{ PrdDesc: 'x', Qty: 2 }], ValDtls: Object.assign({ AssVal: 5000, TotInvVal: 5900 }, val) });
  const inPack = packOf('IN'), aePack = packOf('AE');
  const inGood = require(path.join(API, 'lib', 'profile')).taxIdRefusal('IN', inGstin);
  ok('IN fixture GSTIN passes the one tax-id check (else the cases below test nothing)', !inGood);
  ok('IN CGST + SGST rail purchase is a tax invoice', Evidence.railTaxInvoice({ sent_at: sent, invoice: inInv({ CgstVal: 450, SgstVal: 450, TaxVal: 0 }) }, inPack) === true);
  ok('IN IGST rail purchase is a tax invoice', Evidence.railTaxInvoice({ sent_at: sent, invoice: inInv({ IgstVal: 900 }) }, inPack) === true);
  ok('IN invoice with zero tax on a taxable line stays flagged', Evidence.railTaxInvoice({ sent_at: sent, invoice: inInv({ CgstVal: 0, SgstVal: 0, IgstVal: 0, CesVal: 0, TaxVal: 0 }) }, inPack) === false);
  ok('IN reverse-charge only (RcmIgstVal, seller charged no tax) stays flagged', Evidence.railTaxInvoice({ sent_at: sent, invoice: inInv({ RcmIgstVal: 900 }) }, inPack) === false);
  ok('IN cess is a head carried, so cess-only counts as tax (the choice, pinned: heads().tax)', Evidence.railTaxInvoice({ sent_at: sent, invoice: inInv({ CesVal: 50 }) }, inPack) === true);
  const aeTrn = '100123456700003';
  ok('AE TRN passes the one tax-id check', !require(path.join(API, 'lib', 'profile')).taxIdRefusal('AE', aeTrn));
  ok('AE (one-head TaxVal) rail purchase is still a tax invoice', Evidence.railTaxInvoice({ sent_at: sent, invoice: Object.assign({}, invoice, { SellerDtls: { Gstin: aeTrn, LglNm: 'V LLC' } }) }, aePack) === true);
  const asked = [];
  const handle = { query: async (sql, params) => { asked.push(params[0]); return { rows: [{ chit_id: 'c1', sent_at: sent, invoice }, { chit_id: 'c2', sent_at: null, invoice }] }; } };
  const held = await Evidence.railInvoiceChits(handle, ['c1', 'c2'], pack);
  ok('railInvoiceChits: ONE read, only the sealed tax invoice is held', asked.length === 1 && held.has('c1') && !held.has('c2'));
  ok('the flag stands with no file and no rail invoice', !!Evidence.flagOf(entry, lines, [], ctx, false));
  ok('the flag is not raised on a rail tax invoice (A$110.00, above the A$82.50 rule)', Evidence.flagOf(entry, lines, [], ctx, true) === null);
  console.log(fail ? 'FAILED ' + fail : 'all passed');
  process.exit(fail ? 1 : 0);
})();
