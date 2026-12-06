'use strict';
// @guard
/**
 * tests/books-stock-value.test.cjs — lib/books-stock-value.js (extracted from books-period.js, W-32 readability): the refusal path of the stock valuation, each rule on its own.
 * Hand figures: a shelf with one record that does not replay, one below zero, one uncosted: each is refused with its own code, naming the items; a clean shelf passes (nothing thrown).
 * MUTATION: drop one of the three checks and its test FAILS (fail-closed).
 */
const assert = require('assert');
const V = require('../lib/books-stock-value');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const refuse = (reason, code) => Object.assign(new Error(reason), { code, refused: true });
const handle = { query: async (sql, args) => ({ rows: args[1].map((id) => ({ id, name: 'Item ' + id })) }) };
const shelf = (over) => Object.assign({ unreadable: [], below_zero: [], uncosted: [] }, over);
const refusal = async (over) => { try { await V.refuseUnvaluableStock(handle, 'e1', shelf(over), '2026-10-31', refuse); return null; } catch (e) { return e; } };

(async () => {
  await it('a clean shelf passes: nothing is refused', async () => assert.strictEqual(await refusal({}), null));
  await it('refusal path: a record that does not replay is STOCK_UNREADABLE and names its item', async () => {
    const e = await refusal({ unreadable: ['p1'] });
    assert.strictEqual(e.code, 'STOCK_UNREADABLE');
    assert.deepStrictEqual(e.items, ['Item p1']);
    assert.match(e.message, /Count it/);
  });
  await it('refusal path: items below zero are STOCK_BELOW_ZERO, said in the plural for more than one', async () => {
    const e = await refusal({ below_zero: ['p1', 'p2'] });
    assert.strictEqual(e.code, 'STOCK_BELOW_ZERO');
    assert.match(e.message, /Item p1, Item p2 went below zero by 2026-10-31/);
    assert.match(e.message, /Count them/);
  });
  await it('fail-closed: an item that came in with no cost is STOCK_UNCOSTED; the first failing rule speaks (unreadable before below zero before uncosted)', async () => {
    assert.strictEqual((await refusal({ uncosted: ['p9'] })).code, 'STOCK_UNCOSTED');
    assert.strictEqual((await refusal({ uncosted: ['p9'], below_zero: ['p1'], unreadable: ['p2'] })).code, 'STOCK_UNREADABLE');
    assert.strictEqual((await refusal({ uncosted: ['p9'], below_zero: ['p1'] })).code, 'STOCK_BELOW_ZERO');
  });
  await it('only the first 20 items are named', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => 'p' + i);
    assert.strictEqual((await refusal({ uncosted: ids })).items.length, 20);
  });
  console.log(pass + ' passed');
})();
