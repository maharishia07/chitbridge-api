/**
 * books-bank-customer-sale.test.cjs — MONEY FROM A NAMED CUSTOMER, NO OPEN INVOICE, posts as a SALE paid by bank (FIN-175 slice 1b, 19 Dec 2026; PM/IN-BANK-CUSTOMER-SALE-API-PLAN-2026-12-19.md; cb-critic CHANGE + cb-api GO).
 * through POST /api/books/events kind bank_customer_sale and the engine's `sale_bill` event paid by bank.
 * HAND FIGURES (India, gross 1,000.00 at 18% included, the business run): tax 1000 x 18 / 118 = 152.54, sales 847.46.
 *   in the shop's own state: Dr 1500 Bank 1,000.00 · Cr 4000 Sales 847.46 · Cr CGST 76.27 · Cr SGST 76.27 (the customer nets to nil)
 *   another state: Dr Bank 1,000.00 · Cr Sales 847.46 · Cr IGST 152.54
 *   composition or not registered: Dr Bank 1,000.00 · Cr Sales 1,000.00, no tax, whatever kind was named
 * Proves, both directions: those lines and a Sales voucher · a second tap posts nothing more · no sale_kind or a kind the pack lacks = 422 SALE_NEEDS_KIND, nothing posted · a customer with no tax number and no place_of_supply is asked, never given the shop's state ·
 * an unconfirmed registration is refused in words (never taken as collecting) · a supplier or a stranger is refused · no client_ref is asked for · a zero kind (exempt) posts all sales · the return side READS this kind (TYPED_OUTPUT) and it is NAMED, not counted (typed-sales KINDS unchanged).
 * Owner of the return side: cb-accounting (lib/offrail-itc.js TYPED_OUTPUT).
 * Run: node tests/books-bank-customer-sale.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * UNIT      lib/books-bank-sale.js · lib/books-manual.js bank_customer_sale · lib/offrail-itc.js TYPED_OUTPUT · lib/typed-sales.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
require('../lib/country-setup-missing').requireAnswers = async () => null; /* W-28: these in-memory shops are not about the switch-on rule */
const { rig, counter, SHOP, CUST, SUPP } = require('./support/books-manual-rig.cjs');
const saleDoor = require('../lib/books-bank-sale'); /* the unit under test: kindRateOf is the rule of 'what kind of sale', refused when the pack lacks the kind */
const { ok, eq, done } = counter();
const D = '2026-10-05';
const SHOP_IN = { country: 'IN', currency_code: 'INR', gstn: '33AAAAA0000A1Z9', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } };

