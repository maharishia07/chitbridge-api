#!/usr/bin/env node
// @type: contract
// @guard
/**
 * tests/middleware-refusals.test.cjs — every refusal BEFORE or AROUND a route is the problem shape: code, request_id, no stack, no raw message (Athi, 6 Dec 2026).
 *
 * OWNS      one case per class of middleware refusal: cut-off JSON · oversized body · unreadable charset · no token · bad token · a wrong-context header ·
 *           rate limit · unknown route · an address that cannot be decoded · a sync throw and a next(err) from a handler · and the process-level net (lib/process-faults).
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real server.js over tools/load-app.cjs.
 * FLOW      request ──▶ real server.js ──▶ application/problem+json · the code the register lists · request_id echoed · nothing of the parser or the throw in the body
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const path = require('path');
const http = require('http');
const assert = require('assert');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const { stubDatabase, loadApp } = require(path.join(HERE, 'tools', 'load-app.cjs'));
stubDatabase();
const app = loadApp();
const registered = new Set(require(path.join(HERE, 'docs', 'error-codes.json')).codes.map((row) => row.code));

/* two handlers that throw, placed before every router so the real middleware and the real final handler sit around them */
const stack = app._router.stack;
app.get('/__boom_sync', () => { throw new Error('SELECT secret FROM vault -- boom'); });
app.get('/__boom_next', (req, res, next) => next(Object.assign(new Error('relation "vault" does not exist'), { code: '42P01' })));
app.get('/__boom_async', async () => { await null; throw new Error('SELECT secret FROM vault -- async'); });
const mine = stack.splice(stack.length - 3, 3);
stack.splice(stack.findIndex((layer) => layer.name === 'router'), 0, ...mine);

let checks = 0;
const ok = (condition, label, info) => { checks++; assert.ok(condition, label + (info === undefined ? '' : ' :: ' + JSON.stringify(info).slice(0, 300))); };

