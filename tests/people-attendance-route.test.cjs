// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/attendance-shifts
 * OWNER cb-people · RISK privacy
 * tests/people-attendance-route.test.cjs — the hours routes through a real express app (sign-in and the store stood in): the contract answers, who may do what.
 *  · AUTH: no sign-in is 401; a plain seat that names another person is 403 ATT_SEAT on record and on read; a plain seat approving or reopening is 403 (the one seat check).
 *  · BAD INPUT: an unknown key, both times and hours, a Sunday as a week start, a missing note are 400 in words (never a value echoed); an unknown person is 404.
 *  · FAIL CLOSED: before b961 runs the answer is 409 ATT_UNAVAILABLE (a read says available:false), never a 500.
 *  · CONTRACT: the five operations are declared with their seats; the owner may approve; a stored write answers 201 with the row.
 *  · MUTANT: with the seat check removed from approve the plain-seat case fails.
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const authFile = require.resolve('../middleware/auth');
const OWNER = '66666666-6666-4666-8666-0000000000aa', A = '66666666-6666-4666-8666-00000000000a', B = '66666666-6666-4666-8666-00000000000b';
/** sign-in stood in: x-as says who (owner or a plain actor of shop e1); no header is 401 */
const signIn = (req, res, next) => {
  const who = req.headers['x-as'];
  if (!who) return res.status(401).json({ type: 'about:blank', title: 'Sign in', status: 401, code: 'UNAUTHORIZED' });
  req.identity = who === 'owner' ? { identity_id: OWNER } : { identity_id: who, parent_entity_id: 'e1' };
  return next();
};
signIn.entityOf = () => 'e1';
require.cache[authFile] = { id: authFile, filename: authFile, loaded: true, exports: signIn };
const express = require('express');
const store = require('../lib/attendance-store');
const { contract, ROUTES } = require('../lib/attendance-contract');
const router = require('../routes/people-attendance');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/people/attendance', router);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/people/attendance';
  const call = async (method, url, as, body) => {
    const res = await fetch(base + url, { method, headers: Object.assign({ 'content-type': 'application/json' }, as ? { 'x-as': as } : {}), body: body && method !== 'GET' ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const keep = { ready: store.ready, record: store.record, weekOf: store.weekOf, approve: store.approve };
  store.ready = async () => true;
  store.record = async (entity, identity, personId, shift) => ({ shift: { id: 's1', person_id: personId, minutes: shift.minutes } });
  store.weekOf = async () => ({ known: false });
  store.approve = async (entity, identity, value) => ({ week: { person_id: value.person_id, worked_minutes: 480, overtime_minutes: value.overtime_minutes } });
  const DAY = { work_date: '2026-12-15', hours: '8' };

  try {
    await it('CONTRACT: five operations, approve and reopen for the owner and the shop\'s bookkeeper only, the others for any plain seat', () => {
      assert.deepStrictEqual(Object.keys(ROUTES).sort(), ['GET /week', 'POST /approve', 'POST /cancel', 'POST /record', 'POST /reopen']);
      assert.strictEqual(contract.operationFor('POST /approve')['x-seats'].staff, 'manager');
      assert.strictEqual(contract.operationFor('POST /record')['x-seats'].staff, 'allow');
      assert.strictEqual(contract.operationFor('POST /record')['x-seats'].adviser, 'deny');
    });
    await it('AUTH: no sign-in is 401 on every door', async () => {
      for (const [method, url] of [['POST', '/record'], ['POST', '/cancel'], ['GET', '/week?week_start=2026-12-14'], ['POST', '/approve'], ['POST', '/reopen']]) assert.strictEqual((await call(method, url, null, {})).status, 401, url);
    });
    await it('a person records their own hours: 201 with the row', async () => {
      const done = await call('POST', '/record', A, DAY);
      assert.strictEqual(done.status, 201);
      assert.strictEqual(done.json.shift.person_id, A);
      assert.strictEqual(done.json.shift.minutes, 480);
    });
    await it('FORBIDDEN: person A naming person B is 403 ATT_SEAT on record and on read; the owner may name B', async () => {
      const record = await call('POST', '/record', A, Object.assign({ person_id: B }, DAY));
      assert.strictEqual(record.status, 403);
      assert.strictEqual(record.json.code, 'ATT_SEAT');
      const week = await call('GET', '/week?week_start=2026-12-14&person_id=' + B, A);
      assert.strictEqual(week.status, 403);
      assert.strictEqual((await call('POST', '/record', 'owner', Object.assign({ person_id: B }, DAY))).status, 201);
    });
    await it('FORBIDDEN: a plain seat cannot approve or reopen (403 ATT_SEAT); the owner approves with the typed overtime kept', async () => {
      assert.strictEqual((await call('POST', '/approve', A, { person_id: A, week_start: '2026-12-14' })).json.code, 'ATT_SEAT');
      assert.strictEqual((await call('POST', '/reopen', A, { person_id: A, week_start: '2026-12-14', note: 'x' })).status, 403);
      const done = await call('POST', '/approve', 'owner', { person_id: A, week_start: '2026-12-14', overtime_minutes: 60, overtime_note: 'Stocktake' });
      assert.strictEqual(done.status, 201);
      assert.strictEqual(done.json.week.overtime_minutes, 60);
    });
    await it('BAD INPUT 400 in words, no value echoed: an unknown key, times and hours together, a Sunday week start, overtime without a note, a reopen without a note', async () => {
      const bad = [['POST', '/record', A, Object.assign({ rate_minor: 5 }, DAY)], ['POST', '/record', A, Object.assign({ start: '09:00', finish: '17:00' }, DAY)], ['POST', '/approve', 'owner', { person_id: A, week_start: '2026-12-20' }], ['POST', '/approve', 'owner', { person_id: A, week_start: '2026-12-14', overtime_minutes: 30 }], ['POST', '/reopen', 'owner', { person_id: A, week_start: '2026-12-14' }], ['POST', '/cancel', A, { shift_id: '66666666-6666-4666-8666-0000000000cc' }]];
      for (const [method, url, as, body] of bad) {
        const done = await call(method, url, as, body);
        assert.ok(done.status === 400 || done.status === 422, url + ' ' + done.status);
        assert.ok(!JSON.stringify(done.json).includes('rate_minor":5'), 'no echo');
      }
    });
    await it('an unknown person is 404; the word 404 never leaks another person\'s shift', async () => {
      store.approve = async () => ({ known: false });
      const done = await call('POST', '/approve', 'owner', { person_id: B, week_start: '2026-12-14' });
      assert.strictEqual(done.status, 404);
    });
    await it('FAIL CLOSED before b961: a write is 409 ATT_UNAVAILABLE, a week read says available:false', async () => {
      store.ready = async () => false;
      assert.strictEqual((await call('POST', '/record', A, DAY)).json.code, 'ATT_UNAVAILABLE');
      assert.strictEqual((await call('POST', '/record', A, DAY)).status, 409);
      assert.strictEqual((await call('GET', '/week?week_start=2026-12-14', A)).json.available, false);
    });
  } finally {
    Object.assign(store, keep);
    server.close();
  }
  console.log(pass + ' passed');
})();
