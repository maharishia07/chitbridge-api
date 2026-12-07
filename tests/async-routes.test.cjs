#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/async-routes.test.cjs — the wrapper that makes a rejected async handler reach the final error handler (lib/async-routes.js).
 *
 * OWNS      the four rules of the wrapper: a rejected promise calls next(err) · a sync throw calls next(err) · an answer already sent is only logged, next is not called ·
 *           a four-argument (error) handler is passed over untouched · and install() is idempotent. Fail-closed: a handler that never answers is the caller's next, never a silent end.
 * CALLED BY scripts/guards.cjs · CI. No database, no network, no express app.
 * FLOW      handleRequest.call({ handle }, req, res, next) ──▶ the calls next receives
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const path = require('path');

const API = path.join(__dirname, '..');
const log = require(path.join(API, 'lib', 'logger.js'));
const { install, handleRequest } = require(path.join(API, 'lib', 'async-routes.js'));

const warnings = [];
log.warn = (what, fields) => warnings.push({ what, fields });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const req = { id: 'req-async-unit', path: '/x' };

(async () => {
  const seen = [];
  const next = (failure) => seen.push(failure);

  const rejected = new Error('later');
  handleRequest.call({ handle: async () => { throw rejected; } }, req, { headersSent: false }, next);
  await tick();
  assert.deepStrictEqual(seen, [rejected], 'a rejected promise calls next(err) once');

  seen.length = 0;
  const thrown = new Error('now');
  handleRequest.call({ handle: () => { throw thrown; } }, req, { headersSent: false }, next);
  assert.deepStrictEqual(seen, [thrown], 'a sync throw calls next(err)');

  seen.length = 0;
  handleRequest.call({ handle: async () => { throw new Error('after the answer'); } }, req, { headersSent: true }, next);
  await tick();
  assert.deepStrictEqual(seen, [], 'an answer already sent: next is not called');
  assert.strictEqual(warnings.length, 1, 'an answer already sent: one warning is logged');
  assert.strictEqual(warnings[0].fields.id, 'req-async-unit', 'the warning carries the request id');

  seen.length = 0;
  handleRequest.call({ handle: (err, request, response, forward) => { throw new Error('must not run'); } }, req, {}, next);
  assert.strictEqual(seen.length, 1, 'a four-argument handler is skipped by calling next() once');
  assert.strictEqual(seen[0], undefined, 'and next() carries no error');

  seen.length = 0;
  handleRequest.call({ handle: (request, response, forward) => forward() }, req, {}, next);
  assert.deepStrictEqual(seen, [undefined], 'a normal handler that calls next() passes through');

  assert.strictEqual(install(), true, 'install replaces Layer.handle_request');
  assert.strictEqual(install(), false, 'a second install changes nothing');
  assert.strictEqual(require('express/lib/router/layer').prototype.handle_request, handleRequest, 'express now uses the wrapper');

  console.log('async-routes: ok');
})().catch((failure) => { console.error('async-routes: FAIL', failure && failure.message); process.exitCode = 1; });