function send(port, method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request({ port, method, path: urlPath, headers: Object.assign({ 'x-request-id': 'req-mw-test' }, body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, headers || {}) }, (response) => {
      let text = '';
      response.on('data', (part) => (text += part));
      response.on('end', () => { let json = null; try { json = JSON.parse(text); } catch (e) { json = null; } resolve({ status: response.statusCode, headers: response.headers, text, json }); });
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/** the one shape: status, problem+json, a registered code, request_id, no stack and none of the words that must not leave */
function problemShape(label, response, status, code) {
  ok(response.status === status, label + ' status ' + status, { got: response.status, text: response.text.slice(0, 120) });
  ok(/^application\/problem\+json/.test(String(response.headers['content-type'])), label + ' is problem+json', response.headers['content-type']);
  ok(response.json && response.json.code === code, label + ' code ' + code, response.json);
  ok(registered.has(response.json.code), label + ' code is a register row');
  ok(response.json.request_id === 'req-mw-test', label + ' request_id echoed', response.json.request_id);
  ok(!/\bat \S+ \(|node_modules|SELECT secret|42P01|does not exist|Unexpected token|JSON\.parse/.test(response.text.replace(/POST \S+ does not exist|GET \S+ does not exist/, '')), label + ' leaks no stack, SQL or parser words', response.text.slice(0, 200));
}

(async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  problemShape('cut-off JSON', await send(port, 'POST', '/api/entities/register', '{"a":'), 400, 'INVALID_JSON');
  problemShape('oversized body', await send(port, 'POST', '/api/entities/register', JSON.stringify({ pad: 'x'.repeat(300 * 1024) })), 413, 'BODY_TOO_LARGE');
  problemShape('unreadable charset', await send(port, 'POST', '/api/entities/register', '{}', { 'content-type': 'application/json; charset=iso-8859-1' }), 415, 'REQUEST_NOT_READABLE');

  problemShape('utf-7 json', await send(port, 'POST', '/api/entities/register', '{}', { 'content-type': 'application/json; charset=utf-7' }), 415, 'REQUEST_NOT_READABLE');
  const form = await send(port, 'POST', '/api/entities/register', 'a=1', { 'content-type': 'application/x-www-form-urlencoded; charset=utf-7', 'content-length': '3' });
  problemShape('utf-7 urlencoded', form, 415, 'REQUEST_NOT_READABLE');
  for (const accepted of ['application/json; charset=utf-8', 'application/json; charset="UTF-8"', 'application/json; charset=UTF8', 'application/json']) {
    const passed = await send(port, 'POST', '/api/entities/register', '{}', { 'content-type': accepted });
    ok(passed.status !== 415, accepted + ' is not refused as unreadable', passed.status);
  }

  const none = await send(port, 'GET', '/api/crm/parties');
  problemShape('no token', none, 401, 'TOKEN_MISSING');
  ok(/^Bearer/.test(String(none.headers['www-authenticate'])), 'no token carries WWW-Authenticate: Bearer');
  const bad = await send(port, 'GET', '/api/crm/parties', undefined, { authorization: 'Bearer not.a.token' });
  problemShape('bad token', bad, 401, 'TOKEN_INVALID');
  ok(/^Bearer/.test(String(bad.headers['www-authenticate'])), 'bad token carries WWW-Authenticate: Bearer');

  const context = await send(port, 'GET', '/api/crm/parties', undefined, { 'x-books-for': '00000000-0000-4000-8000-000000000001' });
  ok(context.status === 401 || context.status === 403, 'a books-for header with no sign-in is refused', context.status);
  ok(context.json && registered.has(context.json.code) && context.json.request_id === 'req-mw-test', 'the context refusal is a registered problem with a request id', context.json);

  problemShape('unknown route', await send(port, 'GET', '/api/no-such-door'), 404, 'NOT_FOUND');
  problemShape('undecodable address', await send(port, 'GET', '/api/%'), 400, 'ADDRESS_NOT_READABLE');
  problemShape('handler throws', await send(port, 'GET', '/__boom_sync'), 500, 'INTERNAL');
  problemShape('handler hands on an error', await send(port, 'GET', '/__boom_next'), 500, 'INTERNAL');

  const hung = new Promise((resolve) => setTimeout(() => resolve('HUNG'), 5000));
  const asyncAnswer = await Promise.race([send(port, 'GET', '/__boom_async'), hung]);
  ok(asyncAnswer !== 'HUNG', 'an async handler that rejects does not hang the request');
  problemShape('async handler rejects', asyncAnswer, 500, 'INTERNAL');

  /* a limiter over its budget: the one handler every limiter uses */
  const express = require('express');
  const limited = express();
  limited.use((req, res, next) => { req.id = 'req-mw-test'; res.setHeader('X-Request-Id', req.id); next(); });
  limited.use(require(path.join(HERE, 'lib', 'rate-limit.js')).rateLimit({ windowMs: 60000, max: 1 }));
  limited.get('/x', (req, res) => res.json({ ok: true }));
  const limitedServer = http.createServer(limited);
  await new Promise((resolve) => limitedServer.listen(0, resolve));
  const limitedPort = limitedServer.address().port;
  await send(limitedPort, 'GET', '/x');
  const over = await send(limitedPort, 'GET', '/x');
  problemShape('rate limit', over, 429, 'RATE_LIMITED');
  ok(Number(over.headers['retry-after']) >= 1, 'rate limit carries Retry-After');
  limitedServer.close();
  server.close();

  /* the process-level net: both events log a code once and set a non-zero exit; installing twice adds nothing */
  const faults = require(path.join(HERE, 'lib', 'process-faults.js'));
  const lines = [];
  const handlers = {};
  const fake = { on: (event, fn) => { handlers[event] = fn; }, exit: () => {}, exitCode: 0 };
  ok(faults.install({ critical: (what, fields) => lines.push(fields) }, fake) === true, 'the net installs');
  ok(faults.install({ critical() {} }, fake) === false, 'a second install adds nothing');
  handlers.unhandledRejection(new Error('late'));
  ok(fake.exitCode === 1, 'a rejection sets a non-zero exit');
  ok(lines[0] && lines[0].code === 'UNHANDLED_REJECTION' && lines[0].err === 'late', 'the rejection is logged with its code', lines);
  handlers.uncaughtException(new Error('thrown'));
  ok(lines[1] && lines[1].code === 'UNCAUGHT_EXCEPTION', 'the exception is logged with its code', lines);

  console.log('middleware-refusals: ok · ' + checks + ' checks');
  process.exitCode = 0;
})().catch((failure) => { console.error('middleware-refusals: FAIL', failure && failure.message); process.exitCode = 1; });
