'use strict';
/**
 * tests/assign-capacity.realstack.cjs - CAPACITY (3 Dec 2026): max_tasks is ONE rule at every door, on a REAL server and a REAL Postgres (RLS on, as cb_app), a throwaway database only.
 * HAND-COMPUTED (shop S: owner; staff X max_tasks 2, staff Y max_tasks 10; six open unassigned tasks T1..T6 planted):
 *   1 pull   X pulls T1 and T2: 200, 200 (count 2). X pulls T3: 409 ASSIGN_AT_CAPACITY, T3 stays unassigned, count stays 2.
 *   2 push   the owner pushes T3 to X: 409 ASSIGN_AT_CAPACITY (the same code and sentence as the pull). The owner pushes T3 to Y: 200, Y's count 1.
 *   3 bulk   the owner bulk-assigns [T4, T5] to X: assigned 0, both skipped with code ASSIGN_AT_CAPACITY (the same code again), X's count stays 2.
 *   4 same   the three refusals carry one code; Y (room) takes T4 by pull: 200 (the rule is the person's number, not a global one).
 *   5 held   the owner pushes T1 (X's own) to X again: not refused (it adds nothing).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@127.0.0.1:55421/cb_x JWT_SECRET=... node tests/assign-capacity.realstack.cjs --base http://127.0.0.1:3611
 * CARD 01-rail-core-the-chit/assign
 */
const path = require('path');
const crypto = require('crypto');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const arg = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const BASE = arg('--base');
if (!BASE || !process.env.DATABASE_URL || !process.env.JWT_SECRET) { console.error('needs --base, DATABASE_URL (cb_app, throwaway) and JWT_SECRET'); process.exit(3); }
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(process.env.DATABASE_URL);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: cb_app on localhost or a SIT host only'); process.exit(3); }
process.env.NODE_ENV = 'test';
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'ac' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
async function shop() {
  const bridgeId = 'CB' + RUN + 's';
  const { rows: [i] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id`, [bridgeId, 'Capacity shop ' + RUN, bridgeId.toLowerCase()]);
  return { id: i.identity_id, bridgeId, name: 'Capacity shop ' + RUN, token: tokenFor({ identity_id: i.identity_id, identity_type: 'entity', bridge_id: bridgeId, display_name: 'Capacity shop' }) };
}
async function person(s, tag, max) {
  const { rows: [r] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat, max_tasks) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, false, 'act', $5) RETURNING identity_id`, [s.bridgeId + tag, 'Person ' + tag, s.id, (RUN + tag).toLowerCase(), max]);
  return { id: r.identity_id, token: tokenFor({ identity_id: r.identity_id, identity_type: 'actor', bridge_id: s.bridgeId, display_name: 'Person ' + tag, parent_entity_id: s.id }) };
}
async function call(token, method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'Idempotency-Key': crypto.randomUUID() }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) { /* no body */ }
  return { status: res.status, body: json };
}
async function task(s) {
  const chit_id = crypto.randomUUID();
  await withEntity(s.id, async (db) => {
    await db.query(`INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role) VALUES ($1, $2, $2, $3, $4, 'received', 'Act')`, [chit_id, s.id, s.bridgeId, s.name]);
    await db.query(`INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, 'delivered', 'received')`, [chit_id, s.id]);
  });
  return chit_id;
}
const holder = (s, chit_id) => withEntity(s.id, async (db) => (await db.query(`SELECT assigned_to_actor_id FROM chit_status WHERE chit_id = $1 AND entity_id = $2`, [chit_id, s.id])).rows[0].assigned_to_actor_id);
const countOf = (s, id) => withEntity(s.id, async (db) => (await db.query(`SELECT current_task_count n FROM identities WHERE identity_id = $1`, [id])).rows[0].n);
const code = (r) => r.body && r.body.code;

(async () => {
  const S = await shop();
  const X = await person(S, 'x', 2), Y = await person(S, 'y', 10);
  await withEntity(S.id, (db) => db.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_max_tasks) VALUES ($1, 'both', 'off', 10) ON CONFLICT (entity_id) DO UPDATE SET assignment_model = 'both', auto_assign_mode = 'off', default_max_tasks = 10`, [S.id]));
  const T = []; for (let n = 0; n < 6; n++) T.push(await task(S));

  console.log('1 pull');
  ok('X pulls T1: 200', (await call(X.token, 'PUT', '/api/actors/assign/' + T[0], { action: 'pull' })).status === 200);
  ok('X pulls T2: 200', (await call(X.token, 'PUT', '/api/actors/assign/' + T[1], { action: 'pull' })).status === 200);
  const full = await call(X.token, 'PUT', '/api/actors/assign/' + T[2], { action: 'pull' });
  ok('X pulls T3 at max_tasks 2: 409 ASSIGN_AT_CAPACITY', full.status === 409 && code(full) === 'ASSIGN_AT_CAPACITY', JSON.stringify(full));
  ok('T3 stays unassigned, X\'s count stays 2', (await holder(S, T[2])) === null && (await countOf(S, X.id)) === 2);

  console.log('2 push');
  const push = await call(S.token, 'PUT', '/api/actors/assign/' + T[2], { action: 'push', target_actor_id: X.id });
  ok('the owner pushes T3 to X: 409 ASSIGN_AT_CAPACITY, the same code', push.status === 409 && code(push) === 'ASSIGN_AT_CAPACITY', JSON.stringify(push));
  ok('the sentence is the same for pull and push (the same register row)', !!(full.body && push.body) && full.body.title === push.body.title, JSON.stringify([full.body, push.body]));
  const toY = await call(S.token, 'PUT', '/api/actors/assign/' + T[2], { action: 'push', target_actor_id: Y.id });
  ok('the owner pushes T3 to Y (room): 200, Y\'s count 1', toY.status === 200 && (await countOf(S, Y.id)) === 1, JSON.stringify(toY));

  console.log('3 bulk');
  const bulk = await call(S.token, 'POST', '/api/chits/assign-bulk', { chit_ids: [T[3], T[4]], target_actor_id: X.id });
  ok('bulk [T4, T5] to X: assigned 0, both skipped with ASSIGN_AT_CAPACITY', bulk.status === 200 && bulk.body.assigned === 0 && bulk.body.skipped.length === 2 && bulk.body.skipped.every((skip) => skip.code === 'ASSIGN_AT_CAPACITY'), JSON.stringify(bulk.body));
  ok('X\'s count stays 2', (await countOf(S, X.id)) === 2);

  console.log('4 the number is the person\'s own');
  ok('Y pulls T4: 200', (await call(Y.token, 'PUT', '/api/actors/assign/' + T[3], { action: 'pull' })).status === 200);

  console.log('5 a chit already held adds nothing');
  const again = await call(S.token, 'PUT', '/api/actors/assign/' + T[0], { action: 'push', target_actor_id: X.id });
  ok('the owner pushes T1 (X\'s own) to X again: not refused for capacity', code(again) !== 'ASSIGN_AT_CAPACITY', JSON.stringify(again));

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
