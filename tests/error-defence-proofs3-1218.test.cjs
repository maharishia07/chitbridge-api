// @guard
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
/**
 * tests/error-defence-proofs3-1218.test.cjs — MORE CODES NO ROUTE REACHES, EACH RAISED BY ITS OWN FUNCTION (error capture, lane error-capture-1218b; ATHI-DECISIONS item 8). Third file of the set.
 * The database is a stub that answers what the inner check needs; nothing is read or written. Each case restores what it patched.
 *   ACTION_NOT_ALLOWED (books-action addStep: a 42501 from the approval list → 403) · ALREADY_RECORDED (books-contract refusalOf: a 23505 → 409)
 *   CLAIM_RECORDED (reward-store writeOn, strict: a claim whose ref already landed → 409) · IDEMPOTENCY_KEY_REQUIRED (the money-door gate with no key → 422)
 *   UNDO_APPROVAL_HELD (preflight) · UNDO_ENTRY_FROM_CHIT (mustBeReversible) · UNDO_REVERSAL_FAILED (reverseAll)
 * It goes red when: an inner check stops refusing, or its code or status changes.
 * CARD      28-platform-and-operations/api-standard
 */
const assert = require('assert');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const reply = () => ({ code: null, body: null, locals: {}, status(c) { this.code = c; return this; }, set() { return this; }, json(b) { this.body = b; return this; } });
/** patch obj[key] for the length of fn, then put it back */
async function patched(list, fn) {
  const was = list.map(([obj, key]) => obj[key]);
  list.forEach(([obj, key, value]) => { obj[key] = value; });
  try { return await fn(); } finally { list.forEach(([obj, key], at) => { obj[key] = was[at]; }); }
}

(async () => {
  const action = require('../lib/books-action');
  await assert.rejects(() => action.addStep({ query: async () => { throw Object.assign(new Error('permission denied'), { code: '42501' }); } }, { action_id: 'a', store: 's', step: 'reviewed', role: 'adviser' }), (e) => e.code === 'ACTION_NOT_ALLOWED' && e.status === 403); n++;

  const contract = require('../lib/books-contract');
  const dup = contract.refusalOf(Object.assign(new Error('duplicate key'), { code: '23505' }), { id: 'r' });
  eq([dup.status, dup.code], [409, 'ALREADY_RECORDED'], 'a unique-key race is ALREADY_RECORDED');

  const rewards = require('../lib/reward-store');
  await assert.rejects(() => rewards.writeOn({ query: async () => ({ rows: [] }) }, 'e', { scheme: 'phone', value: '1' }, [{ points: 1, why: 'claim', ref: 'r1' }], null, true), (e) => e.code === 'CLAIM_RECORDED' && e.status === 409); n++;

  const gate = require('../middleware/idempotency').requireKey();
  const said = reply(); let went = false;
  await gate({ headers: {}, id: 'r3' }, said, () => { went = true; });
  eq([said.code, said.body && said.body.code, went], [422, 'IDEMPOTENCY_KEY_REQUIRED', false], 'a money door with no Idempotency-Key');

  const undo = require('../lib/bank-statement-undo'), Log = require('../lib/bank-rec-log'), signoff = require('../lib/bank-rec-signoff'), schema = require('../lib/schema');
  const live = [{ entry_id: '00000000-0000-4000-8000-000000000011', entry_no: 'JE-1', posting_date: '2026-01-05', source_chit_id: null, source_ref: null }];
  const file = { id: 'f1', name: 'jan.csv', account_id: 'a1', period_from: '2026-01-01', period_to: '2026-01-31' };
  await patched([[Log, 'signedAcross', async () => null], [Log, 'firstSignedDay', async () => null], [signoff, 'mustBeOpen', async () => {}], [schema, 'hasTable', async () => true]], () =>
    assert.rejects(() => undo.preflight({ query: async () => ({ rows: [{ one: 1 }] }) }, 'e', file, live), (e) => e.code === 'UNDO_APPROVAL_HELD' && e.status === 409)); n++;
  await patched([[require('../lib/books-live-bill'), 'reverseRefusals', async () => new Map()]], () =>
    assert.rejects(() => undo.mustBeReversible({ query: async () => ({ rows: [] }) }, 'e', [Object.assign({}, live[0], { source_chit_id: 'c1' })]), (e) => e.code === 'UNDO_ENTRY_FROM_CHIT' && e.status === 409)); n++;
  await patched([[require('../lib/books'), 'reverseEntry', async () => ({ ok: false })]], () =>
    assert.rejects(() => undo.reverseAll({ query: async () => ({ rows: [] }) }, 'e', live, file, 'why', 'by'), (e) => e.code === 'UNDO_REVERSAL_FAILED' && e.status === 409)); n++;
  console.log(n + ' passed, 0 failed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
