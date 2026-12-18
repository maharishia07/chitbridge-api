// @guard
'use strict';
/**
 * tests/error-defence-proofs-1218.test.cjs — THE CODES NO ROUTE CAN REACH ARE PROVEN HERE, BY DRIVING THE INNER CHECK THAT RAISES THEM (error capture, lane error-capture-1218b; ATHI-DECISIONS item 8).
 * Each of these sits behind an earlier fence (the route schema, the books gate, the key-scope gate), so a SIT run answers the earlier code. docs/error-code-marks.json marks them `defence` (or `field`) and
 * names THIS file; tools/error-codes.cjs --check fails when a marked test file does not exist, and the measure counts the mark as proven only then.
 *   BOOKS_GRANT_PRESET_INVALID (give) · BOOKS_GRANT_POSTING_INVALID (postingOf) · BOOKS_NOT_ON (requireRestampReady) · BOOKS_OFF (runBackfill, the ledger off)
 *   SIGN_IN_FOR_LEDGER (books gates.noKey: a device key) · KEY_CANNOT_DECIDE (the approve handler: a device key) · TOO_MANY_TO_SELECT (idsOf past ID_LIST_MAX, rows stubbed)
 *   MISSING_FIELD and WRONG_VALUE (field-level codes inside INVALID_INPUT's errors[])
 * It goes red when: an inner check stops refusing (or changes its code or status) · a field-level code is renamed.
 * CARD      28-platform-and-operations/api-standard
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
let n = 0;
const ok = (value, what) => { assert.ok(value, what); n++; };
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
/** a response double: what problem() writes */
const reply = () => ({ code: null, body: null, status(c) { this.code = c; return this; }, set() { return this; }, json(b) { this.body = b; return this; } });

(async () => {
  const grants = require('../lib/books-grant');
  await assert.rejects(() => grants.give('00000000-0000-4000-8000-000000000001', 'someone', { grantee: 'x', preset: 'zz' }), (e) => e.code === 'BOOKS_GRANT_PRESET_INVALID' && e.status === 422); n++;
  assert.throws(() => grants.postingOf({ posting: 'zz' }, true), (e) => e.code === 'BOOKS_GRANT_POSTING_INVALID' && e.status === 422); n++;

  const pin = require('../lib/books-pack-pin');
  await assert.rejects(() => pin.requireRestampReady(null), (e) => e.code === 'BOOKS_NOT_ON' && e.refused === true); n++;

  const hooks = require('../lib/books-hooks'), backfill = require('../lib/books-backfill'), was = hooks.isOn;
  hooks.isOn = async () => null;
  try { await assert.rejects(() => backfill.run('00000000-0000-4000-8000-000000000001', {}), (e) => e.code === 'BOOKS_OFF' && e.refused === true); n++; } finally { hooks.isOn = was; }

  const books = require('../routes/books');
  const res = reply(); let went = false;
  books.gates.noKey({ api_key: { jti: 'k' }, id: 'r1' }, res, () => { went = true; });
  eq([res.code, res.body && res.body.code, went], [403, 'SIGN_IN_FOR_LEDGER', false], 'a device key is told to sign in for the ledger');

  const integrations = require('../routes/integrations');
  const layer = integrations.stack.find((item) => item.route && item.route.path === '/:actor_id/approve' && item.route.methods.post);
  ok(layer, 'the approve route exists');
  const handler = layer.route.stack[layer.route.stack.length - 1].handle, said = reply();
  await handler({ api_key: { jti: 'k' }, id: 'r2', params: { actor_id: 'x' }, body: {} }, said);
  eq([said.code, said.body && said.body.code], [403, 'KEY_CANNOT_DECIDE'], 'a device key cannot decide an approval');

  const lists = require('../lib/list-controls');
  assert.throws(() => lists.idsOf('x', new Array(lists.ID_LIST_MAX + 1).fill({ id: 1 })), (e) => e.code === 'TOO_MANY_TO_SELECT' && e.status === 422); n++;
  eq(lists.idsOf('x', new Array(3).fill({ id: 1 })).total, 3, 'under the cap the ids come back');

  const validate = require('../middleware/validate');
  const check = validate.bodyEngine.compile({ type: 'object', required: ['a'], properties: { a: { type: 'string' } } });
  eq(validate.errorsOf(check, {}).map((item) => item.code), ['MISSING_FIELD'], 'a missing field is MISSING_FIELD');
  eq(validate.errorsOf(check, { a: 5 }).map((item) => item.code), ['WRONG_VALUE'], 'a wrong value is WRONG_VALUE');
  console.log(n + ' passed, 0 failed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
