// @guard
'use strict';
/**
 * tests/problem.test.cjs — lib/problem.js internalSpec(req, err, legacy?, code?): the spec of a 5xx that says nothing of its cause (S8).
 *
 * OWNS      hand-counted cases for internalSpec, from its own what-line: "the real error is logged with the request id (safeErr), the caller gets the generic sentence;
 *           `legacy` is the route's frozen 5xx body; `code` keeps a route's own fault code (default INTERNAL)". Two named answers come before the 500: an id that is no uuid
 *           (404 NOT_FOUND) and a validation refusal thrown on purpose (400 INVALID_INPUT, err.refused) are the caller's value, never our fault, so they are answered as such and
 *           NOT logged as a fault. The rest of lib/problem.js (problem, fromError, faultSpec) is covered by the area tests tests/api-problem*.test.cjs.
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a stand-in request + an error ──▶ internalSpec (the log is captured, never printed) ──▶ compared with the spec and the log lines worked by hand HERE. No database, no network.
 * CARD      28-platform-and-operations/api-standard
 *
 * THE HAND COUNT (one call each, the log captured):
 *   Error('SELECT secret FROM vault'), legacy { error: 'x' }   -> status 500, code INTERNAL, detail 'Something went wrong on our side.', legacy { error: 'x' }; ONE log line: the real
 *                                                                message and request id 'req-77'; the spec text holds no 'SELECT' and no stack
 *   same error, code 'OWN'                                     -> status 500, code OWN (and a refusal-shaped error is NOT widened when a code is given)
 *   refused 400 INVALID_INPUT, field 'name'                    -> status 400, code INVALID_INPUT, its words, field 'name'; NO log line
 *   error code 22P02 "invalid input syntax for type uuid"      -> status 404, code NOT_FOUND, 'Nothing here has that id.'; NO log line
 *   refused 422 'MONEY_X'                                      -> NOT named: status 500 INTERNAL (only the validation refusal is the caller's value here)
 *   err.status 503 on a plain error                            -> still 500: a 5xx never relays the cause's own status
 *   null / undefined err, null req                             -> status 500 INTERNAL, no throw, no log line
 * Each case below names the one-line change to lib/problem.js that turns it red.
 */
const assert = require('assert');
const { internalSpec } = require('../lib/problem');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };

/** run `fn` with console output captured; returns { value, lines } (the logger writes one JSON line per event) */
const captured = (fn) => {
  const lines = [], keepError = console.error, keepLog = console.log;
  console.error = (...parts) => lines.push(parts.join(' '));
  console.log = (...parts) => lines.push(parts.join(' '));
  try { return { value: fn(), lines }; } finally { console.error = keepError; console.log = keepLog; }
};
const GENERIC = 'Something went wrong on our side.';

