// @guard
/**
 * tests/acc514-shop-default-tax.test.cjs — ACC-514 (the owner 11 Dec 2026): THE TAX A NEW INVOICE OR BILL STARTS ON (lib/default-tax-rate.js shopDefaultOf).
 *
 * OWNS      shopDefaultOf with a shop stand-in: IN registered → 18 (pack default_rate, flag unset); IN registered, owner's flag 5 → 5; IN flag not in the menu → none; IN unregistered → 0; IN composition / registration unknown → none;
 *           AU registered → 10 and AE → 5 (the pack's standard_rate, the SAME rule); AU unregistered → 0 (No tax in every country); a read error → none (fails open); the bill rule rides on the PACK
 *           (IN: bill_needs_number true; AU/AE false); withShopDefault writes `default` / `default_needs_supplier_number` onto the tax_rate field only; policy.packRateDefaultOf in basis points.
 *           Hand figure: a tax-inclusive IN invoice of 1,180.00 at 18% → taxable 1,000.00, GST 180.00 = 90.00 CGST + 90.00 SGST (1180 / 1.18 = 1000).
 * CALLED BY by hand: node tests/acc514-shop-default-tax.test.cjs
 * FLOW      shop row (country · tax id · registration · policy_flags) → shopDefaultOf → { rate, bill_needs_number } → GET /events tax_rate.default → web books-doc
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
const path = require('path');
const HERE = path.join(__dirname, '..');
const countrySetup = require(path.join(HERE, 'lib', 'country-setup'));
const dflt = require(path.join(HERE, 'lib', 'default-tax-rate'));
const policy = require(path.join(HERE, 'lib', 'policy'));
const billTax = require(path.join(HERE, 'lib', 'books-manual-bill-tax'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

(async () => {
  console.log('\n== ACC-514 · the tax a new invoice or bill starts on ==\n');
  let shop = {};
  countrySetup.migrated = async () => true;
  const said = { regular: { registered: true }, unregistered: { registered: false }, unknown: null };
  const query = async () => ({ rows: [shop] });
  const start = async (s, reg) => { shop = Object.assign({}, s, { tax_registration: said[reg || 'regular'] }); return dflt.shopDefaultOf('e1', query); };
  const IN_GSTIN = '27AAPFU0939F1ZV';

  let out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: {} });
  ok('IN registered, flag unset: the pack default 18, and a bill needs the supplier number', out.rate === 18 && out.bill_needs_number === true, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: { default_tax_rate_bp: 500 } });
  ok('IN registered, the owner set 5%: 5 (the flag wins over the pack)', out.rate === 5, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: { default_tax_rate_bp: 25 } });
  ok('IN registered, owner set 0.25%: 0.25 survives (basis points, no truncation)', out.rate === 0.25, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: { default_tax_rate_bp: 1234 } });
  ok('IN flag 12.34% is no rate of the pack menu: none, never a guess', out.rate === null && out.bill_needs_number === false, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: { default_tax_rate_bp: 0 } });
  ok('IN flag 0: start on No tax (rate 0), no bill rule', out.rate === 0 && out.bill_needs_number === false, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: null, policy_flags: {} }, 'unregistered');
  ok('IN NOT registered (said so): No tax, rate 0', out.rate === 0 && out.bill_needs_number === false, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: null, policy_flags: {} }, 'unknown');
  ok('IN registration nobody said, no tax id: none (the form asks)', out.rate === null, JSON.stringify(out));
  out = await start({ country: 'IN', gstn: IN_GSTIN, policy_flags: { gst_registration: 'composition' } });
  ok('IN composition seller does not charge GST: none (never 18)', out.rate === null || out.rate === 0, JSON.stringify(out));

  out = await start({ country: 'AU', gstn: '12345678901', policy_flags: {} });
  ok('AU registered: the pack standard rate 10 (the same rule, no bill rule)', out.rate === 10 && out.bill_needs_number === false, JSON.stringify(out));
  out = await start({ country: 'AE', gstn: '100123456700003', policy_flags: {} });
  ok('AE registered: 5, no bill rule', out.rate === 5 && out.bill_needs_number === false, JSON.stringify(out));
  out = await start({ country: 'AU', gstn: null, policy_flags: {} }, 'unregistered');
  ok('AU NOT registered: No tax in every country (it no longer starts on 10)', out.rate === 0, JSON.stringify(out));
  out = await start({ country: 'AU', gstn: '12345678901', policy_flags: { default_tax_rate_bp: 0 } });
  ok('AU registered, owner set 0: starts on No tax (the flag decides in every country)', out.rate === 0, JSON.stringify(out));

  const failing = await dflt.shopDefaultOf('e1', async () => { throw new Error('db down'); });
  ok('a shop that cannot be read answers no default (fails open, the form keeps its own rule)', failing.rate === null && failing.bill_needs_number === false);

  /* the one reader of the starting rate: policy.flagOf / packRateDefaultOf, in basis points, the number lives in the pack */
  ok('policy: unset flag → the pack in basis points (IN 1800 · AU 1000 · AE 500 · NZ 1500); a pack naming none → null', policy.flagOf({}, 'default_tax_rate_bp', 'IN') === 1800 && policy.flagOf({}, 'default_tax_rate_bp', 'AU') === 1000
    && policy.flagOf({}, 'default_tax_rate_bp', 'AE') === 500 && policy.flagOf({}, 'default_tax_rate_bp', 'NZ') === 1500 && policy.flagOf({}, 'default_tax_rate_bp', 'US') === null, [1800, 1000, 500, 1500].join() + ' / ' + policy.flagOf({}, 'default_tax_rate_bp', 'US'));
  ok('policy: the owner\'s stored 500 beats the pack; a junk value falls back to the pack', policy.flagOf({ default_tax_rate_bp: 500 }, 'default_tax_rate_bp', 'IN') === 500 && policy.flagOf({ default_tax_rate_bp: 'x' }, 'default_tax_rate_bp', 'IN') === 1800);
  ok('policy: the flag is the owner\'s alone', policy.refusalFor({ default_tax_rate_bp: 500 }, false) !== null && policy.refusalFor({ default_tax_rate_bp: 500 }, true) === null);

  /* the wire: the field carries the default; nothing else is touched; no answer = the field is left as it was */
  const grid = () => ({ events: [{ kind: 'expense', fields: [{ key: 'amount' }, { key: 'tax_rate', options: [{ v: '0', l: 'No GST' }, { v: '18', l: '18% GST included' }] }] }, { kind: 'transfer', fields: [{ key: 'amount' }] }] });
  let g = billTax.withShopDefault(grid(), { rate: 18, bill_needs_number: true });
  const field = g.events[0].fields[1];
  ok('withShopDefault writes default "18" and default_needs_supplier_number on the tax_rate field only', field.default === '18' && field.default_needs_supplier_number === true && g.events[0].fields[0].default === undefined && g.events[1].fields[0].default === undefined);
  g = billTax.withShopDefault(grid(), { rate: 0, bill_needs_number: false });
  ok('an unregistered shop: default "0" and no bill rule', g.events[0].fields[1].default === '0' && g.events[0].fields[1].default_needs_supplier_number === undefined);
  g = billTax.withShopDefault(grid(), { rate: null, bill_needs_number: false });
  ok('no answer: the field is left exactly as it was', g.events[0].fields[1].default === undefined);

  /* the money, by hand, through the one engine (tax-lines.invoiceFor, the books form's own): 1,180.00 inclusive at 18%: taxable 1,000.00 · same state 90.00 CGST + 90.00 SGST · other state 180.00 IGST */
  const taxLines = require(path.join(HERE, 'lib', 'tax-lines'));
  const party = (gstin, name, state) => Object.assign(taxLines.partyOf({ gstn: gstin, display_name: name, country: 'IN' }), { Pos: state, State: state });
  const bill = (buyerGstin, state) => taxLines.invoiceFor({ lines: [{ name: 'Services', qty: 1, unit_price: 1180, gst_rate: 18 }], seller: taxLines.partyOf({ gstn: IN_GSTIN, display_name: 'S', country: 'IN' }), buyer: party(buyerGstin, 'B', state), currency: 'INR', priceIncludesTax: true, at: '2026-12-11', purpose: 'sale' }).invoice.ItemList[0];
  const same = bill('27AAACB2230M1ZP', '27'), other = bill('29AAACB2230M1ZP', '29');
  ok('hand: 1,180.00 inclusive at 18%, same state → taxable 1,000 · CGST 90 · SGST 90 · IGST 0', same.AssAmt === 1000 && same.CgstAmt === 90 && same.SgstAmt === 90 && same.IgstAmt === 0, JSON.stringify(same));
  ok('hand: the same invoice to another state → taxable 1,000 · IGST 180 · no CGST or SGST', other.AssAmt === 1000 && other.IgstAmt === 180 && other.CgstAmt === 0 && other.SgstAmt === 0, JSON.stringify(other));

  /* the ONE pair of percent ↔ basis points (lib/policy-pack-default): every pack rate round-trips; a pack that names no rate answers the flag's own default, never India's */
  const packDefault = require(path.join(HERE, 'lib', 'policy-pack-default'));
  const rates = [0.25, 1.5, 3, 5, 7, 10, 15, 18, 40, 0.57];
  ok('basis points: 0.25 → 25 · 1.5 → 150 · 18 → 1800 and back; every menu rate (and 0.57, 7) round-trips whole', packDefault.basisPointsOfRate(0.25) === 25 && packDefault.basisPointsOfRate(1.5) === 150 && packDefault.basisPointsOfRate(18) === 1800
    && packDefault.rateOfBasisPoints(25) === 0.25 && packDefault.rateOfBasisPoints(150) === 1.5 && packDefault.rateOfBasisPoints(1800) === 18 && rates.every((rate) => packDefault.rateOfBasisPoints(packDefault.basisPointsOfRate(rate)) === rate), rates.map((rate) => packDefault.rateOfBasisPoints(packDefault.basisPointsOfRate(rate))).join());
  const rateFlag = { packRate: true, def: null };
  ok('the pack default is never India\'s: a pack that names no rate (US) answers the flag\'s own default (null), a known one answers its pack (IN 1800 · AU 1000)', packDefault.defaultOf(rateFlag, 'US') === null && packDefault.defaultOf(rateFlag, null) === null && packDefault.defaultOf(rateFlag, 'IN') === 1800 && packDefault.defaultOf(rateFlag, 'AU') === 1000);

  /* the door: the grid takes the shop's starting tax through the caller's OWN query (the db query: it binds the read to the shop), fails closed on a shop that cannot be read */
  shop = { country: 'AU', gstn: '12345678901', policy_flags: {}, tax_registration: said.regular };
  const taxGrid = await billTax.gridWithShopDefault(grid(), 'e1', query);
  ok('gridWithShopDefault: the tax_rate field starts on the shop\'s rate (AU 10) and no other field is touched', taxGrid.events[0].fields[1].default === '10' && taxGrid.events[0].fields[0].default === undefined && taxGrid.events[1].fields[0].default === undefined, JSON.stringify(taxGrid.events[0].fields));
  const unread = await billTax.gridWithShopDefault(grid(), 'e1', async () => { throw new Error('db down'); });
  ok('gridWithShopDefault: a shop that cannot be read leaves the grid as it was (the form keeps its own rule)', unread.events[0].fields[1].default === undefined);

  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
