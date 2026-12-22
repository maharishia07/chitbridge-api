// @guard
/**
 * tests/doc-direction-reports-1222.test.cjs — REPORTS-DOC-DIRECTION-1 (Fable FW3-04): Finance › Reports counts documents ISSUED as Sent and documents ACCEPTED as Received.
 *
 * OWNS      the proof that GET /api/folders/mis splits by whose document it is (lib/doc-side sideOfDoc / partitionBySide over doc_kind), not by the copy's direction:
 *           issued only · accepted only · mixed (3 issued + 2 accepted = Sent 3 · Received 2) · a rail order sent stays sent · fail-closed rows · and that the route reads the one helper.
 * CALLED BY CI (tests/*.test.cjs)
 * FLOW      a made-up AU shop's copies → docOf (the same table docSql compiles) → doc_kind → partitionBySide → the received / sent lists the route measures
 */
'use strict';
const realAssert = require('assert');
let pass = 0;
/** assert that counts each check it passes (a failed one throws and ends the run red) */
const assert = new Proxy(realAssert, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { target[key](...args); pass++; } : target[key]) });
const fs = require('fs');
const path = require('path');
const inv = require('../lib/folder-inventory');
const docSide = require('../lib/doc-side');

const SHOP = 'au-shop-0001';
const OTHER = 'au-supplier-0002';
const till = { id: 'till-1' };
/** a copy as lib/select returns it: doc_kind comes from docOf over the same row, so the test goes through the real classification */
function copy(id, o) {
  const row = { chit_id: id, purpose: o.purpose, sender_entity_id: o.sender, business_json: o.bj || {}, direction: o.direction };
  row.doc_kind = inv.docOf(row, SHOP);
  return row;
}
/** a counter invoice the shop issued: held as a copy sent to its own shop, so direction says 'received' */
const issued = (id) => copy(id, { purpose: 'order', sender: SHOP, direction: 'received', bj: { bill_no: 'INV-' + id, till } });
/** a supplier bill the shop accepted: a rail invoice another business sent */
const accepted = (id) => copy(id, { purpose: 'invoice', sender: OTHER, direction: 'received' });
const ids = (list) => list.map((x) => x.chit_id).sort();

assert.strictEqual(issued('i1').doc_kind, 'bill_issued', 'the fixture is an issued invoice');
assert.strictEqual(accepted('a1').doc_kind, 'bill_received', 'the fixture is an accepted bill');

/* issued only: all Sent, none Received (before the fix: Received 3 · Sent 0) */
let split = docSide.partitionBySide([issued('i1'), issued('i2'), issued('i3')]);
assert.deepStrictEqual([split.sent.length, split.received.length], [3, 0], 'issued only');

/* accepted only: all Received */
split = docSide.partitionBySide([accepted('a1'), accepted('a2')]);
assert.deepStrictEqual([split.sent.length, split.received.length], [0, 2], 'accepted only');

/* mixed: the Fable shop, 3 issued + 2 accepted */
const mixed = [issued('i1'), accepted('a1'), issued('i2'), accepted('a2'), issued('i3')];
split = docSide.partitionBySide(mixed);
assert.deepStrictEqual([split.sent.length, split.received.length], [3, 2], 'mixed: Sent 3 · Received 2');
assert.deepStrictEqual(ids(split.sent), ['i1', 'i2', 'i3']);
assert.deepStrictEqual(ids(split.received), ['a1', 'a2']);
assert.strictEqual(split.sent.length + split.received.length, mixed.length, 'every copy in exactly one list');

/* other copies keep their direction: an order the shop sent a supplier is Sent, one it received is Received */
assert.strictEqual(docSide.sideOfDoc(copy('o1', { purpose: 'order', sender: SHOP, direction: 'sent' })), 'sent');
assert.strictEqual(docSide.sideOfDoc(copy('o2', { purpose: 'order', sender: OTHER, direction: 'received' })), 'received');

/* fail-closed and refusal paths: no doc_kind or an unknown one falls back to the copy's direction; no row or an unknown direction has no side, never a throw, never in both lists */
assert.strictEqual(docSide.sideOfDoc({ direction: 'sent' }), 'sent', 'no doc_kind: its direction');
assert.strictEqual(docSide.sideOfDoc({ doc_kind: 'unheard-of', direction: 'sent' }), 'sent', 'unknown doc_kind: its direction');
assert.strictEqual(docSide.sideOfDoc({ doc_kind: 'receipt', direction: 'received' }), 'received', 'a receipt keeps its direction');
assert.strictEqual(docSide.sideOfDoc(null), null, 'no row: no side');
assert.strictEqual(docSide.sideOfDoc({}), null, 'an empty row: no side, not guessed');
assert.strictEqual(docSide.sideOfDoc({ direction: 'sideways' }), null, 'an unknown direction: no side');
const odd = docSide.partitionBySide([{ chit_id: 'x1', direction: 'sideways' }, { chit_id: 'x2' }, issued('i1')]);
assert.deepStrictEqual([odd.sent.length, odd.received.length], [1, 0], 'an unknown direction is in neither column (All still counts it)');
assert.deepStrictEqual(docSide.partitionBySide(undefined), { received: [], sent: [] }, 'no list');
assert.deepStrictEqual(docSide.partitionBySide(null), { received: [], sent: [] }, 'null list');

/* the route reads the one helper and no longer splits on the copy direction itself */
const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'folders-totals.js'), 'utf8');
assert.ok(/docSide\.partitionBySide\(rows\)/.test(route), 'GET /mis partitions through lib/doc-side partitionBySide');
const misBody = route.split("router.get('/mis'")[1] || '';
assert.ok(!/item\.direction === '(received|sent)'/.test(misBody), 'GET /mis no longer filters on the copy direction');

console.log('\n' + pass + ' passed, 0 failed');
process.exitCode = 0;
