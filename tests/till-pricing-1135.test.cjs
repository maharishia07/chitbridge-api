/**
 * tests/till-pricing-1135.test.cjs - CAT-352 / CAT-347 / CAT-340: the counter prices with the ONE pricing engine and passes the chosen customer's groups to the ONE offers engine.
 * OWNS      the counter page's OWN functions (lifted from tools/tally-connector/till.html) over the REAL lib/pricing-engine.js and lib/offers-engine.js and the REAL tax engine.
 * Hand computation (from PM/sim-year/catalogue-readiness/expected.json, AUD, prices GST-inclusive 10%):
 *   CAT-352  Paint list 60.00, breaks from 4 at 55.00 and from 10 at 50.00: 12 units = 12 x 50.00 = 600.00; GST 600/11 = 54.545 -> 54.55. (Before: 12 x 60.00 = 720.00.)
 *   CAT-347  Primer 40.00, offer 10% off only for group "regular": a named regular customer 40.00 x 0.90 = 36.00; a walk-in 40.00; a named customer NOT in the group 40.00.
 *   CAT-340  the same paint rung as two lines (two shades, 6 + 6): breaks are read per ITEM (12 units) so each unit is 50.00 = 600.00 (before: 2 x 6 x 55.00 = 660.00).
 *   CTR-173  seat d5h10-cat on sit-au (Clove & Crate Grocers, AUD, GST-inclusive 10%): Olive oil 22.00 in Pantry, "Pantry week 10% off" scoped by applies_to.category_ids = [Pantry id].
 *            5 x 22.00 = 110.00 -> 10% off = 11.00 -> 99.00; GST 99.00/11 = 9.00 (before: 110.00, GST 10.00, the offer silently skipped because the line answered with the NAME "Pantry").
 *            Pasta 2 x 5.50 = 11.00 -> 9.90. Cold brew (Drinks) 6.00 stays 6.00. An offer on a PARENT category reaches a child through category_master[].parent.
 * Run: node tests/till-pricing-1135.test.cjs
 */
