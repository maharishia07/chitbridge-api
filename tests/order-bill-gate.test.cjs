// @type: unit
// @guard
'use strict';
/**
 * tests/order-bill-gate.test.cjs - lib/order-bill-gate.js, each rule on its own, with stand-ins for the rail status, the lock and the database (no server, no Postgres).
 * OWNER     cb-rail
 * OWNS      the cases: what counts as a bill of an order · the time first (the counter's clock moved to the server's) · a bill above what was delivered is refused (app) or
 *           marked (counter) · a note's rows go by MY note · a read that fails stops an app bill and lets a counter's go on
 */
const assert = require('assert');
const path = require('path');

const root = (file) => require.resolve(path.join(__dirname, '..', file));
const stand = (file, exports) => { require.cache[root(file)] = { exports }; };
const ORDER = '11111111-1111-4111-8111-111111111111';
const state = { closed: null, lines: null, note: [], sql: [], fail: false };
const db = { query: async (sql, params) => { state.sql.push({ sql: String(sql), params }); return { rows: state.note }; } };
stand('db', { withEntity: async (_id, run) => { if (state.fail) throw new Error('read failed'); return run(db); } });
stand('lib/logger', { info() {}, warn() {}, error() {} });
stand('lib/xact-lock', { lockKeys: async () => {} });
stand('lib/rail-status', { closedFor: async () => state.closed });
stand('lib/order-left', { linesLeftMany: async () => new Map([[ORDER, state.lines]]), leftOf: (order, bills) => order.map((line) => ({ moved: line.moved, billed: bills.reduce((sum, bill) => sum + bill.lines.reduce((s, l) => s + l.quantity, 0), 0) })) });
const gate = require('../lib/order-bill-gate');

let passed = 0, failed = 0;
async function check(name, run) {
  Object.assign(state, { closed: null, lines: { orderLines: [{ moved: 4 }], bills: [], lines: [{ name: 'Rice', ordered: 8, moved: 4, left: 4 }] }, note: [], sql: [], fail: false });
  try {
    await run();
    passed += 1;
    console.log('   ok   ' + name);
  } catch (e) {
    failed += 1;
    console.log('   FAIL ' + name + '\n        ' + e.message);
  }
}
const CLOSED = { status: 'cancelled', by: 'other', at: '2026-12-01T10:00:00Z' };
const bill = (more) => Object.assign({ purpose: 'invoice', sender_id: 'me', business_json: { order: { from: ORDER }, bill_no: 'C1/1' }, line_items: [{ quantity: 9 }] }, more);
const counterBill = (billedAt) => bill({ fromCounter: true, business_json: { order: { from: ORDER }, bill_no: 'C1/1', till: { id: 'C1' }, billed_at: billedAt } });
const options = { counterNow: '2026-12-02T00:00:00Z', arrival: Date.parse('2026-12-02T00:00:00Z') };
const refused409 = (e) => e.status === 409 && e.code === gate.CODE;

(async () => {
  await check('a draft, a note, a despatch and a chit naming no order are no bill of an order', () => {
    assert.strictEqual(gate.orderBilledBy(bill()), ORDER);
    for (const other of [bill({ is_draft: true }), bill({ purpose: 'credit_note' }), bill({ business_json: { doc: 'despatch', order: { from: ORDER } } }), bill({ purpose: 'order', business_json: { order: { from: ORDER } } }), bill({ business_json: { bill_no: '1' } }), null]) {
      assert.strictEqual(gate.orderBilledBy(other), null);
    }
  });
  await check('the counter time is moved to the server clock; a time that cannot be said is not "after"', () => {
    assert.strictEqual(gate.madeAt('2026-12-01T00:00:00Z', options.counterNow, options.arrival), Date.parse('2026-12-01T00:00:00Z'));
    assert.strictEqual(gate.madeAt('2026-12-01T00:00:00Z', null, options.arrival), null);
    assert.strictEqual(gate.madeAfter(CLOSED.at, null), false);
    assert.strictEqual(gate.madeAfter(CLOSED.at, Date.parse('2026-12-01T11:00:00Z')), true);
  });
  await check('refusal: an app bill above what was delivered on a closed order is 409 with the figures', async () => {
    state.closed = CLOSED;
    await assert.rejects(gate.judge(db, bill()), (e) => refused409(e) && /4 of 8/.test(e.message));
  });
  await check('a counter bill made after the cancel, above what was delivered, is marked and not refused; made before, it goes on', async () => {
    state.closed = CLOSED;
    const mark = await gate.judge(db, counterBill('2026-12-01T12:00:00Z'), options);
    assert.strictEqual(mark.code, gate.CODE);
    assert.strictEqual(await gate.judge(db, counterBill('2026-12-01T08:00:00Z'), options), null);
  });
  await check('an open order is not judged', async () => {
    assert.strictEqual(await gate.judge(db, bill()), null);
  });
  await check('a note rows go by MY note: not there waits, marked moves nothing, other lists pass', async () => {
    const rows = [{ client_ref: 'DN-1/moved:0' }];
    assert.strictEqual(await gate.noteRows(db, 'me', ORDER, rows), rows);
    state.closed = CLOSED;
    await assert.rejects(gate.noteRows(db, 'me', ORDER, rows), (e) => e.status === 409 && e.body.code === 'BILL_NOT_RECORDED');
    assert.ok(/sender_entity_id = \$1/.test(state.sql[0].sql), 'a supplier note with the same number must not answer');
    state.note = [{ mark: { code: gate.CODE } }];
    const none = await gate.noteRows(db, 'me', ORDER, rows);
    assert.deepStrictEqual([none.length, none.warnings[0].code], [0, 'DELIVERY_ORDER_CANCELLED']);
  });
  await check('fail closed: a read that fails stops an app bill; a counter bill goes on as before', async () => {
    state.fail = true;
    const send = (chit, till) => gate.sendStep(chit, { get: () => options.counterNow, till });
    await assert.rejects(send(bill()), /read failed/);
    await assert.rejects(send(counterBill('2026-12-01T12:00:00Z'), { kind: 'person', counter: null, key: null }), /read failed/); /* a till written in the body is no counter */
    await send(counterBill('2026-12-01T12:00:00Z'), { counter: 'C1' });
    await send(counterBill('2026-12-01T12:00:00Z'), { key: { scopes: ['till'] } });
    await assert.rejects(send(counterBill('2026-12-01T12:00:00Z'), { key: { scopes: ['till', 'connector'] } }), /read failed/);
  });
  console.log('\norder-bill-gate: ' + passed + ' pass · ' + failed + ' fail');
  process.exitCode = failed ? 1 : 0;
})();
