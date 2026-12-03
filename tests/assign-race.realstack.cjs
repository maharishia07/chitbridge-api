'use strict';
/**
 * tests/assign-race.realstack.cjs - PULLRACE (3 Dec 2026): two staff seats take the SAME unassigned task at the SAME moment, on a REAL server and a REAL Postgres (RLS on, as cb_app), a throwaway database only.
 * It replaces the SQL-text pin of tests/assign-race-r9.test.cjs as the PROOF that exactly one seat wins (the pin stays as a cheap tripwire).
 * HAND-COMPUTED (shop S: staff X, Y editors; max_tasks 10; three open tasks T1 T2 T3 planted unassigned):
 *   1 single door  X and Y both PUT /api/actors/assign/T1 {action:'pull'} together: exactly one 200 and one 409 ALREADY_ASSIGNED; T1 has ONE holder; X's count + Y's count = 1.
 *   2 bulk door    X and Y both POST /api/chits/assign-bulk {chit_ids:[T2], target_actor_id: self} together: assigned totals 1 across the two answers (the loser skips or is refused); T2 has ONE holder; counts X + Y = 2 in all.
 *   3 many         10 simultaneous pulls of T3 by X (the same seat, same chit): exactly one 200, nine 409, X's count grows by 1 only.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@127.0.0.1:55421/cb_x JWT_SECRET=... node tests/assign-race.realstack.cjs --base http://127.0.0.1:3611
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
const RUN = 'ar' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
async function shop() {
  const bridgeId = 'CB' + RUN + 's';
  const { rows: [i] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id`, [bridgeId, 'Race shop ' + RUN, bridgeId.toLowerCase()]);
  return { id: i.identity_id, bridgeId, name: 'Race shop ' + RUN };
}
async function person(s, tag) {
  const { rows: [r] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat, max_tasks) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, false, 'act', 10) RETURNING identity_id`, [s.bridgeId + tag, 'Person ' + tag, s.id, (RUN + tag).toLowerCase()]);
  return { id: r.identity_id, token: tokenFor({ identity_id: r.identity_id, identity_type: 'actor', bridge_id: s.bridgeId, display_name: 'Person ' + tag, parent_entity_id: s.id }) };
}
async function call(token, method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'Idempotency-Key': crypto.randomUUID() }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) { /* no body */ }
  return { status: res.status, body: json };
}
/** an open, unassigned task of the shop (its received copy): planted through the shop's own binding */
async function task(s) {
  const chit_id = crypto.randomUUID();
  await withEntity(s.id, async (db) => {
    await db.query(`INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role) VALUES ($1, $2, $2, $3, $4, 'received', 'Act')`, [chit_id, s.id, s.bridgeId, s.name]);
    await db.query(`INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, 'delivered', 'received')`, [chit_id, s.id]);
  });
  return chit_id;
}
const holders = (s, chit_id) => withEntity(s.id, async (db) => (await db.query(`SELECT assigned_to_actor_id FROM chit_status WHERE chit_id = $1 AND entity_id = $2`, [chit_id, s.id])).rows.map((r) => r.assigned_to_actor_id).filter(Boolean));
const countOf = (s, id) => withEntity(s.id, async (db) => (await db.query(`SELECT current_task_count n FROM identities WHERE identity_id = $1`, [id])).rows[0].n);

(async () => {
  const S = await shop();
  const X = await person(S, 'x'), Y = await person(S, 'y');
  await withEntity(S.id, (db) => db.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_max_tasks) VALUES ($1, 'both', 'off', 10) ON CONFLICT (entity_id) DO UPDATE SET assignment_model = 'both', auto_assign_mode = 'off', default_max_tasks = 10`, [S.id]));

  console.log('1 single door: X and Y pull T1 together');
  const t1 = await task(S);
  const one = await Promise.all([call(X.token, 'PUT', '/api/actors/assign/' + t1, { action: 'pull' }), call(Y.token, 'PUT', '/api/actors/assign/' + t1, { action: 'pull' })]);
  const won = one.filter((r) => r.status === 200), lost = one.filter((r) => r.status === 409);
  ok('exactly one 200 and one 409', won.length === 1 && lost.length === 1, JSON.stringify(one.map((r) => [r.status, r.body && r.body.code])));
  ok('the loser is told with the registered code', lost.length === 1 && lost[0].body && lost[0].body.code === 'ALREADY_ASSIGNED', JSON.stringify(lost[0] && lost[0].body));
  ok('T1 has ONE holder', (await holders(S, t1)).length === 1);
  ok('the two counts add to 1', (await countOf(S, X.id)) + (await countOf(S, Y.id)) === 1, (await countOf(S, X.id)) + ',' + (await countOf(S, Y.id)));

  console.log('2 bulk door: X and Y take T2 together');
  const t2 = await task(S);
  const two = await Promise.all([X, Y].map((p) => call(p.token, 'POST', '/api/chits/assign-bulk', { chit_ids: [t2], target_actor_id: p.id })));
  const assignedTotal = two.reduce((sum, r) => sum + ((r.body && r.body.assigned) || 0), 0);
  ok('assigned totals 1 across the two answers', assignedTotal === 1, JSON.stringify(two.map((r) => [r.status, r.body])));
  ok('T2 has ONE holder', (await holders(S, t2)).length === 1);
  ok('the two counts add to 2 in all (T1 and T2, one each way)', (await countOf(S, X.id)) + (await countOf(S, Y.id)) === 2, (await countOf(S, X.id)) + ',' + (await countOf(S, Y.id)));

  console.log('3 one seat, ten simultaneous pulls');
  const t3 = await task(S);
  const before = await countOf(S, X.id);
  const many = await Promise.all(Array.from({ length: 10 }, () => call(X.token, 'PUT', '/api/actors/assign/' + t3, { action: 'pull' })));
  ok('exactly one 200 and nine 409', many.filter((r) => r.status === 200).length === 1 && many.filter((r) => r.status === 409).length === 9, JSON.stringify(many.map((r) => r.status)));
  ok('X\'s count grew by 1 only', (await countOf(S, X.id)) === before + 1, String(await countOf(S, X.id)) + ' from ' + before);

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
