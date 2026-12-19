'use strict';
/**
 * tests/job-read-doors.realstack.cjs - H-h1-008 (3 Dec 2026): a staff seat reads no client job another person holds, at any by-id read door, on a REAL server and a REAL Postgres (RLS on, as cb_app), a throwaway database only.
 * HAND-COMPUTED (firm P: owner, manager M, staff A and B (editors), clients C0 C1 C2 with jobs opened; switch client_access = 'assigned'):
 *   setup   M gives C0's job to A and C1's job to B; C2's job nobody holds (the pool).
 *   1 held by another  B reads C0's job chit (A holds it) through GET /api/chits/:id, GET /api/chits/:id/messages, GET /api/work/:id: 404 each, and each 404 is BYTE-IDENTICAL to the answer for an id that names no chit (request id masked).
 *   2 mine             A reads C0's job through GET /api/chits/:id and /messages: 200.
 *   3 the pool         B reads C2's job (nobody holds it) through GET /api/chits/:id: 200 (the unassigned pool stays readable by firm staff, the owner).
 *   4 skips            the owner and the manager M read C0's job: 200.
 *   5 hand-off         M gives C0 to B: A now reads it 404, B 200 (the same moment the books close to A).
 *   6 switch all       switch client_access = 'all': A reads C1's job (B holds it): 200 (the rule only speaks under `assigned`).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@127.0.0.1:55421/cb_x JWT_SECRET=... node tests/job-read-doors.realstack.cjs --base http://127.0.0.1:3611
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
const networkService = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'jr' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'JR ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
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
  return { status: res.status, body: json, same: res.status + ' ' + text.replace(/"request_id":"[^"]*"/g, '"request_id":null').replace(/"instance":"[^"]*"/g, '"instance":null') };
}
const link = async (parent, child) => { const asked = await networkService.requestConnect({ parentId: parent.node.id, childId: child.node.id }, parent.node); await networkService.approve({ edgeId: asked.id }, child.node); };
const grantAdviser = (client, firm) => withEntity(client.id, (db) => db.query(`INSERT INTO books_access_grant (grantor_entity, grantee_entity, preset, can_see_costs, purpose, granted_by, expires_at) VALUES ($1, $2, 'adviser', false, 'job-read-doors test', $1, now() + interval '1 year')`, [client.id, firm.id]));
const jobOf = (firm, client) => withEntity(firm.id, async (db) => (await db.query(`SELECT cs.chit_id FROM chit_status cs JOIN chit_header ch ON ch.chit_id = cs.chit_id AND ch.entity_id = cs.entity_id WHERE cs.entity_id = $1 AND cs.direction = 'sent' AND ch.business_json ->> 'client_ref' = $2`, [firm.id, 'job:client:adviser:' + client.id + ':standing'])).rows[0].chit_id);
const give = (firm, token, client, who) => call(token, 'POST', '/api/chits/assign-bulk', { plug: 'client', role: 'adviser', subject_ids: [client.id], target_actor_id: who ? who.id : null });
const UNKNOWN = '99999999-9999-4999-8999-999999999999';
/* The assign door answers INSIDE its transaction (routes/actors.js withEntity -> res.json, then COMMIT): a client that reads the 200 and at once sends the next request can beat the COMMIT (CI run 47203947776, 5b, once in many runs). So after every hand-over the test waits for the COMMITTED holder (chit_status), a state wait with a 5 s ceiling, never a sleep; the product's guard is not what it waits on. */
const heldBy = async (firm, chit, actor) => { for (let n = 0; n < 200; n++) { const got = await withEntity(firm.id, async (db) => (await db.query(`SELECT assigned_to_actor_id FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND direction = 'sent'`, [chit, firm.id])).rows[0]); if (got && String(got.assigned_to_actor_id || '') === String(actor ? actor.id : '')) return true; await new Promise((done) => setTimeout(done, 25)); } return false; };

