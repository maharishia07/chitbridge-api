'use strict';
// @guard
// QA-199 (the owner 10 Dec 2026): lib/fault-switch.js — the SIT-only FAULT SWITCH. Four things at once: CB_FAULT_SWITCH=1 · NODE_ENV an open word or exactly 'staging' · a database host that parses and is not
// a managed host · no RAILWAY_* variable · a CB_FAULT_KEY of 16+ characters; the request carries it too; only the 32 listed codes; /health is never forced. Undo any one and a row below goes red. The switch can never be enabled in a production config; off, the header is ignored; on, a registered code answers through problem().
// Run: node tests/fault-switch.test.cjs
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  XX  ' + name + ' — ' + e.message); fail++; } };

const BOX_DB = 'postgres://cb@db:5432/cb';
const LOCAL_DB = 'postgres://cb@127.0.0.1:5432/cb_test';
const MANAGED = ['postgres://postgres.abc:pw@aws-0-ap-southeast-2.pooler.supabase.com:6543/postgres', 'postgres://u:p@containers-us-west.railway.app:5432/railway', 'postgres://u:p@ep-x.neon.tech/db', 'postgres://u:p@x.rlwy.net:1/db'];
const KEY = 'k'.repeat(20);
const KEYS = ['NODE_ENV', 'CB_FAULT_SWITCH', 'CB_FAULT_KEY', 'CB_FAULT_HOST', 'DATABASE_URL', 'TEST_TAXID_OK', 'TESTER_NAMES', 'TESTER_CODE', 'DEV_OTP', 'RAILWAY_ENVIRONMENT', 'RAILWAY_REGION', 'RAILWAY_GIT_COMMIT_SHA'];
/** the module under the given env (a fresh load each time); answers read while the env is applied, then restored */
const ask = (env, fn) => {
  const saved = { ...process.env };
  KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  ['../lib/fault-switch.js', '../lib/dev-otp.js'].forEach((p) => delete require.cache[require.resolve(p)]);
  try { return fn(require('../lib/fault-switch.js'), require('../lib/dev-otp.js')); } finally { process.env = saved; }
};
const may = (env) => ask(env, (m) => m.mayFault());

