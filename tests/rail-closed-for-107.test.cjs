// @type: unit
// @guard
'use strict';
/** tests/rail-closed-for-107.test.cjs - ORD-107: the one rule "is this chit closed for me" (lib/rail-status closedAmong · judgedOnReceived) and what a list does with it (lib/order-left). Fake reads, no database.
 *  CARD 01-rail-core-the-chit/status-the-one-status-writer */
const assert = require('assert');
const { closedAmong, judgedOnReceived } = require('../lib/rail-status');

const me = 'seller', them = 'buyer';
const row = (entity_id, current_status) => ({ entity_id, current_status, display_name: entity_id });
const by = (rows, sender, opts) => {
  const found = closedAmong(rows, sender, me, opts);
  return found ? found.by : null;
};

assert.strictEqual(by([row(them, 'pending'), row(me, 'accepted')], them), null, 'an open order');
assert.strictEqual(by([row(them, 'cancelled'), row(me, 'accepted')], them), 'sender', 'the buyer cancelled, the seller has not confirmed');
assert.strictEqual(by([row(them, 'pending'), row(me, 'rejected')], them), 'own', 'I turned it down');
assert.strictEqual(by([row(them, 'rejected'), row(me, 'pending')], me), null, 'after their rejection a new round goes on');
assert.strictEqual(by([row(them, 'rejected'), row(me, 'pending')], me, { deliveries: true }), 'others', 'no delivery to a party that is out');

/* a self-chit, reopened: the sent copy still says cancelled, the received one is open again */
const self = judgedOnReceived([row(me, 'cancelled'), row(me, 'pending')], me, 'pending');
assert.strictEqual(by(self, me), null, 'the received copy is judged when I hold both');

/* lib/order-left: the lists. Hand figures: 8 kg ordered at 100.00, 4 delivered, so a closed order has 4 left to bill, and 0 once a bill of 4 is there */
const orderLeft = require('../lib/order-left');
const party = (chit_id, entity_id, current_status) => ({ chit_id, sender_entity_id: them, entity_id, current_status, display_name: entity_id, my_received: 'accepted' });
const ids = (found) => [...found.keys()];
assert.deepStrictEqual(ids(orderLeft.closedFrom([party('A', them, 'cancelled'), party('A', me, 'accepted'), party('B', them, 'pending'), party('B', me, 'accepted')], me)), ['A']);
assert.deepStrictEqual(ids(orderLeft.closedFrom([], me)), [], 'no party read, nothing closed');

require('../lib/deliverline').progressMany = async () => new Map([['A', new Map([['L1', { delivered: 4, ordered: 8 }]])]]);
const held = (bills) => ({
  query: async (sql) => ({ rows: /AS till_id, d\.line_items/.test(sql) ? bills : /credit_note|pg_advisory/.test(sql) ? [] : [{ chit_id: 'A', line_items: [{ line_id: 'L1', item_id: 'rice', quantity: 8, unit: 'kg', price: 100 }] }] })
});
const rest = async (bills) => ((await orderLeft.closedLeft(held(bills), me, new Set(['A']))).get('A') || []).map((line) => [line.ordered, line.remaining]);

(async () => {
  assert.deepStrictEqual(await rest([]), [[4, 4]], 'delivered and not billed stays');
  assert.deepStrictEqual(await rest([{ chit_id: 'C1', order_id: 'A', no: 'B-1', till_id: 'T1', line_items: [{ item_id: 'rice', quantity: 4, unit: 'kg', price: 100 }] }]), [], 'billed in full: nothing left');
  /* 50 cancelled orders, 1 with a delivery: as many reads as for that one alone, and nothing read at all for the 49 when none has one */
  const reads = async (closed) => {
    let count = 0;
    const db = { query: async (sql, params) => ((count += 1), held([]).query(sql, params)) };
    const left = await orderLeft.closedLeft(db, me, new Set(closed));
    return [count, left.size];
  };
  const many = ['A', ...Array.from({ length: 49 }, (_, i) => 'Z' + i)];
  assert.deepStrictEqual(await reads(many), await reads(['A']));
  assert.deepStrictEqual(await reads(many.slice(1)), [0, 0]);
  /* a row whose parties were not read closes nothing; one carrying them is judged */
  assert.deepStrictEqual(ids(orderLeft.closedOf([{ parties: null }, {}], me, 'despatch')), []);
  assert.deepStrictEqual(ids(orderLeft.closedOf([{ parties: [party('A', them, 'cancelled'), party('A', me, 'accepted')] }], me, 'despatch')), ['A']);
  console.log('rail-closed-for-107: 14 checks ok');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
