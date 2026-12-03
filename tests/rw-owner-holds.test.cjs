#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/rw-owner-holds.test.cjs - RW-02 and RW-03 (re-walk, 3 Dec 2026), the offline half.
 * RW-02: the firm OWNER may hold clients (not tasks) and may take them (may_take true). RW-03: a lost bulk race names the REAL holder in `assigned_to`; the overload sentence is ONE key (`access_note`) in every answer, `warning` its deprecated twin.
 * The real-server half is tests/rw-assign.realstack.cjs. Run: node tests/rw-owner-holds.test.cjs
 * CARD 01-rail-core-the-chit/assign
 */
'use strict';
const path = require('path');
const fs = require('fs');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const API = path.join(__dirname, '..');
let fail = 0, n = 0;
const check = (name, ok, extra) => { n++; if (!ok) { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); } };

(async () => {
  const OWNER = '11111111-1111-4111-8111-111111111111';
  const chit = require('../lib/assign-chit');
  const askedFor = async (plug) => {
    const seen = [];
    const db = { query: async (sql, params) => { seen.push({ sql: String(sql), params }); return { rows: /SELECT identity_id FROM identities/.test(sql) ? [{ identity_id: OWNER }] : [{ identity_id: OWNER, display_name: 'Owner' }] }; } };
    const row = await chit.assignableActor(db, OWNER, plug, OWNER);
    return { row, sql: (seen[1] || {}).sql || '' };
  };
  const forClient = await askedFor('client'), forTask = await askedFor('task');
  check('RW-02: the owner arm is in the question for a CLIENT (the seat word)', /OR \(identity_id = \$1 AND identity_id = \$2/.test(forClient.sql) && !!forClient.row && /^SELECT [^;]* FROM identities WHERE identity_id = \$1 AND parent_entity_id = \$2 AND identity_type = 'actor'/.test(forClient.sql), forClient.sql);
  check('RW-02: and NOT for a task (a task stays with an editor of the team)', !/identity_id = \$2\)/.test(forTask.sql) && !/OR \(identity_id/.test(forTask.sql), forTask.sql);

  const register = require('../lib/assign-register');
  const ownerReq = { identity: { identity_id: OWNER, identity_type: 'entity' } };
  const seatReq = { identity: { identity_id: 'S', identity_type: 'actor', parent_entity_id: OWNER, hat: 'act', access_level: 'editor' } };
  check('RW-02: the owner may take (may_take true, no switch needed)', register.verdictOf(ownerReq, { pickUp: false }).may_take === true);
  check('a seat with pick-up off may not take (unchanged)', register.verdictOf(seatReq, { pickUp: false }).may_take === false);

  const { actualHolder, HELD_REASON } = require('../lib/assign-bulk');
  const target = { display_name: 'Loser' };
  const lost = (who) => ({ code: 'ASSIGN_HELD_BY_OTHER', reason: HELD_REASON + who });
  check('RW-03: nothing moved, every skip a lost race to ONE holder: that holder is named', actualHolder(target, [], [lost('Winner')]).display_name === 'Winner');
  check('RW-03: something moved: the target stays', actualHolder(target, ['c1'], [lost('Winner')]) === target);
  check('RW-03: two different holders: the target is not guessed over', actualHolder(target, [], [lost('W1'), lost('W2')]) === target);
  check('RW-03: nothing skipped, nothing moved (already there): the target', actualHolder(target, [], []) === target);
  check('RW-03: a skip that is not a lost race (not found) keeps the target', actualHolder(target, [], [{ code: 'NOT_FOUND', reason: 'not found' }]) === target);

  /* a pick-up SEAT picks up for ITSELF; only the partner or a manager gives work to someone else (DECISIONS firm-staff slice 1) */
  const bulk = require('../lib/assign-bulk');
  const seatCall = async (target) => {
    const client = { query: async () => ({ rows: [] }) };
    try { await bulk.staffGateIn(client, { identity: { identity_id: 'SEAT-1', identity_type: 'actor', parent_entity_id: OWNER, hat: 'act' } }, OWNER, { target_actor_id: target }, ['c1']); return { ok: true }; } catch (refusal) { return { ok: false, status: refusal.status, code: refusal.code, words: refusal.message }; }
  };
  check('seat gate: a seat picking up for ITSELF is let through', (await seatCall('SEAT-1')).ok === true);
  check('seat gate: a seat releasing to the pool (no target) is let through', (await seatCall(null)).ok === true);
  const toMate = await seatCall('COLLEAGUE-2'), toOwner = await seatCall(OWNER);
  check('seat gate: a seat giving work to a teammate is refused 403 in words, nothing written', !toMate.ok && toMate.status === 403 && toMate.code === 'CHIT_NOT_PERMITTED' && /Only the partner or a manager can give work to someone else/.test(toMate.words), JSON.stringify(toMate));
  check('seat gate: and to the owner too', !toOwner.ok && toOwner.status === 403, JSON.stringify(toOwner));
  const managerReq = { identity: { identity_id: 'M', identity_type: 'actor', parent_entity_id: OWNER, hat: 'manager' } };
  check('manager: is no staff here, so the seat gate is never asked (a manager gives to anyone); a seat naming a person IS staff', bulk.staffMayTry(managerReq, { target_actor_id: 'COLLEAGUE-2' }) === false && bulk.staffMayTry({ identity: seatReq.identity }, { target_actor_id: 'COLLEAGUE-2' }) === true);

  const rows = fs.readFileSync(path.join(API, 'lib', 'work-rows.js'), 'utf8'), workRoute = fs.readFileSync(path.join(API, 'routes', 'work.js'), 'utf8');
  check('RW-02: the owner gets may_take only on a CLIENT job row, never on a task or order row (no Assign to me the server would refuse)', rows.includes('ctx.owner && !row.client ? { may_take: false } : {}') && workRoute.includes("owner: require('../lib/owner').isOwner(req)"));
  const jobs = fs.readFileSync(path.join(API, 'lib', 'actors-assign-jobs.js'), 'utf8');
  check('RW-03: single push and pull answer the overload sentence through ONE helper (access_note, warning as its deprecated twin)', (jobs.match(/\.\.\.overloadKeys\(/g) || []).length === 2 && /const overloadKeys = /.test(jobs) && /access_note/.test(jobs));
  const fields = fs.readFileSync(path.join(API, 'docs', 'FIELDS.md'), 'utf8');
  check('RW-03: FIELDS.md has the access_note row for the single doors and `warning` marked DEPRECATED', /access_note` \(PUT \/api\/actors\/assign\/:chit_id/.test(fields) && /`warning` \(PUT \/api\/actors\/assign\/:chit_id answer[^|]*\| string or null \| DEPRECATED/.test(fields));

  if (fail) { process.exitCode = 1; return; }
  console.log('rw-owner-holds: ok');
  console.log(String(n) + ' checks');
})();
