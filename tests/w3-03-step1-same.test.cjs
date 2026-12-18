// @guard
/**
 * tests/w3-03-step1-same.test.cjs — W3-03 follow-up (P2, 3 Dec 2026): registration STEP 1 tells a new e-mail from an existing sign-in by its body and by its time.
 * Measured on a SIT box (20 tries each): new e-mail "Verification code sent to your email" + the typed e-mail, median 394 ms; existing "If that sign-in exists…", median 154 ms.
 * Decided (OWASP Authentication Cheat Sheet "Authentication Responses"; cb-critic before code): ONE answer for both (signin.askAnswerOf), the code mail never held, and a FIXED FLOOR on a 200 at the register door.
 * Proves both directions: the answers are byte-identical; a fast and a slow branch behind the floor answer within a small bound of each other, and a refusal is not held.
 * Run: node tests/w3-03-step1-same.test.cjs · no network beyond 127.0.0.1, no DB (db and the mailer are stand-ins).
 */
'use strict';
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
process.env.JWT_SECRET = 'test-only-secret-w3-03-step1';
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; console.log('  ok  ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };
const stub = (rel, exports) => { const p = require.resolve(path.join(API, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const MAILS = [];
let HOLDERS = [];
const q = async (sql) => (/signin_candidates/.test(String((sql && sql.text) || sql)) ? { rows: HOLDERS, rowCount: HOLDERS.length } : { rows: [], rowCount: 1 });
stub('db', { query: q, withEntity: async (id, fn) => fn({ query: q }), withTransaction: async (fn) => fn({ query: q }), readBatch: async () => ({}), trySavepoint: async (d, fn) => fn() });
stub('lib/schema', { hasColumn: async () => true, has: async () => true, columns: async () => [], table: async () => ({}) });
stub('lib/notify', Object.assign({}, require(path.join(API, 'lib', 'notify')), { sendOtpEmail: async (to) => { MAILS.push(to); return { delivered: true }; } }));
const signin = require(path.join(API, 'routes', 'signin'));
const step1 = require(path.join(API, 'lib', 'signin-step1'));

const call = (port, route, body) => new Promise((resolve) => {
  const started = Date.now();
  const data = JSON.stringify(body || {});
  const rq = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => resolve({ status: res.statusCode, raw, ms: Date.now() - started }));
  });
  rq.end(data);
});

(async () => {
  console.log('— the answer —');
  const answer = signin.askAnswerOf();
  let sent; const res = { json: (x) => { sent = x; return x; } };
  await step1.registered(res, { identity_id: 'i1', email: 'new@shop.test', display_name: 'New Shop' }, answer);
  t('a NEW registration answers EXACTLY what an existing e-mail is answered (one object, no email echoed, no "code sent")', JSON.stringify(sent) === JSON.stringify(answer) && sent.email === undefined && !/Verification code sent/.test(sent.message), JSON.stringify(sent));
  t('…the code mail still goes out to the new address (without holding the answer)', MAILS.length === 1 && MAILS[0] === 'new@shop.test');
  t('…and the existing-sign-in answer is the same words', /^If that sign-in exists/.test(answer.message) && answer.need === 'pin_or_code');
  const entities = fs.readFileSync(path.join(API, 'routes', 'entities.js'), 'utf8');
  t('registerNew answers through lib/signin-step1 (not signin.sendCode, which said "Verification code sent" and the e-mail)', entities.includes('step1.registered(res, { identity_id: identityId, email: registrant.email, display_name: registrant.displayName }, signin.askAnswerOf())') && !/return await signin\.sendCode\(req, res, \{ identity_id/.test(entities));
  t('the address held by no account answers the SAME object, and its notice mail is not awaited', entities.includes('res.json(signin.askAnswerOf())') && /Promise\.resolve\(mailAlreadyOnFile\(args\[3\]\)\)/.test(entities));
  t('the register door runs the floor first', entities.includes("signin.door('register'), step1.floor(), signin.askAddressCap"));

  console.log('— the User ID refusals do not depend on the e-mail —');
  const gateApp = express(); gateApp.use(express.json());
  gateApp.post('/g', step1.userIdGate, (req, res) => res.json({ passed: true }));
  const gateServer = http.createServer(gateApp); await new Promise((r) => gateServer.listen(0, '127.0.0.1', r));
  const gp = gateServer.address().port;
  try {
    const row = (email) => ({ identity_id: 'x', identity_type: 'entity', email, user_id: 'takenshop', status: 'active' });
    HOLDERS = [row('someone@else.test')];
    const forNew = await call(gp, '/g', { email: 'brandnew@shop.test', display_name: 'Shop', user_id: 'takenshop' });
    const forHeld = await call(gp, '/g', { email: 'held@shop.test', display_name: 'Shop', user_id: 'takenshop' });
    t('a TAKEN User ID is 409 for a new e-mail and for an existing one alike (before: new 409, existing 200)', forNew.status === 409 && forHeld.status === 409 && forNew.raw === forHeld.raw, forNew.raw + ' | ' + forHeld.raw);
    HOLDERS = [row('held@shop.test')];
    const own = await call(gp, '/g', { email: 'Held@Shop.test', display_name: 'Shop', user_id: 'takenshop' });
    t('the User ID of THIS e-mail own pending account passes (asking again for the code of a registration already started)', own.status === 200 && /passed/.test(own.raw), own.raw);
    HOLDERS = [];
    const bad1 = await call(gp, '/g', { email: 'brandnew@shop.test', display_name: 'Shop', user_id: 'a b' });
    HOLDERS = [row('held@shop.test')];
    const bad2 = await call(gp, '/g', { email: 'held@shop.test', display_name: 'Shop', user_id: 'a b' });
    t('an INVALID User ID is 400 for both, with the same words', bad1.status === 400 && bad2.status === 400 && bad1.raw.replace(/"request_id":"[^"]*"/, '') === bad2.raw.replace(/"request_id":"[^"]*"/, ''), bad1.raw.slice(0, 160) + ' | ' + bad2.raw.slice(0, 160));
    const login = await call(gp, '/g', { email: 'held@shop.test', mode: 'login', user_id: 'a b' });
    t('the owner login mode passes untouched', login.status === 200, login.raw);
    HOLDERS = [];
    t('a free User ID passes', (await call(gp, '/g', { email: 'brandnew@shop.test', display_name: 'Shop', user_id: 'freeshop1' })).status === 200);
  } finally {
    await new Promise((r) => gateServer.close(r));
  }
  t('the register door runs the gate before ask()', entities.includes('countryGate, step1.userIdGate, signin.handlers.ask, registerNew'));

  console.log('— the time —');
  const floorAt = (nodeEnv, override) => {
    if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
    if (override === undefined) delete process.env.REGISTER_STEP1_FLOOR_MS; else process.env.REGISTER_STEP1_FLOOR_MS = override;
    return step1.floorMs();
  };
  /* SEALED FIRST (cb-security on #1678): an override of 0 never switches the floor off unless NODE_ENV is a positive open word. Red if the sealed check is removed. */
  for (const sealed of ['production', 'uat', 'staging', 'live', 'prod', ' production', 'PRODUCTION', 'prd', undefined]) {
    const shown = sealed === undefined ? '(unset)' : JSON.stringify(sealed);
    t('sealed NODE_ENV ' + shown + ': REGISTER_STEP1_FLOOR_MS=0 is ignored, the floor is 700', floorAt(sealed, '0') === 700, String(step1.floorMs()));
  }
  t('open (development): an empty override is no override, the floor is 700', floorAt('development', '') === 700, String(step1.floorMs()));
  t('open (development): an override past 5000 (1e9) is ignored, the floor is 700', floorAt('development', '1e9') === 700, String(step1.floorMs()));
  t('open (development): REGISTER_STEP1_FLOOR_MS=0 switches the floor off', floorAt('development', '0') === 0, String(step1.floorMs()));
  t('open (test) with no override: the floor is off', floorAt('test', undefined) === 0, String(step1.floorMs()));
  t('open (development) with no override: the floor is 700', floorAt('development', undefined) === 700, String(step1.floorMs()));
  process.env.NODE_ENV = 'test';
  process.env.REGISTER_STEP1_FLOOR_MS = '150';
  t('the floor reads its env (and is off under NODE_ENV=test unless set)', step1.floorMs() === 150);
  const app = express(); app.use(express.json());
  app.post('/fast', step1.floor(), (req, res) => res.json({ ok: 1 }));
  app.post('/slow', step1.floor(), (req, res) => setTimeout(() => res.json({ ok: 1 }), 70));
  app.post('/refuse', step1.floor(), (req, res) => res.status(409).json({ error: 'taken' }));
  app.post('/fast-nofloor', (req, res) => res.json({ ok: 1 }));
  const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const fast = [], slow = [];
    for (let i = 0; i < 5; i++) { fast.push((await call(port, '/fast')).ms); slow.push((await call(port, '/slow')).ms); }
    const med = (a) => a.slice().sort((x, y) => x - y)[2];
    t('a FAST branch is held to the floor (median ≥ 145 ms)', med(fast) >= 145, JSON.stringify(fast));
    t('a SLOW branch (70 ms of work) answers at the same time: the two medians differ by under 40 ms', Math.abs(med(fast) - med(slow)) < 40, JSON.stringify({ fast, slow }));
    const bare = await call(port, '/fast-nofloor');
    t('without the floor the fast branch answers at once (so the test fails if the floor is removed)', bare.ms < 100, String(bare.ms));
    const refused = await call(port, '/refuse');
    t('a refusal (409) is not held', refused.status === 409 && refused.ms < 100, refused.ms + ' ms');
    const login = await call(port, '/fast', { mode: 'login' });
    t('the owner\'s login mode is not held', login.ms < 100, login.ms + ' ms');
  } finally {
    await new Promise((r) => server.close(r));
  }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