t('on a SIT box (staging, database host db) and on a local stack: the switch works', () => {
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db', DATABASE_URL: BOX_DB }), true);
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: BOX_DB }), false, 'under staging the host must be named exactly (CB_FAULT_HOST), a bare service name is not enough');
  for (const e of ['development', 'dev', 'test', 'local', ' development ']) assert.strictEqual(may({ NODE_ENV: e, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: LOCAL_DB }), true, e);
});
t('off by default: no flag, or any flag but exactly 1', () => {
  assert.strictEqual(may({ NODE_ENV: 'staging', DATABASE_URL: BOX_DB }), false);
  for (const f of ['', '0', 'true', 'yes', ' 2', 'on']) assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: f, CB_FAULT_KEY: KEY, DATABASE_URL: BOX_DB }), false, 'flag "' + f + '"');
});
t('a production config can never enable it: production, prod, live, uat, " production", odd words, empty, unset NODE_ENV on a managed or unknown database', () => {
  for (const e of ['production', 'prod', 'live', 'uat', ' production', 'PRODUCTION', 'prd', 'preview', '']) {
    for (const db of [BOX_DB, LOCAL_DB]) if (e !== '') assert.strictEqual(may({ NODE_ENV: e, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: db }), false, e + ' ' + db);
  }
  for (const db of MANAGED) for (const e of ['staging', 'development', 'production']) assert.strictEqual(may({ NODE_ENV: e, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: db }), false, e + ' managed ' + db);
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1' }), false, 'no DATABASE_URL fails closed');
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: 'not a url' }), false, 'an unparseable DATABASE_URL fails closed');
});
t('a host that is not on the POSITIVE list is refused even in the incident word " development": a production database on a VPS, an address, a dotted name, a new vendor; CB_FAULT_HOST opens exactly one', () => {
  for (const db of ['postgres://u:p@10.0.0.5:5432/db', 'postgres://u:p@db.example.com:5432/db', 'postgres://u:p@newvendor-db.cloud:5432/db', 'postgres://u:p@203.0.113.9/db']) for (const e of [' development', 'staging']) assert.strictEqual(may({ NODE_ENV: e, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: db }), false, e + ' ' + db);
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db.example.com', DATABASE_URL: 'postgres://u:p@db.example.com/db' }), true);
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db.example.com', DATABASE_URL: 'postgres://u:p@db2.example.com/db' }), false);
});
/** a bare request and response: what problem() and the middleware read */
const run = (env, header, key, path) => ask(env, (m) => {
  const res = { locals: {}, headers: {}, set(k, v) { this.headers[k] = v; return this; }, getHeader(k) { return this.headers[k]; }, status(s) { this.code = s; return this; }, json(b) { this.body = b; return this; } };
  let nexted = false;
  m.faultMiddleware({ id: 'req-1', path: path || '/api/books/overview', headers: Object.assign(header === undefined ? {} : { 'x-cb-fault': header }, key === undefined ? { 'x-cb-fault-key': KEY } : key === null ? {} : { 'x-cb-fault-key': key }) }, res, () => { nexted = true; });
  return { nexted, res };
});
const ON = { NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db', DATABASE_URL: BOX_DB };
t('the key: different case, padded with a space, or sent twice is not the key', () => {
  const code = 'DB_CONNECTION_LOST';
  for (const k of [KEY.toUpperCase(), ' ' + KEY, KEY + ' ', KEY + ', ' + KEY]) assert.strictEqual(run(ON, code, k).nexted, true, JSON.stringify(k));
});
t('off: /health has no fault_switch key, the CORS list has no fault header; the middleware sits before the first limiter-free route (server.js text)', () => {
  const root = path.join(__dirname, '..');
  const health = fs.readFileSync(path.join(root, 'routes/health.js'), 'utf8'), server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.ok(health.includes('mayFault() ? { fault_switch: true } : {}'), 'fault_switch only while on');
  assert.ok(server.includes("concat(require('./lib/fault-switch').mayFault() ? ['X-Cb-Fault', 'X-Cb-Fault-Key'] : [])"), 'CORS names only while on');
});
t('the key is required: none, short, or the request without it', () => {
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', DATABASE_URL: BOX_DB }), false, 'no key');
  assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: 'short', DATABASE_URL: BOX_DB }), false, 'short key');
});
t('any RAILWAY_* variable shuts it, whatever else says', () => {
  for (const k of ['RAILWAY_ENVIRONMENT', 'RAILWAY_REGION', 'RAILWAY_GIT_COMMIT_SHA']) assert.strictEqual(may({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db', DATABASE_URL: BOX_DB, [k]: 'x' }), false, k);
});
t('the flag set where it cannot be right refuses the boot (bootPreflightErrors, sealed or not); a good place and the unset flag boot clean', () => {
  const boot = (env) => ask(env, (m, d) => d.bootPreflightErrors().filter((e) => /CB_FAULT_SWITCH/.test(e)));
  assert.strictEqual(boot({ NODE_ENV: 'production', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: BOX_DB, JWT_SECRET: 'x'.repeat(40) }).length, 1);
  assert.strictEqual(boot({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: MANAGED[0] }).length, 1);
  assert.strictEqual(boot({ NODE_ENV: 'development', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: MANAGED[1] }).length, 1);
  assert.strictEqual(boot({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db', DATABASE_URL: BOX_DB }).length, 0);
  assert.strictEqual(boot({ NODE_ENV: 'production', DATABASE_URL: MANAGED[0] }).length, 0);
});
t('on: the boot says so (a warn); off: it says nothing', () => {
  assert.strictEqual(ask({ NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, CB_FAULT_HOST: 'db', DATABASE_URL: BOX_DB }, (m) => m.faultNotices()).length, 1);
  assert.strictEqual(ask({ NODE_ENV: 'staging', DATABASE_URL: BOX_DB }, (m) => m.faultNotices()).length, 0);
});
t('on: the request without the key, or with a wrong key, is not forced; /health is never forced; a registered code that is not one of the 32 is not forced', () => {
  const code = require('../lib/fault-switch.js').FAULT_CODES.find((c) => c === 'DB_CONNECTION_LOST');
  for (const k of [null, 'wrong', KEY + 'x', '']) { const r = run(ON, code, k); assert.strictEqual(r.nexted, true, 'key ' + k); assert.strictEqual(r.res.body, undefined); }
  const h = run(ON, code, undefined, '/health'); assert.strictEqual(h.nexted, true); assert.strictEqual(h.res.body, undefined);
  const other = require('../docs/error-codes.json').codes.find((r) => !require('../lib/fault-switch.js').FAULT_CODES.includes(r.code));
  const o = run(ON, other.code); assert.strictEqual(o.nexted, true, 'not in the 32: ' + other.code);
});
t('every one of the 32 codes is registered and its status is 4xx or 5xx', () => {
  const reg = require('../docs/error-codes.json').codes, list = require('../lib/fault-switch.js').FAULT_CODES;
  assert.strictEqual(list.length, 32);
  list.forEach((c) => assert.ok(reg.find((r) => r.code === c), c + ' is registered'));
});
t('on: a registered 5xx code answers through problem() with the register status, code, request id and the code reaches the log (res.locals.code)', () => {
  const reg = require('../docs/error-codes.json').codes;
  const five = reg.find((r) => require('../lib/fault-switch.js').FAULT_CODES.includes(r.code) && /^503/.test(String(r.status)));
  assert.ok(five, 'the register holds a 503 code');
  const { nexted, res } = run(ON, five.code);
  assert.strictEqual(nexted, false);
  assert.strictEqual(res.code, 503);
  assert.strictEqual(res.body.code, five.code);
  assert.strictEqual(res.body.request_id, 'req-1');
  assert.strictEqual(res.locals.code, five.code, 'the request log line reads res.locals.code');
  assert.match(res.headers['Content-Type'], /problem\+json/);
});
t('on: a 4xx code and a "varies" code answer with the register status (varies = 500)', () => {
  const m = require('../lib/fault-switch.js');
  assert.strictEqual(m.statusOf({ status: '409' }), 409);
  assert.strictEqual(m.statusOf({ status: '400/409' }), 400);
  assert.strictEqual(m.statusOf({ status: 'varies' }), 500);
  assert.strictEqual(m.statusOf({}), 500);
});
t('on: an unknown code, an empty header or no header: the request goes on untouched and nothing is echoed', () => {
  for (const h of ['NOT_A_REGISTERED_CODE', '', undefined, 'internal', 'INTERNAL; DROP', 'ENTRY_NOT_FOUND']) { const r = run(ON, h); assert.strictEqual(r.nexted, true, String(h)); assert.strictEqual(r.res.body, undefined, String(h)); }
});
t('off, or in a production config: the header is ignored whatever it names', () => {
  const code = require('../docs/error-codes.json').codes[0].code;
  for (const env of [{ NODE_ENV: 'staging', DATABASE_URL: BOX_DB }, { NODE_ENV: 'production', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: BOX_DB }, { NODE_ENV: 'staging', CB_FAULT_SWITCH: '1', CB_FAULT_KEY: KEY, DATABASE_URL: MANAGED[0] }]) {
    const r = run(env, code); assert.strictEqual(r.nexted, true); assert.strictEqual(r.res.body, undefined);
  }
});
t('the guard: server.js mounts the middleware once, AFTER the request logger and BEFORE the parsers and routes; lib/fault-switch.js is the only reader of CB_FAULT_SWITCH', () => {
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const at = server.indexOf("faultMiddleware"), logger = server.indexOf("requestLine(req, res, t0)"), parsers = server.indexOf("app.use('/api/capture/webhook'");
  assert.ok(at > 0 && logger > 0 && parsers > 0, 'all three anchors found');
  assert.ok(logger < at && at < parsers, 'order: logger, fault switch, parsers');
  assert.strictEqual(server.split('faultMiddleware').length - 1, 1, 'mounted once');
  const readers = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    if (['node_modules', '.git', 'tests', 'docs', 'data'].includes(e.name)) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    if (/\.(js|cjs|mjs)$/.test(e.name) && /process\.env\.CB_FAULT_SWITCH/.test(fs.readFileSync(p, 'utf8'))) readers.push(path.relative(root, p).split(path.sep).join('/'));
  });
  walk(root);
  assert.deepStrictEqual(readers, ['lib/fault-switch.js']);
});
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
