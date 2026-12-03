'use strict';
/**
 * tests/job-lists.realstack.cjs - H-h1-008 PR1b (3 Dec 2026): the LISTS leave out a client job another person holds, on a REAL server and a REAL Postgres (RLS on, as cb_app), a throwaway database only.
 * HAND-COMPUTED (firm P: owner, manager M, staff A and B (editors); clients C0 C1 C2 with jobs; switch client_access = 'assigned'; M gives C0 to A, C1 to B, C2 stays in the pool):
 *   1 B's lists    GET /api/chits/sent and GET /api/work/list (every view) show C1's job (mine) and C2's (the pool) and NOT C0's (A holds it); the total of /sent is 2 of the 3 jobs.
 *   2 A's lists    show C0 and C2, not C1.
 *   3 skips        the owner and the manager M see all three.
 *   4 hand-off     M gives C0 to B: A's /sent no longer shows C0, B's does.
 *   5 switch all   under client_access = 'all' B sees all three again.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@127.0.0.1:55421/cb_x JWT_SECRET=... node tests/job-lists.realstack.cjs --base http://127.0.0.1:3611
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
const RUN = 'jl' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'JL ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { id: identity.identity_id, bridgeId, name: identity.display_name, node: await networkService.nodeOf(identity.identity_id, { ensure: true }), token: tokenFor({ identity_id: identity.identity_id, identity_type: 'entity', bridge_id: bridgeId, display_name: identity.display_name }) };
}
async function person(firm, tag, hat) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat, max_tasks) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, true, $5, 100) RETURNING identity_id, display_name`, [firm.bridgeId + tag, 'Staff ' + tag + ' ' + RUN, firm.id, (firm.bridgeId + tag).toLowerCase(), hat]);
  return { id: row.identity_id, token: tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: firm.bridgeId, display_name: row.display_name, parent_entity_id: firm.id }) };
}
async function call(token, method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* no body */ }
  return { status: res.status, body: json, text };
}
const link = async (parent, child) => { const asked = await networkService.requestConnect({ parentId: parent.node.id, childId: child.node.id }, parent.node); await networkService.approve({ edgeId: asked.id }, child.node); };
const grantAdviser = (client, firm) => withEntity(client.id, (db) => db.query(`INSERT INTO books_access_grant (grantor_entity, grantee_entity, preset, can_see_costs, purpose, granted_by, expires_at) VALUES ($1, $2, 'adviser', false, 'job-lists test', $1, now() + interval '1 year')`, [client.id, firm.id]));
const jobOf = (firm, client) => withEntity(firm.id, async (db) => (await db.query(`SELECT cs.chit_id FROM chit_status cs JOIN chit_header ch ON ch.chit_id = cs.chit_id AND ch.entity_id = cs.entity_id WHERE cs.entity_id = $1 AND cs.direction = 'sent' AND ch.business_json ->> 'client_ref' = $2`, [firm.id, 'job:client:adviser:' + client.id + ':standing'])).rows[0].chit_id);
const give = (token, client, who) => call(token, 'POST', '/api/chits/assign-bulk', { plug: 'client', role: 'adviser', subject_ids: [client.id], target_actor_id: who ? who.id : null });
const VIEWS = ['orders_in', 'orders_out', 'tasks_in', 'tasks_out', 'all'];

(async () => {
  const P = await business('p');
  const C = [];
  for (let n = 0; n < 3; n++) { const c = await business('c' + n); await link(P, c); await grantAdviser(c, P); C.push(c); }
  const A = await person(P, 'a', 'act'), B = await person(P, 'b', 'act'), M = await person(P, 'm', 'manager');
  await withEntity(P.id, (db) => db.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_max_tasks) VALUES ($1, 'both', 'off', 100) ON CONFLICT (entity_id) DO UPDATE SET auto_assign_mode = 'off'`, [P.id]));
  const switchTo = (value) => withEntity(P.id, (db) => db.query(`UPDATE entity_actor_settings SET client_access = $2 WHERE entity_id = $1`, [P.id, value]));
  const opened = await call(P.token, 'POST', '/api/chits/jobs/open', { plug: 'client', role: 'adviser', period: 'standing', subject_ids: C.map((c) => c.id) });
  ok('setup: three jobs opened', opened.status === 200 && opened.body.opened === 3, JSON.stringify(opened.body));
  const [j0, j1, j2] = [await jobOf(P, C[0]), await jobOf(P, C[1]), await jobOf(P, C[2])];
  ok('setup: M gives C0 to A and C1 to B', (await give(M.token, C[0], A)).body.assigned === 1 && (await give(M.token, C[1], B)).body.assigned === 1);
  await switchTo('assigned');
  const sentOf = async (token) => { const r = await call(token, 'GET', '/api/chits/sent?limit=100'); return { status: r.status, ids: ((r.body && r.body.chits) || []).map((c) => c.chit_id), total: r.body && r.body.total }; };
  const workText = async (token) => { let all = ''; for (const view of VIEWS) all += (await call(token, 'GET', '/api/work/list?view=' + view + '&limit=100')).text; return all; };

  console.log('1 B\'s lists');
  const b = await sentOf(B.token), bWork = await workText(B.token);
  ok('B /sent: 200, shows C1 (mine) and C2 (pool), not C0 (A holds it)', b.status === 200 && b.ids.includes(j1) && b.ids.includes(j2) && !b.ids.includes(j0), JSON.stringify(b));
  ok('B /sent total counts what it shows: 2 jobs', b.total === b.ids.length, JSON.stringify(b));
  ok('B /work/list (every view) does not carry C0\'s job', !bWork.includes(j0), 'found ' + j0);

  console.log('2 A\'s lists');
  const a = await sentOf(A.token);
  ok('A /sent shows C0 and C2, not C1', a.ids.includes(j0) && a.ids.includes(j2) && !a.ids.includes(j1), JSON.stringify(a));

  console.log('3 skips');
  for (const [who, token] of [['owner', P.token], ['manager', M.token]]) {
    const r = await sentOf(token);
    ok(who + ' /sent shows all three', r.ids.includes(j0) && r.ids.includes(j1) && r.ids.includes(j2), JSON.stringify(r));
  }

  console.log('3b the other list doors (cb-security: a real request per door)');
  const unreadOf = async (token) => ((await call(token, 'GET', '/api/chits/unread')).body || {}).unread || [];
  const bUnread = await unreadOf(B.token), aUnread = await unreadOf(A.token);
  ok('GET /api/chits/unread: B does not see the job A holds, A does', !bUnread.includes(j0) && aUnread.includes(j0), JSON.stringify([bUnread.length, aUnread.length]));
  const bell = async (token) => (await call(token, 'GET', '/api/notifications?limit=100')).text;
  ok('GET /api/notifications: the held client job is no news to B (the feed), while the owner still hears it', !(await bell(B.token)).includes(j0) && (await bell(P.token)).includes(j0) , 'B or the owner feed differs');
  ok('GET /api/notifications?count=1: B\'s badge is a number, not an error', (await call(B.token, 'GET', '/api/notifications?count=1')).status === 200);

  console.log('4 hand-off');
  ok('M gives C0 to B', (await give(M.token, C[0], B)).body.assigned === 1);
  ok('A\'s /sent no longer shows C0, B\'s does', !(await sentOf(A.token)).ids.includes(j0) && (await sentOf(B.token)).ids.includes(j0));

  console.log('5 switch all');
  await switchTo('all');
  const all = await sentOf(B.token);
  ok('under `all` B sees all three again', all.ids.includes(j0) && all.ids.includes(j1) && all.ids.includes(j2), JSON.stringify(all));

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
