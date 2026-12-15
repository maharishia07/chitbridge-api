// @guard
/**
 * tests/session-lock-staff-answer.test.cjs - A STAFF SEAT OPENING A PAGE IS ANSWERED, NOT REFUSED, ON GET /api/session/lock (14 Dec 2026).
 *
 * OWNS      the proof of routes/screen-lock.js GET /lock: a staff seat (identity_type actor of a shop, never a key) gets 200 with ONE constant, { has_pin: false, pin_length: 6, idle_minutes: 0 }, the same bytes for every
 *           staff seat of every shop, whether the owner holds a lock or not; the answer reads no owner row and no shop policy (no statement, no policy read), so it can say nothing of the owner's lock. The owner's answer is unchanged.
 *           Every WRITING door (POST /pin, PUT /pin, POST /pin/remove, POST /unlock) is still the owner's alone: a staff seat is refused 403 there. A key, a seat that names no shop, and a customer stay refused 403.
 * CALLED BY the test library (api T1). No database, no network: the db, the sign-in and the policy are stand-ins that count every call.
 * RED MUTATIONS each check names: (a) GET /lock back on ownerSession -> `staff seat is answered 200` fails with 403; (b) the staff branch reading rowOf/policy -> `reads no owner row` fails and `byte-equal` can differ per shop;
 *           (c) a write door on ownerOrStaffSession -> `staff POST/PUT pin, pin/remove, unlock stay refused` fails with 200 or 409.
 */
'use strict';
const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const HERE = path.join(__dirname, '..');

const SHOP_WITH_LOCK = '11111111-1111-4111-8111-111111111111', SHOP_WITHOUT = '22222222-2222-4222-8222-222222222222';
const who = { current: null };
const counted = { statements: 0, policy: 0 };
const rows = { [SHOP_WITH_LOCK]: { pin_hash: 'x', pin_attempts: 0, pin_locked_at: null }, [SHOP_WITHOUT]: { pin_hash: null, pin_attempts: 0, pin_locked_at: null } };
const idleOf = { [SHOP_WITH_LOCK]: '15', [SHOP_WITHOUT]: '5' }; /* different shop policies: a staff answer must not follow either */

