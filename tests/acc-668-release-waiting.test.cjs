'use strict';
/**
 * tests/acc-668-release-waiting.test.cjs — ACC-668: a return that arrived before its sale is tried again when an original posts, not at the nightly sweep (fakes; the walk on SIT is the database proof).
 * Rules: only rows waiting 'original' are read · every answer is written on its row, posted or refused · a note or a retry releases nothing · the sweep releases at its end · a failure never reaches the sale.
 */
// @guard
const assert = require('./support/counted-assert.cjs');
const path = require('path');
const db = require(path.join(__dirname, '..', 'db'));
const books = require(path.join(__dirname, '..', 'lib', 'books'));
const store = require(path.join(__dirname, '..', 'lib', 'books-store'));
const hooks = require(path.join(__dirname, '..', 'lib', 'books-hooks'));
const waits = require(path.join(__dirname, '..', 'lib', 'books-waits'));

const row = (id, name) => ({ id, event: { job: 'event', event: { name } }, why: 'its sale is not posted' });
let reads = 0;
const written = [];
db.withEntity = async (entity, work) => work({});
store.waitingOriginal = async () => {
  reads += 1;
  return [row('return-1', 'posts'), row('return-2', 'locked')];
};
store.outboxDone = async (handle, entity, id, ok, reason) => written.push([id, ok, reason]);
books.postEntry = async (handle, entity, event) => (event.name === 'locked' ? { queued: true, why: 'September is locked', wait: null } : { ok: true });

const sale = { copy: { purpose: 'sale' }, verdict: { kind: 'post' } };

(async () => {
  const outcome = { ok: true, entry_no: 'SV-1' };
  assert.strictEqual(await waits.afterPost('shop', outcome, sale, {}), outcome, 'the sale answers as before');
  assert.strictEqual(reads, 1, 'one small read');
  assert.deepStrictEqual(
    written,
    [
      ['return-1', true, 'its sale is not posted'],
      ['return-2', false, 'September is locked']
    ],
    'the posted one is closed; the refused one now says why it waits'
  );

  reads = 0;
  await waits.afterPost('shop', { queued: true }, sale, {});
  await waits.afterPost('shop', { waiting: 'day close' }, sale, {});
  await waits.afterPost('shop', outcome, sale, { retry: true });
  await waits.afterPost('shop', outcome, { copy: { purpose: 'credit_note' }, verdict: { kind: 'post' } }, {});
  assert.strictEqual(reads, 0, 'not parked, not waiting for the day, not on a retry, not for a note');

  /* through the sweep itself: a note tried before its bill in one run is released at the end of that run */
  store.backfillTodo = async () => {};
  store.waiting = async () => [row('bill', 'posts')];
  written.length = 0;
  assert.deepStrictEqual(await hooks.retryOutbox('shop', 10), { tried: 1, posted: 1, still: 0 });
  assert.strictEqual(reads, 1, 'the sweep releases once, after its own rows');
  assert.deepStrictEqual(
    written.map((item) => item[0]),
    ['bill', 'return-1', 'return-2']
  );

  store.waitingOriginal = async () => {
    throw new Error('database away');
  };
  assert.strictEqual(await waits.afterPost('shop', outcome, sale, {}), outcome, 'a failure never fails the sale');
  console.log('acc-668-release-waiting: ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
