'use strict';
/** tests/rail-closed-for-107.test.cjs - ORD-107: the one rule "is this chit closed for me" (lib/rail-status closedAmong · judgedOnReceived). Pure, no database.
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

console.log('rail-closed-for-107: 6 checks ok');