const mock = (relative, exported) => {
  const file = require.resolve(path.join(HERE, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
const realAuth = require(path.join(HERE, 'middleware', 'auth'));
const stubAuth = (req, res, next) => {
  req.identity = who.current.identity;
  if (who.current.key) req.api_key = { jti: 'j1', scopes: ['till'] };
  req.session = { jti: 'jti-1', device_id: 'dev-1' };
  next();
};
mock('middleware/auth', Object.assign(stubAuth, realAuth, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id }));
const answerFor = (sql) => {
  counted.statements += 1;
  const owner = who.current.identity.parent_entity_id || who.current.identity.identity_id;
  if (/SELECT\s+identities\.identity_id/.test(String(sql))) return { rows: [Object.assign({ identity_id: owner, identity_type: 'entity', status: 'active' }, rows[owner])], rowCount: 1 };
  return { rows: [], rowCount: 0 };
};
const client = { query: async (sql) => answerFor(sql) };
const known = { query: async (sql) => answerFor(sql), withEntity: async (id, run) => run(client), withTransaction: async (run) => run(client) };
const db = new Proxy(known, { get: (target, name) => (name in target ? target[name] : typeof name === 'symbol' || name === 'then' ? undefined : async () => ({ rows: [], rowCount: 0 })) });
mock('db', db); mock('db/index', db);
mock('lib/person-session', { close: async () => ({ removed: true }), deviceIdOf: () => null });
mock('lib/signin-events', { record: () => undefined, fromRequest: () => ({}), ACTIONS: [] });
mock('lib/policy', { get: async (entity) => { counted.policy += 1; return { screen_lock_idle: idleOf[entity] }; } });
console.error = () => undefined; console.warn = () => undefined;

const seat = (entityId, kind, level) => ({
  owner: { identity: { identity_id: entityId, identity_type: 'entity', display_name: 'Owner' } },
  staff: { identity: { identity_id: '44444444-4444-4444-8444-44444444444' + (entityId[0] === '1' ? '4' : '5'), parent_entity_id: entityId, identity_type: 'actor', access_level: level || 'editor' } },
  auditor: { identity: { identity_id: '55555555-5555-4555-8555-555555555555', parent_entity_id: entityId, identity_type: 'actor', access_level: 'commenter', whole_entity: true } },
  key: { identity: { identity_id: entityId, identity_type: 'entity' }, key: true },
  orphan: { identity: { identity_id: '66666666-6666-4666-8666-666666666666', parent_entity_id: null, identity_type: 'actor', access_level: 'editor' } },
  customer: { identity: { identity_id: '77777777-7777-4777-8777-777777777777', identity_type: 'customer' } }
}[kind]);

let n = 0;
const check = async (name, fn) => { try { await fn(); n++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; } };

(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/session', require(path.join(HERE, 'routes', 'screen-lock')));
  const server = await new Promise((done) => { const s = app.listen(0, () => done(s)); });
  const port = server.address().port;
  const call = (as, method, route, body) => new Promise((done, fail) => {
    who.current = as;
    const data = body ? JSON.stringify(body) : '';
    const request = http.request({ port, method, path: '/api/session' + route, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let text = ''; res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => done({ status: res.statusCode, text, cache: res.headers['cache-control'], body: (() => { try { return JSON.parse(text); } catch (e) { return null; } })() }));
    });
    request.on('error', fail); request.end(data);
  });

  await check('a staff seat is answered 200 with the constant, whatever the owner holds (RED: GET /lock on ownerSession)', async () => {
    for (const shop of [SHOP_WITH_LOCK, SHOP_WITHOUT]) {
      const got = await call(seat(shop, 'staff'), 'GET', '/lock');
      assert.strictEqual(got.status, 200, 'staff of ' + shop + ' got ' + got.status + ' ' + got.text);
      assert.deepStrictEqual(got.body, { has_pin: false, pin_length: 6, idle_minutes: 0 });
      assert.strictEqual(got.cache, 'no-store');
    }
  });
  await check('the staff answers of two shops (an owner with a lock, an owner without) are byte-equal, and equal for an auditor-level seat', async () => {
    const texts = [];
    for (const shop of [SHOP_WITH_LOCK, SHOP_WITHOUT]) for (const kind of ['staff', 'auditor']) texts.push((await call(seat(shop, kind), 'GET', '/lock')).text);
    assert.ok(texts.every((text) => text === texts[0]), 'one constant: ' + JSON.stringify(texts));
  });
  await check('the staff answer reads no owner row and no shop policy (RED: the staff branch reading rowOf or policy)', async () => {
    const before = { statements: counted.statements, policy: counted.policy };
    await call(seat(SHOP_WITH_LOCK, 'staff'), 'GET', '/lock'); await call(seat(SHOP_WITHOUT, 'staff'), 'GET', '/lock');
    assert.deepStrictEqual({ statements: counted.statements, policy: counted.policy }, before);
  });
  await check('the owner\'s answer is unchanged: a lock held says so with the shop\'s idle minutes, no lock says has_pin false', async () => {
    const held = await call(seat(SHOP_WITH_LOCK, 'owner'), 'GET', '/lock'), none = await call(seat(SHOP_WITHOUT, 'owner'), 'GET', '/lock');
    assert.deepStrictEqual(held.body, { has_pin: true, pin_length: 6, idle_minutes: 15 });
    assert.deepStrictEqual(none.body, { has_pin: false, pin_length: 6, idle_minutes: 5 });
  });
  await check('staff POST/PUT pin, pin/remove and unlock stay refused 403, and touch nothing (RED: a write door on ownerOrStaffSession)', async () => {
    const before = counted.statements;
    for (const [method, route, body] of [['POST', '/pin', { pin: '482917', confirm_pin: '482917' }], ['PUT', '/pin', { current_pin: '482917', new_pin: '358024', confirm_pin: '358024' }], ['POST', '/pin/remove', { current_pin: '482917' }], ['POST', '/unlock', { pin: '482917' }]]) {
      const got = await call(seat(SHOP_WITH_LOCK, 'staff'), method, route, body);
      assert.strictEqual(got.status, 403, method + ' ' + route + ' answered ' + got.status);
      assert.strictEqual(got.body && got.body.code, 'OWNER_ONLY');
    }
    assert.strictEqual(counted.statements, before, 'a refused write reads and writes nothing');
  });
  await check('a key, a seat that names no shop and a customer are still refused 403 on GET /lock (anything unclear stays refused)', async () => {
    for (const kind of ['key', 'orphan', 'customer']) {
      const got = await call(seat(SHOP_WITH_LOCK, kind), 'GET', '/lock');
      assert.strictEqual(got.status, 403, kind + ' answered ' + got.status);
    }
  });
  server.close();
  console.log('\n' + n + ' checks');
})();
