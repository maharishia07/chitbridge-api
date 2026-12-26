'use strict';
/**
 * tests/cat-251-reprice-tiers.test.cjs — MONEY WAVE 1 · M5 (CAT-251): REPRICE FROM THE CATALOGUE HONOURS THE PRICING STRUCTURE.
 * lib/reprice.js read the shelf (list) price; invoice/build reads the product's structure at the quantity (services.priceLine). Now reprice asks the same reader.
 * Hand expectations (INR; Rice list 100.00 per kg, tiered: from 10 kg each 80.00 — api tier shape { qty, price }; below the first break the list price applies):
 *   line 20 kg -> will_price to 80.00 (main says 100.00) · line 5 kg -> 100.00 (below the first break) · line 20 kg already at 80.00 -> unchanged
 *   apply writes 80.00 x 20 = 1,600.00 for the 20 kg line, as an amendment carrying the price 80, currency INR
 *   a tiered product with no list price and a line below the first break has no price: needs_price with the engine's why (never 0)
 * CUR-1 (26 Dec 2026): order INR 100.00, catalogue USD 100.00 -> needs_price (never "unchanged"); USD 120.00 -> needs_price, applied 0; bare 120.00 in an INR shop -> 120.00 INR; bare in a shop with no money of its own -> needs_price, no throw
 * No DB: the catalogue loader, the matcher and the amendment writer are stood in; the pricing reader is the real one. Run: node --test tests/cat-251-reprice-tiers.test.cjs
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://u:p@127.0.0.1:5432/x';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require.cache[require.resolve(path.join(__dirname, '..', 'db'))] = { exports: { query: async () => ({ rows: [] }), withEntity: async (_id, fn) => fn({ query: async () => ({ rows: [] }) }), onEntity: async (_id, _db, fn) => fn({ query: async () => ({ rows: [] }) }) /* ACC-323: reprice asks lib/invoice-issued first; no header row = not issued */ } };
const stub = (file, exports) => (require.cache[require.resolve(path.join(__dirname, '..', 'lib', file))] = { id: file, filename: file, loaded: true, exports });

const RICE = { name: 'Rice', price: { amount: 100, currency: 'INR' }, pricing_kind: 'tiered', pricing_tiers: [{ qty: 10, price: 80 }] };
const NEG = { name: 'Jeera', price: { amount: -5, currency: 'INR' }, pricing_kind: 'tiered', pricing_tiers: [{ qty: 10, price: 80 }] };
const NO_LIST = { name: 'Dal', pricing_kind: 'tiered', pricing_tiers: [{ qty: 10, price: 80 }] };
const OIL = { name: 'Oil', price: { amount: 100, currency: 'USD' } };
const GHEE = { name: 'Ghee', price: { amount: 120, currency: 'USD' } };
const SALT = { name: 'Salt', price: 120 };
let ROWS = [];
let ORDER_MONEY = null; /* the currency the order states (lib/currency-cells currencyOfChit) */
let SHOP_MONEY = null; /* the shop's own (lib/regional currencyFor) */
let ON_SHELF = [];
require('../lib/currency-cells').currencyOfChit = async () => ORDER_MONEY;
require('../lib/regional').currencyFor = async () => SHOP_MONEY;
const WRITTEN = [];
stub('itemmatch', {
  loadCatalogue: async () => ({ items: [RICE, NO_LIST, NEG].concat(ON_SHELF) }),
  match: (phrase) => ({ item: ON_SHELF.find((item) => item.name === phrase) || (/dal/i.test(phrase) ? NO_LIST : /jeera/i.test(phrase) ? NEG : RICE) })
});
stub('amend', {
  readLines: async () => ROWS,
  frozenItems: async () => [], /* apply reads each line's place in the sent payload; these hand cases are about the price, which is unchanged */
  record: async (_e, _c, edits) => (WRITTEN.push(...edits), { amendments: edits })
});
const reprice = require('../lib/reprice');
const line = (id, particulars, quantity, price) => ({ line_id: id, particulars, quantity, unit: 'kg', price });

