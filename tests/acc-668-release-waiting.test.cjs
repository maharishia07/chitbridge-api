'use strict';
/**
 * tests/acc-668-release-waiting.test.cjs — ACC-668: a return that arrived before its sale is tried again when an original posts, not at the nightly sweep (fakes; the walk on SIT is the database proof).
 * Rules: only rows waiting 'original' are read · only a row that posts is closed · each posted once · a note or a retry releases nothing · a failure never reaches the sale.
 */
// @guard
const assert = require('assert');
const path = require('path');
const db = require(path.join(__dirname, '..', 'db'));
const store = require(path.join(__dirname, '..', 'lib', 'books-store'));
const hooks = require(path.join(__dirname, '..', 'lib', 'books-hooks'));
const waits = require(path.join(__dirname, '..', 'lib', 'books-waits'));

const rows = [{ id: 'return-1', event: { waiting: 'original' }, why: 'its sale is not posted' }, { id: 'return-2', event: { waiting: 'original' }, why: 'its sale is not posted' }];
let reads = 0;
const closed = [];
db.withEntity = async (entity, work) => work({});
store.waitingOriginal = async () => {
  reads += 1;
  return rows;
};
store.outboxDone = async (handle, entity, id, ok) => closed.push([id, ok]);
hooks.retryOneRow = async (entity, event) => (event === rows[0].event ? { ok: true, rowEvent: null } : { ok: false, rowEvent: {} });

const sale = { copy: { purpose: 'sale' }, verdict: { kind: 'post' } };

(async () => {
  const outcome = { ok: true, entry_no: 'SV-1' };
  assert.strictEqual(await waits.afterPost('shop', outcome, sale, {}), outcome, 'the sale answers as before');
  assert.strictEqual(reads, 1, 'one small read');
  assert.deepStrictEqual(closed, [['return-1', true]], 'the one that posted is closed; the one still waiting is left as it is');

  reads = 0;
  await waits.afterPost('shop', { queued: true }, sale, {});
  await waits.afterPost('shop', { waiting: 'day close' }, sale, {});
  await waits.afterPost('shop', outcome, sale, { retry: true });
  await waits.afterPost('shop', outcome, { copy: { purpose: 'credit_note' }, verdict: { kind: 'post' } }, {});
  assert.strictEqual(reads, 0, 'not parked, not waiting for the day, not on a retry, not for a note');

  store.waitingOriginal = async () => {
    throw new Error('database away');
  };
  assert.strictEqual(await waits.afterPost('shop', outcome, sale, {}), outcome, 'a failure never fails the sale');
  console.log('acc-668-release-waiting: ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
