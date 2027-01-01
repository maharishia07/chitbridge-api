#!/usr/bin/env node
// @type: unit
// @guard
/**
 * owner-screen-lock.test.cjs — REQ-OWNER-SCREEN-LOCK (L9-L13, L15-L20, L22): the owner's 6-digit screen-lock PIN is a LOCK, never a way in.
 * ATTACK    a passer-by at an open screen guesses the lock PIN; a token thief sets the first PIN to lock the owner out; a lock PIN is read as a sign-in credential.
 * RULE      one PIN length rule per identity type (actor 4, owner 6) · weak 6-digit PINs refused · needsPin stays actor-only · unlock checks only THIS token's owner, counts on the one pin_attempts,
 *           never feeds the sign-in budget, never returns a token, ends the session at the limit · a first PIN or a change never clears the sign-in budget · a new owner session clears the lock counter ·
 *           change and remove need the current PIN or a code · no route hard-codes a PIN length · the idle setting is a GOV flag, default 5, Off allowed.
 * RUN       node tests/owner-screen-lock.test.cjs
 * CARD      18-identity-sign-in-and-access/sign-in
 */
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const fs = require('fs');
const path = require('path');
const http = require('http');
const say = console.log.bind(console);
['log', 'warn', 'info', 'error'].forEach((k) => { console[k] = () => {}; });
const ROOT = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const pinCount = require('./lib/pin-count-stub.cjs');
let bad = 0;
const t = (name, ok, extra) => { say((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + (extra || ''))); if (!ok) bad++; };
const ID = '44444444-4444-4444-8444-444444444444';
let row;
const seen = [];
const db = async (sql, args) => {
  const s = String(sql).replace(/\s+/g, ' ').trim();
  seen.push(s);
  const counted = pinCount.answer(s, args, () => row);
  if (counted) return counted;
  if (/^SELECT identities\.identity_id.*pin_hash/.test(s)) return { rows: [{ ...row }], rowCount: 1 };
  if (/^UPDATE identities SET pin_locked_at = NULL WHERE identity_id = \$1 AND pin_locked_at IS NOT NULL/.test(s)) { row.pin_locked_at = null; return { rows: [], rowCount: 1 }; }
  if (/^UPDATE identities SET pin_attempts = 0, last_active_at = NOW\(\) WHERE identity_id = \$1 AND pin_locked_at IS NULL RETURNING identity_id$/.test(s)) { if (row.pin_locked_at) return { rows: [], rowCount: 0 }; row.pin_attempts = 0; return { rows: [{ identity_id: ID }], rowCount: 1 }; }
  if (/^UPDATE identities SET pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = \$1$/.test(s)) { row.pin_attempts = 0; row.pin_locked_at = null; return { rows: [], rowCount: 1 }; }
  if (/^UPDATE identities SET pin_hash = \$1/.test(s)) { row.pin_hash = args[0]; row.pin_attempts = 0; row.pin_locked_at = null; return { rows: [], rowCount: 1 }; }
  if (/^UPDATE identities SET pin_hash = NULL/.test(s)) { row.pin_hash = null; row.pin_attempts = 0; row.pin_locked_at = null; return { rows: [], rowCount: 1 }; }
  if (/registration_step/.test(s)) return { rows: [], rowCount: 0 }; /* lib/registration-hold.held: this shop is finished */
  throw new Error('stand-in db: unknown statement ' + s.slice(0, 120));
};
const put = (rel, exports) => { const p = require.resolve(path.join(ROOT, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
put('db', { query: db, withEntity: async (i, f) => f({ query: db }), withTransaction: async (f) => f({ query: db }), pool: {} });
put('lib/bound-read', { boundRead: async (q, id, sql, params) => db(sql, params) });
put('lib/identity-secret', { tolerate: async (sql) => sql });
const closed = [];
const recorded = [];
put('lib/person-session', { open: async () => ({ jti: 'jti-new', device_id: 'dev-1', surface: 'web', iat: 1, exp: 4102444800 }), shopOf: () => ID, close: async (w, shop, device, jti) => { closed.push(jti); return { removed: true }; }, deviceIdOf: (x) => x || null, noteLegacyMint: () => {} });
put('lib/signin-events', { record: (e) => recorded.push(e), fromRequest: () => ({}), ACTIONS: [] });
put('lib/policy', { get: async () => ({ screen_lock_idle: '5' }) });
let live = true;
put('middleware/auth', Object.assign((req, res, next) => {
  if (!live) return res.status(401).json({ code: 'SESSION_EXPIRED' }); /* a revoked or expired token never reaches a handler */
  req.identity = { identity_id: ID, identity_type: req.headers['x-as'] || 'entity' };
  req.session = { jti: 'jti-1', device_id: 'dev-1' };
  next();
}, { entityOf: () => ID }));
const A = require(path.join(ROOT, 'lib', 'identity-auth'));
const express = require('express');

(async () => {
  /* L13 · L20 · L15/L18 */
  t('pinRule: actor 4, owner 6, from ONE function', A.pinRule('actor').length === 4 && A.pinRule('entity').length === 6);
  const weak6 = ['000000', '123456', '654321', '121212', '112233', '123123'];
  t('weak 6-digit PINs refused: ' + weak6.join(' '), weak6.every((p) => A.pinRule('entity').weak(p)));
  t('an ordinary 6-digit PIN passes', A.pinRule('entity').weak('482917') === null);
  t('the 4-digit actor rule is unchanged (1234 refused, 4827 fine)', A.weakPinReason('1234') && A.weakPinReason('4827') === null && A.pinRule('actor').weak('1234') && A.pinRule('actor').weak('4827') === null);
  t('a 6-digit PIN is not judged by the 4-digit rule and the reverse', A.weakPinReason('482917', 4) === null && A.weakPinReason('4827', 6) === null);
  /* L10 · L16 */
  const hash = await A.hashPin('482917');
  t('needsPin(owner with a lock PIN) is false; an actor with a PIN is true', A.needsPin({ identity_type: 'entity', pin_hash: hash }) === false && A.needsPin({ identity_type: 'actor', pin_hash: hash }) === true);
  const connect = src('routes/signin-provider-connect.js');
  t('L16: provider connect keys on needsPin, never on a bare pin_hash', !/self && self\.pin_hash|!!person\.pin_hash/.test(connect) && /needsPin\(self\)/.test(connect) && /needsPin\(person\)/.test(connect));
  /* L9: an owner is never sent to the PIN door of the credential check */
  row = { identity_id: ID, identity_type: 'entity', pin_hash: hash, pin_attempts: 0, pin_locked_at: null, status: 'active' };
  t('L9: credentialCheck routes only needsPin identities to verifyPin', /if \(needsPin\(identity\)\) return verifyPin/.test(src('lib/identity-auth.js')));
  /* L17 · unlock logic */
  seen.length = 0;
  t('unlockPin with no PIN set answers NO_PIN (no 500)', (await A.unlockPin(db, { identity_id: ID, pin_hash: null }, '482917')).reason === 'NO_PIN');
  const right = await A.unlockPin(db, { ...row }, '482917');
  t('unlockPin: the right PIN opens', right.ok === true);
  const miss = await A.unlockPin(db, { ...row }, '111111');
  t('a wrong PIN counts on pin_attempts and says how many are left', miss.ok === false && row.pin_attempts === 1 && miss.left === 4 && miss.limit === false, JSON.stringify(miss));
  t('misses touch no account budget statement', !seen.some((s) => /account_budget|auth_fail_count/i.test(s)));
  for (let i = 0; i < 4; i++) await A.unlockPin(db, { ...row }, '111111');
  t('the fifth wrong PIN reaches the limit and locks the row', row.pin_attempts === 5 && !!row.pin_locked_at);
  const locked = await A.unlockPin(db, { ...row }, '482917');
  t('locked: even the right PIN is refused and says limit (the session ends)', locked.ok === false && locked.limit === true && locked.reason === 'PIN_LOCKED');
  /* setPin: a lock PIN never clears the sign-in budget */
  seen.length = 0;
  await A.setPin(db, ID, '482917', { lockOnly: true });
  t('setPin lockOnly writes the hash and touches no account budget', row.pin_hash && !seen.some((s) => /account_budget|auth_fail_count/i.test(s)) && seen.length === 1, seen.join(' | '));
  /* Q2 · session mint */
  seen.length = 0;
  row.pin_attempts = 3; row.pin_locked_at = new Date();
  await A.issueToken(db, { identity_id: ID, identity_type: 'entity', display_name: 'x', bridge_id: 'b' }, { device_id: 'dev-1' });
  t('Q2: a new OWNER session clears pin_attempts and pin_locked_at', seen.some((s) => /^UPDATE identities SET pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = \$1$/.test(s)) && row.pin_attempts === 0 && row.pin_locked_at === null);
  seen.length = 0;
  await A.issueToken(db, { identity_id: ID, identity_type: 'actor', display_name: 'x', bridge_id: 'b', parent_entity_id: null, actor_key: 'k' }, { device_id: 'dev-1' }).catch(() => {});
  t('Q2: an actor sign-in clears nothing of the lock counter', !seen.some((s) => /SET pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = \$1$/.test(s)));
  t('Q2: the clear is not in verifyCredential', !/clearLockCounter/.test(src('lib/identity-auth.js').split('async function verifyCredential')[1].split('async function credentialCheck')[0]));

  /* the routes, over HTTP */
  const screenLock = require(path.join(ROOT, 'routes', 'screen-lock'));
  const app = express();
  app.use(express.json());
  app.use('/api/session', screenLock);
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const port = server.address().port;
  const call = (method, p, body, headers) => new Promise((ok, no) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ port, method, path: '/api/session' + p, headers: Object.assign({ 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, headers || {}) }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = b; } ok({ status: res.statusCode, body: j }); }); });
    r.on('error', no); r.end(data);
  });
  row = { identity_id: ID, identity_type: 'entity', pin_hash: null, pin_attempts: 0, pin_locked_at: null, status: 'active' };
  let r = await call('GET', '/lock');
  t('GET /lock: no PIN yet, length 6, idle 5 from the GOV flag', r.status === 200 && r.body.has_pin === false && r.body.pin_length === 6 && r.body.idle_minutes === 5, JSON.stringify(r));
  r = await call('POST', '/unlock', { pin: '482917' });
  t('unlock with no PIN set is 409 NO_PIN, not 500', r.status === 409, JSON.stringify(r));
  r = await call('POST', '/pin', { pin: '123456', confirm_pin: '123456' });
  t('L15: a weak 6-digit PIN is refused', r.status === 400, JSON.stringify(r));
  r = await call('POST', '/pin', { pin: '482917', confirm_pin: '482910' });
  t('the two PINs must match', r.status === 400);
  r = await call('POST', '/pin', { pin: '4829', confirm_pin: '4829' });
  t('a 4-digit PIN is refused for an owner', r.status === 400);
  r = await call('POST', '/pin', { pin: '482917', confirm_pin: '482917' });
  t('L1/L2: the first PIN is set (a first PIN inside an open session)', r.status === 200 && r.body.ok === true && !!row.pin_hash, JSON.stringify(r));
  t('the set is audited', recorded.some((e) => e.code === 'LOCK_PIN_SET'));
  r = await call('POST', '/pin', { pin: '358024', confirm_pin: '358024' });
  t('replay: setting the first PIN twice is refused 409 (change needs the current PIN)', r.status === 409);
  r = await call('GET', '/lock');
  t('GET /lock now says has_pin', r.body.has_pin === true);
  r = await call('POST', '/unlock', { pin: '482917' });
  t('L5: the right PIN answers { ok } and NO token', r.status === 200 && r.body.ok === true && !('token' in r.body), JSON.stringify(r));
  r = await call('POST', '/unlock', { pin: '000001' });
  t('L6: a wrong PIN is 400 with the tries left', r.status === 400 && r.body.left === 4, JSON.stringify(r));
  t('the miss is audited', recorded.some((e) => e.code === 'LOCK_PIN_WRONG'));
  r = await call('PUT', '/pin', { current_pin: '000002', new_pin: '358024', confirm_pin: '358024' });
  t('L19: change with a wrong current PIN is refused and counts on the same counter', r.status === 400 && row.pin_attempts === 2, JSON.stringify(r));
  r = await call('POST', '/pin/remove', {});
  t('remove with no proof is refused', r.status === 400 || r.status === 401 || r.status === 409, String(r.status));
  r = await call('PUT', '/pin', { current_pin: '482917', new_pin: '358024', confirm_pin: '358024' });
  t('change with the current PIN works', r.status === 200 && row.pin_attempts === 0, JSON.stringify(r));
  for (let i = 0; i < 4; i++) await call('POST', '/unlock', { pin: '111112' });
  closed.length = 0;
  r = await call('POST', '/unlock', { pin: '111112' });
  t('L7: the fifth wrong PIN ends THIS session and answers 401', r.status === 401 && closed.join() === 'jti-1', JSON.stringify(r));
  t('the limit is audited', recorded.some((e) => e.code === 'LOCK_LIMIT_REVOKE'));
  closed.length = 0;
  r = await call('POST', '/unlock', { pin: '358024' });
  t('a second device meeting the locked counter is ended too (the right PIN is refused)', r.status === 401 && closed.length === 1, JSON.stringify(r));
  row.pin_attempts = 0; row.pin_locked_at = null;
  r = await call('POST', '/pin/remove', { current_pin: '358024' });
  t('remove with the current PIN works and clears the hash', r.status === 200 && row.pin_hash === null, JSON.stringify(r));
  /* L12 */
  row.pin_hash = hash;
  live = false;
  const before = seen.length;
  r = await call('POST', '/unlock', { pin: '482917' });
  t('L12: a revoked or expired token gets 401 before any PIN check', r.status === 401 && seen.length === before);
  live = true;
  r = await call('POST', '/unlock', { pin: '482917' }, { 'x-as': 'actor' });
  t('an actor (employee) session is refused 403 at every lock route', r.status === 403);
  r = await call('POST', '/unlock', { pin: '482917', token: 'x' });
  t('the body is closed: an unknown key is refused', r.status === 400 || r.status === 422, String(r.status));
  server.close();

  /* guards */
  const lockSrc = src('routes/screen-lock.js');
  t('the lock routes never mint or return a token', !/issueToken|signToken/.test(lockSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  t('unlock/change/remove judge the PIN through unlockPin, the code through verifyCredential only', /identityAuth\.unlockPin/.test(lockSrc) && !/verifyCredential\([^)]*pin/.test(lockSrc));
  const opened = ['routes/signin.js', 'routes/actors.js', 'routes/screen-lock.js', 'lib/actors-contract.js'].map(src).join('\n');
  t('L20: no route hard-codes a PIN length (isLength min 4 max 4 on a pin)', !/(pin|PIN)[^\n]*isLength\(\{ min: 4, max: 4 \}\)/.test(opened));
  t('L22: the five lock routes have contract rows', ['GET /lock', 'POST /pin', 'PUT /pin', 'POST /pin/remove', 'POST /unlock'].every((k) => require(path.join(ROOT, 'lib', 'screen-lock-contract')).ROUTES[k]));
  const flag = require(path.join(ROOT, 'lib', 'policy-signin')).FLAGS.screen_lock_idle;
  t('GOV: screen_lock_idle is a flag with Off/1/5/15/30, default 5, owner only', flag && flag.def === '5' && flag.options.join() === 'off,1,5,15,30' && flag.may === 'owner');
  t('GOV: the flag has its FIELDS.md row', /policy_flags\.screen_lock_idle/.test(src('docs/FIELDS.md')));
  t('employee: the actor sign-in PIN door is untouched in length (4) and still actor-only', A.pinRule('actor').length === 4 && /PIN_ACTORS_ONLY/.test(src('routes/signin.js')));
  say(bad ? bad + ' failed' : 'all passed');
  process.exitCode = bad ? 1 : 0;
})().catch((e) => { say('FAIL crashed ' + (e && e.stack)); process.exitCode = 1; });
