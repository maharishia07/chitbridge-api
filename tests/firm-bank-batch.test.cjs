'use strict';
/**
 * tests/firm-bank-batch.test.cjs — FIN-206: what an adviser firm may send as a BATCH of bank lines, asked of the access check itself (middleware/books-grant bankWriteBody).
 * The decoy (a good bank line's fields at the TOP of the body, a journal inside `events`) passes a single-body test; the route posts what is inside. Red before the batch had its own body test.
 */
// @guard
const test = require('node:test');
const assert = require('node:assert');
const { bankWriteBody, proposeBodyOk, listedFor } = require('../middleware/books-grant');

const req = (body) => ({ method: 'POST', baseUrl: '/api/books', path: '/events/batch', originalUrl: '/api/books/events/batch', query: {}, headers: {}, body });
const line = (n, extra) => Object.assign({ kind: 'expense', class: 'rent', amount_minor: 100, client_ref: 'bank:' + 'a'.repeat(24) + '-' + n }, extra);
const journal = { kind: 'journal', client_ref: 'bank:' + 'a'.repeat(24) + '-9', lines: [] };

test('the decoy is refused: good fields on top, a journal inside events', () => {
  assert.strictEqual(bankWriteBody(req(Object.assign(line(1), { events: [journal] }))), false);
});
test('99 bank lines and one journal are refused, 101 lines are refused, none are refused', () => {
  const many = Array.from({ length: 99 }, (_, i) => line(i + 1));
  assert.strictEqual(bankWriteBody(req({ events: many.concat(journal) })), false);
  assert.strictEqual(bankWriteBody(req({ events: many.concat(line(100), line(101)) })), false);
  assert.strictEqual(bankWriteBody(req({ events: [] })), false);
  assert.strictEqual(bankWriteBody(req({ events: null })), false);
  assert.strictEqual(bankWriteBody(req({ events: [line(1), 'word'] })), false);
});
test('a list of bank lines is what a firm may write, the same test as a proposal', () => {
  const good = req({ events: [line(1), line(2)] });
  assert.strictEqual(bankWriteBody(good), true);
  assert.strictEqual(proposeBodyOk(good), true);
  assert.ok(listedFor('adviser', good));
});
test('a server run asks the same verdict with no request: a journal in the list or a seat that cannot write never reaches the books', async () => {
  const { firmBatchOutcome } = require('../lib/books-grant-batch');
  const person = { identity: { identity_id: 'p', identity_type: 'entity', parent_entity_id: null }, owner: true };
  assert.strictEqual(await firmBatchOutcome(null, null, person, [line(1), journal]), 'not_listed');
  assert.strictEqual(await firmBatchOutcome(null, null, { identity: { identity_id: 'q', identity_type: 'actor', parent_entity_id: 'p', access_level: 'commenter' } }, [line(1)]), 'read_only');
});
test('a reference that only looks like a bank line in another case is not one (the one-line-one-entry rule reads bank:)', () => {
  assert.strictEqual(bankWriteBody(req({ events: [line(1, { client_ref: 'Bank:' + 'a'.repeat(24) + '-1' })] })), false);
});
test('the auditor has no batch door', () => {
  assert.ok(!listedFor('auditor', req({ events: [line(1)] })));
});