(async () => {
  const P = await business('p');
  const C = [];
  for (let n = 0; n < 3; n++) { const c = await business('c' + n); await link(P, c); await grantAdviser(c, P); C.push(c); }
  const A = await person(P, 'a', 'act'), B = await person(P, 'b', 'act'), M = await person(P, 'm', 'manager');
  await withEntity(P.id, (db) => db.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_max_tasks) VALUES ($1, 'both', 'off', 100) ON CONFLICT (entity_id) DO UPDATE SET auto_assign_mode = 'off'`, [P.id]));
  const switchTo = (value) => withEntity(P.id, (db) => db.query(`UPDATE entity_actor_settings SET client_access = $2 WHERE entity_id = $1`, [P.id, value]));
  const opened = await call(P.token, 'POST', '/api/chits/jobs/open', { plug: 'client', role: 'adviser', period: 'standing', subject_ids: C.map((c) => c.id) });
  ok('setup: three jobs opened', opened.status === 200 && opened.body.opened === 3, JSON.stringify(opened));
  const [j0, j1, j2] = [await jobOf(P, C[0]), await jobOf(P, C[1]), await jobOf(P, C[2])];
  ok('setup: M gives C0 to A and C1 to B', (await give(P, M.token, C[0], A)).body.assigned === 1 && (await give(P, M.token, C[1], B)).body.assigned === 1);
  await switchTo('assigned');

  console.log('1 held by another: three doors');
  const doors = [['GET /api/chits/:id', (id) => '/api/chits/' + id], ['GET /api/chits/:id/messages', (id) => '/api/chits/' + id + '/messages'], ['GET /api/work/:id', (id) => '/api/work/' + id]];
  for (const [name, route] of doors) {
    const held = await call(B.token, 'GET', route(j0)), none = await call(B.token, 'GET', route(UNKNOWN));
    ok(name + ': B reading A\'s client job is 404', held.status === 404, held.same);
    ok(name + ': that 404 is byte-identical to an unknown id\'s', held.same === none.same, held.same + ' <> ' + none.same);
  }

  console.log('1b every form of the same id (cb-security: each was a bypass)');
  const noneAt = (await call(B.token, 'GET', '/api/chits/' + UNKNOWN)).same;
  const formsOf = { 'percent-encoded digit': '%31' + j0.slice(1), 'percent-encoded hyphens': j0.replace(/-/g, '%2D'), '32 hex, no hyphens': j0.replace(/-/g, ''), 'braces': '{' + j0 + '}', 'braces percent-encoded': '%7B' + j0 + '%7D', 'upper case': j0.toUpperCase() };
  for (const [name, form] of Object.entries(formsOf)) {
    const via = await call(B.token, 'GET', '/api/chits/' + form);
    ok(name + ': B reading A\'s client job by that form is 404, byte-identical to an unknown id\'s', via.status === 404 && via.same === noneAt, via.same + ' <> ' + noneAt);
  }
  const viaInvoice = await call(B.token, 'GET', '/api/invoice/' + j0), noneInvoice = await call(B.token, 'GET', '/api/invoice/' + UNKNOWN);
  ok('GET /api/invoice/:id (the B2B voucher read) is a door too: the held client job answers as an unknown id', viaInvoice.same === noneInvoice.same, viaInvoice.same + ' <> ' + noneInvoice.same);

  console.log('2 mine, 3 the pool, 4 skips');
  ok('A reads his own client job: GET /api/chits/:id 200', (await call(A.token, 'GET', '/api/chits/' + j0)).status === 200);
  ok('A reads his own client job: messages 200', (await call(A.token, 'GET', '/api/chits/' + j0 + '/messages')).status === 200);
  ok('B reads the pool client job nobody holds: 200', (await call(B.token, 'GET', '/api/chits/' + j2)).status === 200);
  ok('the owner reads C0\'s job: 200', (await call(P.token, 'GET', '/api/chits/' + j0)).status === 200);
  ok('the manager reads C0\'s job: 200', (await call(M.token, 'GET', '/api/chits/' + j0)).status === 200);

  console.log('5 hand-off');
  ok('M gives C0 to B', (await give(P, M.token, C[0], B)).body.assigned === 1);
  ok('committed: B holds it', await heldBy(P, j0, B));
  ok('A (handed off) now reads it: 404', (await call(A.token, 'GET', '/api/chits/' + j0)).status === 404);
  ok('B reads it: 200', (await call(B.token, 'GET', '/api/chits/' + j0)).status === 200);

  console.log('5b writes (PR1c): a seat acts on no client job another person holds');
  const unknownWrite = await call(A.token, 'POST', '/api/chits/' + UNKNOWN + '/unread');
  const heldWrite = await call(A.token, 'POST', '/api/chits/' + j0 + '/unread');
  ok('A marks unread the job B holds: 404, byte-identical to an unknown id\'s', heldWrite.status === 404 && heldWrite.same === unknownWrite.same, heldWrite.same + ' <> ' + unknownWrite.same);
  ok('B (the holder) marks it unread: not 404 (the holder\'s own writes pass)', (await call(B.token, 'POST', '/api/chits/' + j0 + '/unread')).status !== 404);
  ok('the manager writes on it: not 404', (await call(M.token, 'POST', '/api/chits/' + j0 + '/unread')).status !== 404);
  /* the chit in the BODY (cb-security): an attachment filed under a held client job answers as under an unknown chit */
  const fileUnder = (token, id) => call(token, 'POST', '/api/attachments', { chit_id: id, name: 'note.txt', mime: 'text/plain', data_base64: Buffer.from('hello ' + RUN).toString('base64') });
  const attachHeld = await fileUnder(A.token, j0), attachNone = await fileUnder(A.token, UNKNOWN);
  ok('POST /api/attachments under the job B holds, by A: answers exactly as under an unknown chit', attachHeld.same === attachNone.same && attachHeld.status !== 200, attachHeld.same + ' <> ' + attachNone.same);
  ok('POST /api/attachments under it by B (the holder): not the unknown-chit answer', (await fileUnder(B.token, j0)).same !== attachNone.same);
  const pullHeld = await call(A.token, 'PUT', '/api/actors/assign/' + j0, { action: 'pull' });
  ok('A pulling the held client keeps its OWN refusal (the assign doors are outside the guard): 409 ALREADY_ASSIGNED with its words, not the guard\'s 404', pullHeld.status === 409 && pullHeld.body && pullHeld.body.code === 'ALREADY_ASSIGNED', pullHeld.same);
  const handBack = await call(B.token, 'PUT', '/api/actors/assign/' + j0, { action: 'return' });
  ok('the HOLDER\'s own hand-over (return to the pool) still works: 200', handBack.status === 200, handBack.same);
  ok('committed: the pool holds it again', await heldBy(P, j0, null));
  ok('and then A writes on the pooled client: not 404', (await call(A.token, 'POST', '/api/chits/' + j0 + '/unread')).status !== 404);
  /* the real order (cb-security): A holds, A hands to the pool, B writes */
  const aTakes = await call(A.token, 'PUT', '/api/actors/assign/' + j0, { action: 'pull' });
  ok('A picks the pooled client up: 200 (A holds it now)', aTakes.status === 200, aTakes.same);
  ok('committed: A holds it', await heldBy(P, j0, A));
  const bWhileAHolds = await call(B.token, 'POST', '/api/chits/' + j0 + '/unread');
  ok('B writes while A holds it: 404, byte-identical to an unknown id\'s', bWhileAHolds.status === 404 && bWhileAHolds.same === unknownWrite.same, bWhileAHolds.same);
  ok('A hands it back to the pool: 200', (await call(A.token, 'PUT', '/api/actors/assign/' + j0, { action: 'return' })).status === 200);
  ok('committed: the pool holds it again', await heldBy(P, j0, null));
  ok('B writes on the pooled client: not 404', (await call(B.token, 'POST', '/api/chits/' + j0 + '/unread')).status !== 404);

  console.log('6 switch all');
  await switchTo('all');
  ok('under `all` A reads C1\'s job (B holds it): 200', (await call(A.token, 'GET', '/api/chits/' + j1)).status === 200);

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