(async () => {
  console.log('\n══ IN — money from a customer with no open invoice is a sale ══\n');
  const R = await rig(SHOP_IN);
  if (!R) return;
  const { X, q } = R, T = X.T, setup = require('../lib/country-setup');
  let REG = 'regular';
  setup.registrationOfShop = async () => REG;
  setup.shopTaxNumber = async () => SHOP_IN.gstn;
  X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Priya Retail', customer: true, credit_days: 0 });
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [l.code, l.dr_minor, l.cr_minor]);
  const credits = (ref) => linesOf(entryOf('ev:bank_customer_sale:' + ref)).filter((l) => l[2] > 0).map((l) => l[2]).sort((a, b) => a - b);
  const send = (ref, extra) => q('POST', '/events', Object.assign({ kind: 'bank_customer_sale', date: D, amount: 1000, narration: 'UPI CUSTOMER PRIYA RETAIL', party_id: CUST, sale_kind: 'gst_18', place_of_supply: '33', client_ref: ref }, extra));
  const before = () => T.entries.length;
  const refused = async (name, ref, extra, code) => {
    const n = before(), r = await send(ref, extra), text = JSON.stringify(r.body);
    ok(name + ' → ' + r.status + ', nothing posted', r.status >= 400 && before() === n && !entryOf('ev:bank_customer_sale:' + ref) && (!code || text.indexOf(code) >= 0), text);
    return r;
  };

  const intra = await send('IN-intra', {});
  ok('a customer sale in the shop\'s own state posts', intra.status === 200 && intra.body.ok, JSON.stringify(intra.body));
  eq('…Cr Sales 847.46 · Cr CGST 76.27 · Cr SGST 76.27 (credits)', credits('IN-intra'), [7627, 7627, 84746]);
  eq('…Dr Bank 1,000.00 whole', linesOf(entryOf('ev:bank_customer_sale:IN-intra')).filter((l) => l[1] > 0), [['1500', 100000, 0]]);
  const again = await send('IN-intra', {});
  ok('a second tap with the same client_ref posts nothing more', again.status === 200 && T.entries.filter((e) => e.source_ref === 'ev:bank_customer_sale:IN-intra').length === 1, JSON.stringify(again.body));

  const customer = T.parties.find((p) => p.party_id === CUST);
  customer.gstin = '27AAAAA0000A1Z5'; /* another state than the shop's 33 */
  const inter = await send('IN-inter', { place_of_supply: undefined });
  ok('a customer whose number names another state posts', inter.status === 200 && inter.body.ok, JSON.stringify(inter.body));
  eq('…Cr Sales 847.46 · Cr IGST 152.54 (no CGST or SGST)', credits('IN-inter'), [15254, 84746]);
  delete customer.gstin;

  await refused('a customer with no number and no place_of_supply is ASKED, never given the shop\'s state', 'IN-noplace', { place_of_supply: undefined });
  await refused('no sale_kind is refused SALE_NEEDS_KIND', 'IN-nokind', { sale_kind: undefined }, 'SALE_NEEDS_KIND');
  await refused('a kind the pack lacks (gst_7) is refused SALE_NEEDS_KIND', 'IN-badkind', { sale_kind: 'gst_7' }, 'SALE_NEEDS_KIND');
  await refused('a supplier is refused', 'IN-supp', { party_id: SUPP });
  await refused('a stranger is refused', 'IN-stranger', { party_id: '99999999-9999-4999-8999-999999999999' });
  const nref = before(), noRef = await send(undefined, {});
  ok('no client_ref is asked for in words, nothing posted', noRef.status === 400 && before() === nref, JSON.stringify(noRef.body));

  const exempt = await send('IN-exempt', { sale_kind: 'exempt' });
  ok('a zero kind (exempt) posts', exempt.status === 200 && exempt.body.ok, JSON.stringify(exempt.body));
  eq('…all sales 1,000.00, no tax line', credits('IN-exempt'), [100000]);

  REG = 'composition';
  const comp = await send('IN-comp', {});
  ok('a composition shop posts the sale with no tax whatever kind was named', comp.status === 200 && comp.body.ok, JSON.stringify(comp.body));
  eq('…Cr Sales 1,000.00 only', credits('IN-comp'), [100000]);
  REG = 'unknown';
  await refused('a registration nobody has confirmed is refused in words (never taken as collecting)', 'IN-unknown', {});
  REG = 'regular';

  /* the return side: the kind is READ (TYPED_OUTPUT) and NAMED, never counted (KINDS unchanged: counting needs the rule-59 read by cb-country) */
  const itc = require('../lib/offrail-itc'), typed = require('../lib/typed-sales');
  ok('the return reads source refs of this kind (TYPED_OUTPUT)', new RegExp(itc.TYPED_OUTPUT).test('ev:bank_customer_sale:IN-intra'), itc.TYPED_OUTPUT);
  const wanted = [{ head: 'cgst', role: 'output_cgst' }, { head: 'sgst', role: 'output_sgst' }, { head: 'igst', role: 'output_igst' }];
  const rows = [{ entry_id: 'b1', role: 'sales', is_tax: false, minor: 84746, rate: '18', kind: 'bank_customer_sale', day: '2026-12-10' }, { entry_id: 'b1', role: 'output_cgst', is_tax: true, minor: 7627, rate: '18', kind: 'bank_customer_sale', day: '2026-12-10' }, { entry_id: 'b1', role: 'output_sgst', is_tax: true, minor: 7627, rate: '18', kind: 'bank_customer_sale', day: '2026-12-10' }];
  const part = typed.classify(typed.entriesFromRows(rows, wanted, 'INR'), '2026-12');
  ok('it is NAMED (left out of the return, told to the owner), not counted and not netted', part.counted.length === 0 && part.netted.length === 0 && part.named.length === 1, JSON.stringify(part.named.map((e) => e.id)));
  const left = typed.figuresOf(part.named);
  ok('…and the notice figure holds this entry\'s tax: CGST 76.27 + SGST 76.27', left && left.tax_minor.cgst === 7627 && left.tax_minor.sgst === 7627, JSON.stringify(left));
  const packed = { s: { country: 'IN' }, cur: 'INR' };
  ok('kindRateOf: gst_18 is a rate of the pack, exempt is a zero kind, gst_7 and nonsense are none (refused)', saleDoor.kindRateOf(packed, 'gst_18', D).rate === 18 && saleDoor.kindRateOf(packed, 'exempt', D).rate === 0 && saleDoor.kindRateOf(packed, 'gst_7', D) === null && saleDoor.kindRateOf(packed, 'nonsense', D) === null);
  R.close();
})().then(done);