ok('a plain fault is 500 INTERNAL with the generic sentence and the route\'s frozen legacy body, and the spec says nothing of the cause (RED if: detail becomes err.message, or legacy is dropped)', () => {
  const legacy = { error: 'x' };
  const { value } = captured(() => internalSpec({ id: 'req-77', path: '/p' }, new Error('SELECT secret FROM vault'), legacy));
  assert.deepStrictEqual([value.status, value.code, value.detail], [500, 'INTERNAL', GENERIC]);
  assert.strictEqual(value.legacy, legacy);
  assert.ok(!/SELECT|secret|vault|stack|at Object/.test(JSON.stringify(value)), JSON.stringify(value));
});
ok('the real error is logged ONCE with the request id, so the answer the caller saw can be joined to it (RED if: the safeErr call is removed, or the id is left out of the context)', () => {
  const { lines } = captured(() => internalSpec({ id: 'req-77', path: '/p' }, new Error('SELECT secret FROM vault')));
  assert.strictEqual(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.deepStrictEqual([line.level, line.id, line.path, line.err], ['error', 'req-77', '/p', 'SELECT secret FROM vault']);
});
ok('`code` keeps the route\'s own fault code (OWN), and a refusal-shaped error is NOT widened into a named answer when a code is given (RED if: `code ? null :` is removed)', () => {
  const { value } = captured(() => internalSpec({ id: 'req-1' }, new Error('boom'), undefined, 'OWN'));
  assert.deepStrictEqual([value.status, value.code, value.detail], [500, 'OWN', GENERIC]);
  const refused = Object.assign(new Error('bad'), { refused: true, status: 400, code: 'INVALID_INPUT' });
  const kept = captured(() => internalSpec({ id: 'req-2' }, refused, null, 'KEEP')).value;
  assert.deepStrictEqual([kept.status, kept.code], [500, 'KEEP']);
});
ok('a validation refusal thrown on purpose (refused, 400, INVALID_INPUT) is the caller\'s value: 400 with its words and field, and NOT logged as a fault (RED if: notOurFault is not asked first)', () => {
  const thrown = Object.assign(new Error('Send the name as text.'), { refused: true, status: 400, code: 'INVALID_INPUT', field: 'name' });
  const { value, lines } = captured(() => internalSpec({ id: 'req-3' }, thrown));
  assert.deepStrictEqual([value.status, value.code, value.detail, value.field], [400, 'INVALID_INPUT', 'Send the name as text.', 'name']);
  assert.strictEqual(lines.length, 0);
});
ok('an id that is no uuid (Postgres 22P02 "type uuid") names no row: 404 NOT_FOUND, "Nothing here has that id.", not logged (RED if: isNotAUuid is dropped from notOurFault)', () => {
  const noUuid = Object.assign(new Error('invalid input syntax for type uuid: "zz"'), { code: '22P02' });
  const { value, lines } = captured(() => internalSpec({ id: 'req-4' }, noUuid));
  assert.deepStrictEqual([value.status, value.code, value.detail], [404, 'NOT_FOUND', 'Nothing here has that id.']);
  assert.strictEqual(lines.length, 0);
});
ok('only the validation refusal is named: another thrown refusal (422 MONEY_X) and a 22P02 about another type are 500 INTERNAL and ARE logged (RED if: the INVALID_INPUT test becomes `err.refused === true`)', () => {
  const money = Object.assign(new Error('money'), { refused: true, status: 422, code: 'MONEY_X' });
  const other = Object.assign(new Error('invalid input syntax for type integer: "x"'), { code: '22P02' });
  [money, other].forEach((error) => {
    const { value, lines } = captured(() => internalSpec({ id: 'req-5' }, error));
    assert.deepStrictEqual([value.status, value.code], [500, 'INTERNAL']);
    assert.strictEqual(lines.length, 1);
  });
});
ok('a 5xx never relays the cause\'s own status: an error carrying 503 or 502 is answered 500 (RED if: status is taken from err.status)', () => {
  [503, 502].forEach((status) => {
    const { value } = captured(() => internalSpec({ id: 'req-6' }, Object.assign(new Error('down'), { status })));
    assert.strictEqual(value.status, 500);
  });
});
ok('no error, no request, no legacy: 500 INTERNAL, never a throw, and nothing logged for a missing error (RED if: `req && req.id` becomes `req.id`, or safeErr is called without an error)', () => {
  const noError = captured(() => internalSpec({ id: 'req-7' }, null));
  assert.deepStrictEqual([noError.value.status, noError.value.code, noError.lines.length], [500, 'INTERNAL', 0]);
  const noRequest = captured(() => internalSpec(null, new Error('noreq')));
  assert.deepStrictEqual([noRequest.value.status, noRequest.value.code, noRequest.value.legacy], [500, 'INTERNAL', undefined]);
  assert.strictEqual(noRequest.lines.length, 1);
  assert.strictEqual(JSON.parse(noRequest.lines[0]).id, null);
});

console.log(n + ' checks');
