'use strict';
/**
 * tests/rw-assign.realstack.cjs - RW-02 and RW-03 (re-walk, 3 Dec 2026) on a REAL server and a REAL Postgres (RLS on, as cb_app), a throwaway database only.
 * HAND-COMPUTED (firm P: owner, staff A and B (editors); clients C0 C1 with jobs opened; client_access = assigned):
 *   1 RW-02  the OWNER presses "Assign to me" for C0: assign-bulk 200, assigned 1, assigned_to = the owner's name; C0's job is held by the owner; the practice answer says may_take true for the owner.
 *   2 RW-02  a task is NOT a client: the owner as target of a plain task chit is refused (the owner holds clients only).
 *   3 RW-03  A and B both pick up C1 at the same moment: exactly one wins; the answer of the LOSER says assigned 0 and names the real holder in assigned_to (not itself).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@127.0.0.1:55421/cb_x JWT_SECRET=... node tests/rw-assign.realstack.cjs --base http://127.0.0.1:3611
 * CARD 01-rail-core-the-chit/assign
 */
const path = require('path');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const arg = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const BASE = arg('--base');
if (!BASE || !process.env.DATABASE_URL || !process.env.JWT_SECRET) { console.error('needs --base, DATABASE_URL (cb_app, throwaway) and JWT_SECRET'); process.exit(3); }
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(process.env.DATABASE_URL);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: cb_app on localhost or a SIT host only'); process.exit(3); }
process.env.NODE_ENV = 'test';
const networkService = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'rw' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'RW ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { id: identity.identity_id, bridgeId, name: identity.display_name, node: await networkService.nodeOf(identity.identity_id, { ensure: true }), token: tokenFor({ identity_id: identity.identity_id, identity_type: 'entity', bridge_id: bridgeId, display_name: identity.display_name }) };
}
async function person(firm, tag) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat, max_tasks) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, true, 'act', 100) RETURNING identity_id, display_name`, [firm.bridgeId + tag, 'Staff ' + tag + ' ' + RUN, firm.id, (firm.bridgeId + tag).toLowerCase()]);
  return { id: row.identity_id, name: row.display_name, token: tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: firm.bridgeId, display_name: row.display_name, parent_entity_id: firm.id }) };
}
async function call(token, method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) { /* no body */ }
  return { status: res.status, body: json };
}
const link = async (parent, child) => { const asked = await networkService.requestConnect({ parentId: parent.node.id, childId: child.node.id }, parent.node); await networkService.approve({ edgeId: asked.id }, child.node); };
const grantAdviser = (client, firm) => withEntity(client.id, (db) => db.query(`INSERT INTO books_access_grant (grantor_entity, grantee_entity, preset, can_see_costs, purpose, granted_by, expires_at) VALUES ($1, $2, 'adviser', false, 'rw-assign test', $1, now() + interval '1 year')`, [client.id, firm.id]));
const holderOf = (firm, client) => withEntity(firm.id, async (db) => (await db.query(`SELECT cs.assigned_to_actor_id AS holder FROM chit_status cs JOIN chit_header ch ON ch.chit_id = cs.chit_id AND ch.entity_id = cs.entity_id WHERE cs.entity_id = $1 AND cs.direction = 'sent' AND ch.business_json ->> 'client_ref' = $2`, [firm.id, 'job:client:adviser:' + client.id + ':standing'])).rows[0].holder);
const bulkFor = (token, client, targetId) => call(token, 'POST', '/api/chits/assign-bulk', { plug: 'client', role: 'adviser', subject_ids: [client.id], target_actor_id: targetId });

(async () => {
  const P = await business('p');
  const C = [];
  for (let n = 0; n < 2; n++) { const c = await business('c' + n); await link(P, c); await grantAdviser(c, P); C.push(c); }
  const A = await person(P, 'a'), B = await person(P, 'b');
  await withEntity(P.id, (db) => db.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_max_tasks) VALUES ($1, 'both', 'off', 100) ON CONFLICT (entity_id) DO UPDATE SET auto_assign_mode = 'off'`, [P.id]));
  await withEntity(P.id, (db) => db.query(`UPDATE entity_actor_settings SET client_access = 'assigned' WHERE entity_id = $1`, [P.id]));
  const opened = await call(P.token, 'POST', '/api/chits/jobs/open', { plug: 'client', role: 'adviser', period: 'standing', subject_ids: C.map((c) => c.id) });
  ok('setup: two jobs opened', opened.status === 200 && opened.body.opened === 2, JSON.stringify(opened.body));

  console.log('1 RW-02 the owner holds a client');
  const mine = await bulkFor(P.token, C[0], P.id);
  ok('the owner presses Assign to me: 200, assigned 1, assigned_to is the owner', mine.status === 200 && mine.body.assigned === 1 && mine.body.assigned_to === P.name, JSON.stringify(mine));
  ok('C0\'s job is held by the owner', (await holderOf(P, C[0])) === P.id);
  const practice = await call(P.token, 'GET', '/api/books-grants/practice');
  ok('the practice answer says may_take true for the owner', practice.status === 200 && practice.body.may_take === true, JSON.stringify([practice.status, practice.body && practice.body.may_take]));

  console.log('2 RW-02 the owner holds clients, not tasks');
  const taskTarget = await call(P.token, 'POST', '/api/chits/assign-bulk', { chit_ids: ['99999999-9999-4999-8999-999999999999'], target_actor_id: P.id });
  ok('the owner as the target of a plain task is refused 400 (clients only)', taskTarget.status === 400, JSON.stringify(taskTarget));

  console.log('3 RW-03 a lost race names the real holder');
  const race = await Promise.all([bulkFor(A.token, C[1], A.id), bulkFor(B.token, C[1], B.id)]);
  const winner = race.find((r) => r.body && r.body.assigned === 1), loser = race.find((r) => r.body && r.body.assigned === 0);
  ok('exactly one wins', !!winner && !!loser, JSON.stringify(race.map((r) => [r.status, r.body && r.body.assigned])));
  ok('the loser\'s assigned_to names the REAL holder, not itself', !!loser && !!winner && loser.body.assigned_to === winner.body.assigned_to, JSON.stringify([winner && winner.body.assigned_to, loser && loser.body.assigned_to]));

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
