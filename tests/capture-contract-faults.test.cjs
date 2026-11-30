// @guard
'use strict';
/**
 * tests/capture-contract-faults.test.cjs — pins how lib/capture-contract.js words a capture route's refusal or fault (today's behaviour):
 *   · a NUL-byte error (22021, 22P05) is a 400 INVALID_INPUT that names nothing of the database
 *   · an error with no status is a 500 INTERNAL with the safe sentence, never its own text
 *   · relay 'any' passes a refusal's sentence at any status · 'below500' passes a 404 but hides a 502 · 'none' never passes it
 *   · a 502 keeps its status and gets AI_PROVIDER; the provider's text never rides it
 *   · storesFault gives a 503 without a code of its own STORES_NOT_MIGRATED · schemaOptions words a schema refusal 400 in the old body
 *   · every route has a summary and every code is a string
 */
const assert = require('assert');
const path = require('path');
const C = require(path.join(__dirname, '..', 'lib', 'capture-contract'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message)); } };
const req = { id: 'r1', path: '/api/capture/x' };
/** the fault path logs one line to stdout; keep the test output clean */
const quiet = (fn) => { const o = console.error; console.error = () => {}; try { return fn(); } finally { console.error = o; } };
const fault = (e, relay) => quiet(() => C.faultOf(e, req, 'Label', relay));

t('NUL byte (22021 and 22P05) is a 400 INVALID_INPUT that hides the database', () => {
  for (const code of ['22021', '22P05']) {
    const s = fault({ code, message: 'invalid byte sequence' }, 'any');
    assert.strictEqual(s.status, 400); assert.strictEqual(s.code, 'INVALID_INPUT');
    assert.ok(!/byte sequence/.test(JSON.stringify(s)));
  }
});
t('an error with no status is a 500 INTERNAL with the safe sentence', () => {
  const s = fault(new Error('secret db detail'), 'any');
  assert.strictEqual(s.status, 500); assert.strictEqual(s.code, 'INTERNAL');
  assert.ok(!/secret/.test(JSON.stringify(s)));
});
t("relay 'any' carries the thrown sentence, code by status", () => {
  const s = fault({ status: 404, message: 'No such message' }, 'any');
  assert.deepStrictEqual([s.status, s.code, s.detail], [404, 'NOT_FOUND', 'No such message']);
  assert.strictEqual(fault({ status: 418, message: 'x' }, 'any').code, 'CAPTURE_REFUSED');
});
t("relay 'below500' passes a 404 but hides a 502's text and keeps AI_PROVIDER", () => {
  assert.strictEqual(fault({ status: 404, message: 'gone' }, 'below500').detail, 'gone');
  const s = fault({ status: 502, message: 'provider text' }, 'below500');
  assert.strictEqual(s.status, 502); assert.strictEqual(s.code, 'AI_PROVIDER');
  assert.ok(!/provider text/.test(JSON.stringify(s)));
});
t("relay 'none' never passes the sentence, status kept, own code kept", () => {
  const s = fault({ status: 422, message: 'mine', code: 'CAPTURE_REFUSED' }, 'none');
  assert.strictEqual(s.status, 422); assert.strictEqual(s.code, 'CAPTURE_REFUSED'); assert.ok(!/mine/.test(JSON.stringify(s)));
});
t('storesFault: a 503 without its own code is STORES_NOT_MIGRATED; with one, its own', () => {
  assert.strictEqual(quiet(() => C.storesFault({ status: 503, message: 'm' }, req)).code, 'STORES_NOT_MIGRATED');
  assert.strictEqual(quiet(() => C.storesFault({ status: 503, message: 'm', code: 'CAPTURE_STORE_MISSING' }, req)).code, 'CAPTURE_STORE_MISSING');
});
t('schemaOptions: 400 INVALID_INPUT with the old { error, details } body', () => {
  assert.deepStrictEqual([C.schemaOptions.status, C.schemaOptions.code], [400, 'INVALID_INPUT']);
  assert.deepStrictEqual(C.schemaOptions.legacy([{ field: 'a', detail: 'bad' }]), { error: 'Validation failed', details: [{ field: 'a', message: 'bad' }] });
});
t('12 routes, each with a summary; the codes are all strings', () => {
  assert.strictEqual(Object.keys(C.ROUTES).length, 12);
  for (const [k, v] of Object.entries(C.ROUTES)) assert.ok(v.summary, k + ' has a summary');
  assert.ok(C.CODES.every((c) => typeof c === 'string') && C.CODES.includes('STORES_NOT_MIGRATED'));
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