'use strict';
const path = require('path'), fs = require('fs'), vm = require('vm');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const ENGINE = { console, Math, Date, JSON, Object, Array, String, Number, Map, Set, Error, RegExp, isNaN, parseFloat, Intl };
ENGINE.window = ENGINE; ENGINE.self = ENGINE;
vm.createContext(ENGINE);
['tax-engine.browser.js', 'pricing-engine.js', 'offers-engine.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(API, 'lib', f), 'utf8'), ENGINE));
const MONEY = require(path.join(API, 'lib', 'money'));
const r2 = (n) => MONEY.round(Number(n) || 0);
const PAGE = fs.readFileSync(path.join(API, 'tools', 'tally-connector', 'till.html'), 'utf8').concat('\n', fs.readFileSync(path.join(API, 'tools', 'tally-connector', 'cb-words.js'), 'utf8')).replace(/\r\n/g, '\n');
function fnText(src, sig) {
  const at = src.indexOf(sig);
  if (at < 0) throw new Error(sig + ' is gone from the source - this test is measuring nothing');
  const end = src.indexOf('\n}\n', at);
  return src.slice(at, end + 2);
}
const LIFT = ['var QUIET_MAX = 200, QUIET = [];', 'function cbQuiet(', 'function billMoney(', 'function stateOfTaxId(', 'function billWhen(', 'function billStopMoney(', 'function noDayMoney(', 'function dayInZone(', 'function tzOpt(', 'function shopTz(',
  'function taxIncluded(', 'function taxInputOf(', 'function lineOf(', 'function pricedUnitOf(', 'function lineCategoriesOf(', 'function pricedAt(', 'function price(', 'function priceCartLine(', 'function stampTaxRate(', 'function custGroupsNow(', 'function itemQty(', 'function addItem(', 'function lineKey(', 'function moneyOf(', 'function moneyStop(',
  'function shelfRowOf(', 'function offersFor(', 'function offerEpoch(', 'var FILTER = { offer:false, cat:null, off:false, job:null }, OFFER_STAMP = null;'];
const SLAB10 = { definition_id: 'gst-10', kind: 'tax', name: 'GST 10%', rate: 10 };
const PAINT = { item_id: 'P', name: 'Paint 4L', price: 60, unit: 'piece', gst_rate: 10, pricing_kind: 'tiered', pricing_def_name: 'Paint breaks', pricing_tiers: [{ qty: 4, price: 55 }, { qty: 10, price: 50 }] };
const PRIMER = { item_id: 'R', name: 'Primer', price: 40, unit: 'piece', gst_rate: 10 };
const OFFER = { id: 'o1', kind: 'percent_off', label: 'Regulars 10% off', percent: 10, scope: 'line', customer_group: 'regular' };
const CUSTOMERS = [{ identity_id: 'c-reg', name: 'Rita Regular', groups: [], segment: 'regular' }, { identity_id: 'c-new', name: 'Nina New', groups: [], segment: 'new' }];

function counter(customerName) {
  const els = { cname: { value: customerName || '' } };
  const ctx = {
    window: ENGINE, CBPricing: ENGINE.CBPricing, CBOffers: ENGINE.CBOffers, CBTax: ENGINE.CBTax, CBRegulation: ENGINE.CBRegulation, console, Object, Array, String, Number, JSON, Math, Date, Promise, isNaN,
    CBVariant: { keyOf: (id, mods) => id + (mods && mods.length ? '|' + JSON.stringify(mods) : ''), addedPrice: () => 0 },
    CBUnits: require('../lib/units'), MONEY: () => MONEY, r2, rmoney: r2, esc: (v) => String(v == null ? '' : v), money: (v) => (Number(v) || 0).toFixed(2),
    S: { shop: { name: 'Riverbend', abn: '12345679016', country: 'AU', reg_type: 'regular', currency: 'AUD' }, slabs: [SLAB10], categories: [], face: {}, at: '2026-11-27T05:00:00.000Z', offers: [OFFER], customers: CUSTOMERS,
         policy: { price_includes_tax: 'yes' } },
    CART: [], BILL_DELIVERY: null,
    packSplitsByState: () => false, shopTax: () => ({ charges: true, kind: 'tax' }), shopCur: () => 'AUD', custKnown: () => null, schemeWord: () => 'GST',
    modAdd: () => 0, shopDayOf: () => true, netKey: (k) => k, EV: null, ageOf: () => null, stampBands() {}, paintCartRow: () => true, paintCart() {}, paintTotals() {}, paintQuick() {}, paintHits() {}, paintDayPill() {}, draftSave() {},
    document: { getElementById: (id) => els[id] || { value: '', textContent: '', innerHTML: '' }, querySelectorAll: () => [] },
  };
  vm.createContext(ctx);
  vm.runInContext(LIFT.map((s) => fnText(PAGE, s)).join('\n'), ctx);
  const add = (item, qty, mods) => { ctx.__i = item; ctx.__m = mods || null; vm.runInContext('addItem(__i, ' + qty + ', __m)', ctx); };
  return { ctx, add, run: () => vm.runInContext('price(), billMoney()', ctx), line: (n) => ctx.CART[n || 0] };
}
const minor = (v) => Math.round(Number(v) * 100);

/* CAT-352 */
let c = counter(); c.add(PAINT, 12); let m = c.run();
ok('CAT-352: 12 units on a 60.00 list with a break from 10 at 50.00 ring 600.00, not 720.00', minor(c.line().net) === 60000, 'net ' + c.line().net);
ok('CAT-352: the books figure follows the priced unit: GST 54.55', minor(m.tax) === 5455, 'tax ' + m.tax);
c = counter(); c.add(PAINT, 3); c.run(); ok('CAT-352: 3 units sit below the first break and stay at the list 60.00 (180.00)', minor(c.line().net) === 18000, 'net ' + c.line().net);
c = counter(); c.add(PAINT, 5); c.run(); ok('CAT-352: 5 units take the first break, 55.00 each (275.00)', minor(c.line().net) === 27500, 'net ' + c.line().net);

/* CAT-340: the quantity is the ITEM's, not the line's */
c = counter(); c.add(PAINT, 6, [{ group: 'Shade', option: 'Navy' }]); c.add(PAINT, 6, [{ group: 'Shade', option: 'Teal' }]); c.run();
ok('CAT-340: two lines of one item (6 + 6) are two lines', c.ctx.CART.length === 2, 'lines ' + c.ctx.CART.length);
ok('CAT-340: breaks are read on the 12 units of the ITEM: each line is 6 x 50.00 = 300.00', c.ctx.CART.every((l) => minor(l.net) === 30000), c.ctx.CART.map((l) => l.net).join(','));

/* CAT-347 */
c = counter('Rita Regular'); c.add(PRIMER, 1); c.run();
ok('CAT-347: a named customer in group "regular" gets the customer-only offer: Primer 36.00', minor(c.line().net) === 3600, 'net ' + c.line().net);
c = counter(''); c.add(PRIMER, 1); c.run();
ok('CAT-347: a walk-in gets no customer-only offer, by design: Primer 40.00', minor(c.line().net) === 4000, 'net ' + c.line().net);
c = counter('Nina New'); c.add(PRIMER, 1); c.run();
ok('CAT-347: a named customer NOT in the group pays 40.00', minor(c.line().net) === 4000, 'net ' + c.line().net);
c = counter('Rita Regular'); c.ctx.S.customers = [{ identity_id: 'c-reg', name: 'Rita Regular', groups: ['trade'], segment: 'new' }]; c.ctx.S.offers = [Object.assign({}, OFFER, { customer_group: 'group:trade' })]; c.add(PRIMER, 1); c.run();
ok('CAT-347: a named group the seller placed the customer in ("group:trade") applies too', minor(c.line().net) === 3600, 'net ' + c.line().net);

/* CTR-173: a category offer reaches the bill and the shelf by the category IDS (the seat's own rows from sit-au d5h10-cat) */
const PANTRY = '041599d5-d862-402e-ba8f-b82e4c723725', DRINKS = '09c0fdba-0711-4567-b14e-f7f773f24c42', SPICES = 'c0ffee00-0000-4000-8000-000000000001';
const OLIVE = { item_id: '7c6351ed-53f2-47ee-8c58-457ff66069fe', name: 'Olive oil', price: 22, unit: 'piece', gst_rate: 10, categories: [PANTRY], category: 'Pantry', category_id: PANTRY, offers_excluded: [] };
const PASTA = { item_id: '7e40a0db-f478-4aa9-a556-5fad076f0d05', name: 'Pasta', price: 5.5, unit: 'piece', gst_rate: 10, categories: [PANTRY], category: 'Pantry', category_id: PANTRY, offers_excluded: [] };
const BREW = { item_id: 'd1fadecc-5cc6-4440-91e6-0c8f99414df7', name: 'Cold brew', price: 6, unit: 'piece', gst_rate: 10, categories: [DRINKS], category: 'Drinks', category_id: DRINKS, offers_excluded: [] };
const PANTRY_WEEK = { id: 'be915448-3faf-403d-9477-a5af4da844e0', kind: 'percent_off', label: 'Pantry week 10% off', percent: 10, applies_to: { category_ids: [PANTRY] } };
const MASTER = [{ id: DRINKS, name: 'Drinks', status: 'live', parent: null }, { id: PANTRY, name: 'Pantry', status: 'live', parent: null }];
const grocer = (offers, master) => { const k = counter(''); k.ctx.S.offers = offers || [PANTRY_WEEK]; k.ctx.S.category_master = master || MASTER; k.ctx.S.items = [OLIVE, PASTA, BREW]; return k; };
const chips = (k, item) => { k.ctx.__i = Object.assign({}, item); return vm.runInContext('offersFor(__i)', k.ctx); };

c = grocer(); c.add(OLIVE, 5); m = c.run();
ok('CTR-173: 5 Olive oil at 22.00 under "Pantry week 10% off" ring 99.00, not 110.00', minor(c.line().net) === 9900 && minor(c.line().gross) === 11000, 'gross ' + c.line().gross + ' net ' + c.line().net);
ok('CTR-173: the discount on the line is 11.00', minor(c.line().save) === 1100 && c.line().off === true, 'save ' + c.line().save);
ok('CTR-173: GST is worked on the discounted value: 99.00 / 11 = 9.00 (not 10.00), total 99.00', minor(m.tax) === 900 && minor(m.total) === 9900, 'tax ' + m.tax + ' total ' + m.total);
c = grocer(); c.add(PASTA, 2); c.add(BREW, 1); m = c.run();
ok('CTR-173: Pasta 2 x 5.50 rings 9.90; Cold brew in Drinks stays 6.00', minor(c.line(0).net) === 990 && minor(c.line(1).net) === 600, c.ctx.CART.map((l) => l.net).join(','));
ok('CTR-173: that bill totals 15.90 with GST 15.90 / 11 = 1.45', minor(m.total) === 1590 && minor(m.tax) === 145, 'total ' + m.total + ' tax ' + m.tax);
c = grocer();
ok('CTR-173: the shelf promises what the bill gives: Olive oil shows the offer, Cold brew none', chips(c, OLIVE).length === 1 && chips(c, BREW).length === 0, chips(c, OLIVE).length + ' / ' + chips(c, BREW).length);
ok('CTR-173: a product the shop took OUT of the offer shows none on the shelf', chips(c, Object.assign({}, OLIVE, { offers_excluded: [PANTRY_WEEK.id] })).length === 0);
/* an offer on a PARENT category reaches a product filed under its child, through the master's parent */
const CUMIN = { item_id: 'cumin-1', name: 'Cumin', price: 4.4, unit: 'piece', gst_rate: 10, categories: [SPICES], category: 'Spices', category_id: SPICES };
c = grocer(null, MASTER.concat([{ id: SPICES, name: 'Spices', status: 'live', parent: PANTRY }])); c.add(CUMIN, 5); c.run();
ok('CTR-173: Cumin in Spices (under Pantry) takes the Pantry offer: 5 x 4.40 = 22.00 -> 19.80', minor(c.line().net) === 1980, 'net ' + c.line().net);
c = grocer(null, MASTER.concat([{ id: SPICES, name: 'Spices', status: 'live' }])); c.add(CUMIN, 5); c.run();
ok('CTR-173: a master from an older server (no parent) still bills, at the full 22.00, never a crash', minor(c.line().net) === 2200, 'net ' + c.line().net);
c = grocer(null, [{ id: SPICES, name: 'Spices', parent: PANTRY }, { id: PANTRY, name: 'Pantry', parent: SPICES }]); c.add(CUMIN, 5); c.run();
ok('CTR-173: a parent loop in the master ends (the engine stops at a repeat) and the offer still applies', minor(c.line().net) === 1980, 'net ' + c.line().net);
/* the guard: a NAME never stands in for an id again */
c = grocer(); c.ctx.CART.push({ key: 'n', item_id: 'n', name: 'Named only', unit: 'piece', price: 22, qty: 5, category: 'Pantry', item_data: { category: 'Pantry' } });
const named = vm.runInContext('lineOf(CART[0])', c.ctx);
ok('CTR-173 guard: a row that carries only the category NAME sends no category to the engine', named.categories.length === 0 && !('category' in named), JSON.stringify({ categories: named.categories, category: named.category }));
c = grocer(); c.add(OLIVE, 1);
const sent = vm.runInContext('lineOf(CART[0])', c.ctx);
ok('CTR-173 guard: a billed line sends the product category ids, exactly', JSON.stringify(sent.categories) === JSON.stringify([PANTRY]), JSON.stringify(sent.categories));
const catFn = fnText(PAGE, 'function lineCategoriesOf('), lineFn = fnText(PAGE, 'function lineOf(');
ok('CTR-173 guard: lineCategoriesOf reads through CBOffers.lineCategories (the one reader) and never the name key', /CBOffers\.lineCategories\(\{ category_ids: ids \}, parentOf\)/.test(catFn) && !/[cd]\.category\b(?!_)/.test(catFn) && !/[cd]\.category\b(?!_)/.test(lineFn));
ok('CTR-173 guard: no shelf caller describes a product by its category name', !/item_data:\{ category:i\.category/.test(PAGE) && (PAGE.match(/lineOf\(shelfRowOf\(/g) || []).length === 3);
/* a till served beside an old cached engine (no lineCategories) still applies the offer on the plain ids */
c = grocer(); const keptReader = c.ctx.CBOffers.lineCategories; c.ctx.CBOffers.lineCategories = undefined; c.add(OLIVE, 5);
const oldEngine = vm.runInContext('lineCategoriesOf(CART[0], CART[0].item_data)', c.ctx); c.ctx.CBOffers.lineCategories = keptReader;
ok('CTR-173: without the engine reader the line still answers its own ids', JSON.stringify(oldEngine) === JSON.stringify([PANTRY]), JSON.stringify(oldEngine));
const tillRoute = fs.readFileSync(path.join(API, 'routes', 'till.js'), 'utf8'), catLib = fs.readFileSync(path.join(API, 'lib', 'categories.js'), 'utf8');
ok('CTR-173: the snapshot category master carries each category parent', /category_master: catList\.map\(\(item\) => \(\{ id: item\.id, name: item\.name, status: item\.status, parent: item\.parent \|\| null \}\)\)/.test(tillRoute) && /rules->>'parent' AS parent/.test(catLib));

/* the snapshot carries what the counter needs */
const src = fs.readFileSync(path.join(API, 'routes', 'till.js'), 'utf8');
ok('CAT-347: the snapshot ships the customer-only offers (all: true) and each customer segment', /liveOffers\(\{ entity_id, withEntity, viewer: null, groups: \[\], all: true \}\)/.test(src) && /AS segment/.test(src));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
