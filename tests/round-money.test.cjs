// @type: unit
// @guard
'use strict';
/**
 * tests/round-money.test.cjs - lib/round-money.js, each rule on its own, with a stand-in engine and database (no server, no Postgres).
 * OWNER     cb-rail
 * OWNS      the cases: one rule, one calculation (the lines go to send-money and its block is carried) · a note keeps its invoice's basis and drops the date ·
 *           an engine that cannot answer is refused 503 and nothing is made up · a note with no basis on its invoice is refused · the writer keeps what a row does not carry
 */
const assert = require('assert');
const path = require('path');

const root = (file) => require.resolve(path.join(__dirname, '..', file));
const stand = (file, exports) => { require.cache[root(file)] = { exports }; };
const state = { asked: null, fail: null, basis: true, sql: [] };
stand('lib/logger', { info() {}, warn() {}, error() {} });
stand('lib/price-note', { priceBasisOf: () => state.basis });
stand('lib/send-money', { invoiceOfLines: async (question) => { state.asked = question; if (state.fail) throw state.fail; return { total: 101 }; } });
stand('lib/no-pack-words', { refusalOr: (error, other) => other() });
stand('routes/chits', { moneyOfInvoice: (invoice, currency) => ({ total: invoice.total, currency_code: currency }) });
const { priceMoney, writeAgreedMoney } = require('../lib/round-money');

let passed = 0, failed = 0;
async function check(name, run) {
  Object.assign(state, { asked: null, fail: null, basis: true, sql: [] });
  try {
    await run();
    passed += 1;
    console.log('   ok   ' + name);
  } catch (e) {
    failed += 1;
    console.log('   FAIL ' + name + '\n        ' + e.message);
  }
}
const ctx = () => ({ copy: { header: { business_json: { billed_at: '2026-12-01', invoice: {} } } }, group: { sellerId: 's', buyerId: 'b' } });
const db = { query: async (sql, params) => { state.sql.push({ sql: String(sql), params }); return { rows: [] }; } };
const refused503 = (e) => e.status === 503 && e.code === 'MONEY_NOT_COMPUTED';

(async () => {
  await check('the lines are priced by the send calculation and its block is carried', async () => {
    const lines = [{ quantity: 1, price: 101 }];
    const out = await priceMoney(ctx(), lines, 'AUD');
    assert.strictEqual(state.asked.lines, lines);
    assert.strictEqual(state.asked.business_json.billed_at, '2026-12-01');
    assert.deepStrictEqual(out, { invoice: { total: 101 }, block: { total: 101, currency_code: 'AUD' } });
  });
  await check('a note is dated today and keeps the basis its invoice was issued on', async () => {
    state.basis = false;
    await priceMoney(ctx(), [], 'AUD', true);
    assert.strictEqual(state.asked.purpose, 'credit_note');
    assert.strictEqual(state.asked.priceIncludesTax, false);
    assert.strictEqual(state.asked.business_json.billed_at, undefined);
  });
  await check('refusal: an engine that cannot answer is 503 and no money is returned', async () => {
    state.fail = new Error('no tax setup');
    await assert.rejects(priceMoney(ctx(), [], 'AUD'), refused503);
  });
  await check('fail closed: a note on an invoice that does not say its basis is refused, the engine is not asked', async () => {
    state.basis = null;
    await assert.rejects(priceMoney(ctx(), [], 'AUD', true), refused503);
    assert.strictEqual(state.asked, null);
  });
  await check('the writer sets the invoice, the money and the total of that one copy', async () => {
    await writeAgreedMoney(db, 'e', 'c', { invoice: { total: 101 }, summary: { money: { total: 101 }, total_value: 101 }, currency_code: 'AUD' });
    assert.strictEqual(state.sql.length, 2);
    assert.deepStrictEqual(state.sql[1].params, ['c', 'e', 101, 'AUD']);
  });
  await check('a row with no money writes no total and strips no invoice', async () => {
    await writeAgreedMoney(db, 'e', 'c', {});
    assert.strictEqual(state.sql.length, 1);
    assert.deepStrictEqual(state.sql[0].params, ['c', 'e', null, null]);
  });
  console.log('\nround-money: ' + passed + ' pass · ' + failed + ' fail');
  process.exitCode = failed ? 1 : 0;
})();
