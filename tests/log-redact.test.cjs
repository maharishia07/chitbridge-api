#!/usr/bin/env node
// @type: unit
// @guard
/**
 * log-redact.test.cjs — SEC-206: a log line carries no token, secret or personal detail, and keeps its code, request id, route and status.
 *
 * OWNER     cb-security
 * OWNS      the proof of lib/log-redact.js: each kind redacted (by key and by pattern), hostile keys kept (filename, company, route_name), and — in a child node process — the real lib/logger.js, a raw console.error and an Error all come out clean.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      sample values ──▶ redact() ──▶ asserts · child: logger.error + console.error with a token and an e-mail ──▶ the child's stdout/stderr read
 * CARD      28-platform-and-operations/logging-and-observability-db-watch
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { redact, redactString, REDACTED } = require('../lib/log-redact');

let checks = 0;
const ok = (cond, label) => { checks += 1; assert.ok(cond, label); };
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJl';

const byKey = redact({ authorization: 'Bearer zzzzzzzz', cookie: 'sid=1', token: 't', password: 'p', secret: 's', otp: '123456', tfn: '111 222 333', abn: '99999999999', bank_account_number: '12345678', email: 'a@example.com', phone: '0412345678', customer_name: 'Ann Lee', firstName: 'Ann', pay_amount: 4200, detail: 'Key (email)=(a@example.com)' });
for (const key of Object.keys(byKey)) ok(byKey[key] === REDACTED, 'key ' + key + ' redacted');

const kept = redact({ code: 'PAY_FAILED', request_id: 'req-1', route: '/api/chits/:id', status: 500, filename: 'a.pdf', company: 'x', route_name: 'inv', constraint_name: 'c1', expand: 1, id: '3f2a1b2c-1111-2222-3333-444444444444' });
ok(kept.code === 'PAY_FAILED' && kept.request_id === 'req-1' && kept.route === '/api/chits/:id' && kept.status === 500, 'code, request_id, route, status survive');
ok(kept.filename === 'a.pdf' && kept.company === 'x' && kept.route_name === 'inv' && kept.constraint_name === 'c1' && kept.expand === 1, 'hostile keys (filename, company, route_name, constraint_name, expand) stay');

const text = redactString('x ' + JWT + ' Bearer abcdefgh12345 a.b@example.com tfn 111 222 333 acct 12345678901 token=sekret99 {"name":"Ravi"} at 2026-12-07 17:11:02 id 3f2a1b2c-1111-2222-3333-444444444444 /api/i/' + 'a'.repeat(40) + '/z');
for (const leak of [JWT, 'abcdefgh12345', 'a.b@example.com', '111 222 333', '12345678901', 'sekret99', 'Ravi', 'a'.repeat(40)]) ok(!text.includes(leak), 'pattern layer hides ' + leak.slice(0, 12));
ok(text.includes('2026-12-07 17:11:02') && text.includes('3f2a1b2c-1111-2222-3333-444444444444'), 'a date and a uuid stay');

const err = redact(Object.assign(new Error('bad for a@example.com ' + JWT), { code: '23505', detail: 'Key (email)=(a@example.com)' }));
ok(!JSON.stringify(err).includes('a@example.com') && err.code === '23505', 'an Error is flattened, redacted, keeps its code');
const hostile = { get boom() { throw new Error('getter'); }, code: 'KEPT' };
ok(redact(hostile) === '[unreadable Error]', 'refusal-path, fail-closed: a getter that throws never stops the line and never leaks');
const loop = { a: 1 }; loop.self = loop;
ok(redact(loop).self === '[circular]', 'a cycle ends');

/* the real logger and a raw console write, in a child, with a request that carries a token and an e-mail */
const script = "require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'log-redact.js')) + ").installConsole();const log=require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'logger.js')) + ");" +
  "log.error('API error',{id:'req-77',code:'INTERNAL',err:'boom for victim@example.com',stack:'Bearer SECRETTOKEN99 at x',email:'victim@example.com'});" +
  "console.error('raw write',{authorization:'Bearer SECRETTOKEN99'},'victim@example.com');";
const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true });
const seen = run.stdout + run.stderr;
ok(!/SECRETTOKEN99|victim@example\.com/.test(seen), 'logger.error and a raw console.error carry neither the token nor the e-mail: ' + seen.slice(0, 200));
ok(seen.includes('req-77') && seen.includes('INTERNAL'), 'the request id and code survive in the real log line');

console.log('log-redact: ' + checks + ' checks pass');