test('20 kg is priced at the tier, 80.00 (not the list 100.00); 5 kg stays at the list; 20 kg at 80.00 is unchanged', async () => {
  ROWS = [line('a', 'Rice', 20, null), line('b', 'Rice', 5, null), line('c', 'Rice', 20, 80)];
  const plan = await reprice.plan('E1', 'C1', {});
  const to = Object.fromEntries(plan.will_price.map((item) => [item.line_id, item.to]));
  assert.deepEqual(to, { a: 80, b: 100 });
  assert.equal(plan.will_price.find((item) => item.line_id === 'a').currency, 'INR');
  assert.equal(plan.will_price.find((item) => item.line_id === 'a').structure, 'tiered');
  assert.deepEqual(plan.unchanged.map((item) => item.line_id), ['c']);
});
test('apply writes 80.00 x 20 kg = 1,600.00 as an amendment', async () => {
  ROWS = [line('a', 'Rice', 20, null)];
  WRITTEN.length = 0;
  const out = await reprice.apply('E1', 'C1', {}, { by: 'tester' });
  assert.equal(out.applied, 1);
  const edit = WRITTEN[0].line;
  assert.equal(edit.price, 80);
  assert.equal(edit.price * edit.quantity, 1600);
});
test('a tiered product with no list price, below the first break, is needs_price with the engine\'s words, never 0', async () => {
  ROWS = [line('d', 'Dal', 5, null)];
  const plan = await reprice.plan('E1', 'C1', {});
  assert.equal(plan.will_price.length, 0);
  assert.equal(plan.needs_price.length, 1);
  assert.ok(plan.needs_price[0].reason && plan.needs_price[0].reason.length > 0);
});
test('CAT-251 + CAT-324 together: a stored negative list price is no price below the first break, the tier still prices above it (Jeera list -5.00, from 10 kg 80.00)', async () => {
  ROWS = [line('e', 'Jeera', 20, null), line('f', 'Jeera', 5, null)];
  const plan = await reprice.plan('E1', 'C1', {});
  assert.deepEqual(plan.will_price.map((item) => [item.line_id, item.to]), [['e', 80]]); // 20 kg: the 80.00 tier, never the -5.00 list
  assert.deepEqual(plan.needs_price.map((item) => item.line_id), ['f']); // 5 kg: only the negative list applies, so no price (never -5, never 0)
});
test('CUR-1: a catalogue price in another currency is never written on the order, and never called right: USD 100.00 on INR 100.00, USD 120.00 on INR 100.00', async () => {
  ON_SHELF = [OIL, GHEE];
  ORDER_MONEY = 'INR';
  ROWS = [line('g', 'Oil', 1, 100), line('h', 'Ghee', 1, 100), line('i', 'Rice', 5, null)];
  WRITTEN.length = 0;
  const out = await reprice.apply('E1', 'C1', {}, { by: 'tester' });
  assert.deepEqual(out.needs_price.map((item) => item.line_id), ['g', 'h']);
  assert.deepEqual(out.unchanged, []);
  assert.equal(out.needs_price[0].reason, 'The catalogue price is in USD, this order is in INR. Type the price yourself.');
  assert.equal(out.applied, 1); // the rupee line beside them is priced as before
  assert.deepEqual(WRITTEN.map((edit) => [edit.line_id, edit.line.price]), [['i', 100]]);
});
test('CUR-1: an order that names no currency keeps the answer it had', async () => {
  ON_SHELF = [OIL, GHEE];
  ORDER_MONEY = null;
  ROWS = [line('g', 'Oil', 1, 100), line('h', 'Ghee', 1, 100)];
  const plan = await reprice.plan('E1', 'C1', {});
  assert.deepEqual(plan.unchanged.map((item) => item.line_id), ['g']);
  assert.deepEqual(plan.will_price.map((item) => [item.line_id, item.to, item.currency]), [['h', 120, 'USD']]);
});
test('CUR-1: a bare catalogue price is the shop\'s own money; a shop that states none gets the sentence, never a thrown 500', async () => {
  ON_SHELF = [SALT];
  ORDER_MONEY = 'INR';
  ROWS = [line('j', 'Salt', 1, null)];
  SHOP_MONEY = 'INR';
  assert.deepEqual((await reprice.plan('E1', 'C1', {})).will_price.map((item) => [item.to, item.currency]), [[120, 'INR']]);
  SHOP_MONEY = 'AUD';
  assert.match((await reprice.plan('E1', 'C1', {})).needs_price[0].reason, /is in AUD, this order is in INR/);
  SHOP_MONEY = null;
  assert.equal((await reprice.plan('E1', 'C1', {})).needs_price[0].reason, require('../lib/regional').NO_CURRENCY_SAYS);
});
test('CUR-1: a correction that newly names another currency is refused; the currency a stored line already carried, sent back by the correction card, is no statement', async () => {
  const cells = require('../lib/currency-cells');
  const db = require('../db');
  const real = db.withEntity;
  const reads = [];
  /* an order in AUD whose first line still carries the INR it was sent with; the second line names none */
  db.withEntity = async (_id, fn) => fn({ query: async (sql) => (reads.push(sql), { rows: [/line_items/.test(sql) ? { line_items: [{ currency: 'INR', price: 100 }, {}] } : { currency_code: 'AUD' }] }) });
  const edit = (line_index, line) => ({ line_index, line: Object.assign({ particulars: 'Pump', quantity: 2, price: 100 }, line) });
  try {
    await cells.refuseOtherMoney('E1', 'C1', [edit(0, {}), { line_index: 1, line: null }]);
    assert.equal(reads.length, 0); // no edit names a currency: nothing is read
    await cells.refuseOtherMoney('E1', 'C1', [edit(0, { currency: 'INR' })]); // the echo: the stored code beside the stored price, only the quantity is new
    await cells.refuseOtherMoney('E1', 'C1', [edit(1, { currency: 'AUD' })]); // the order's own
    const wrong = (e) => e.status === 409 && e.code === 'CURRENCY_MISMATCH' && /This order is in AUD, and one price says USD/.test(e.message);
    await assert.rejects(cells.refuseOtherMoney('E1', 'C1', [edit(0, { currency: 'INR' }), edit(1, { currency: 'USD' })]), wrong);
    await assert.rejects(cells.refuseOtherMoney('E1', 'C1', [edit(0, { currency: 'INR', price: 90 })]), /This order is in AUD, and one price says INR/); // a new price in the old currency is a statement
    await assert.rejects(cells.refuseOtherMoney('E1', 'C1', [edit(0, { price: { amount: 100, currency: 'USD' } })]), wrong);
  } finally {
    db.withEntity = real;
  }
  assert.deepEqual(cells.withoutCurrency({ price: 5, currency: 'INR' }), { price: 5 });
  assert.equal(cells.withoutCurrency(null), null);
});
