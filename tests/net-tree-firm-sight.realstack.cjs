'use strict';
/**
 * tests/net-tree-firm-sight.realstack.cjs — an auditor firm A over a client B that is itself a NETWORK (members, and members of members), on a REAL Postgres as cb_app (RLS on), through the real routes.
 *
 * OWNS      the proof that a firm sees the books of exactly the shops that consented to IT, however the client network is shaped: connecting B gives A no sight of B's members (the agency edge is not the tree, the grant is
 *           per shop and never inherited); the firm's lists (the client list, the store list) name only its own clients; the tree routes answer another network's node as one that does not exist (404); a stranger shop and an
 *           unknown id get the SAME answer (no existence oracle); ending a consent ends the sight on the next request and touches no other shop; a network member's own tree view (the "list from the top") is unchanged.
 * HAND-COMPUTED  tree  B > {C, D, E};  C > {C1, C2};  C1 > {Z};  D > {D1}   (depth: B 1, C 2, C1 3, Z 4).  Firm A is on NO tree. A is connected (agency edge accepted + auditor grant given) to B, C and C1 ONLY.
 *   shop  expected for A      books (X-Books-For)        client list   store list   subtree route
 *   B     books + name        200                         yes           yes          404 (another network's node)
 *   C     books + name        200                         yes           yes          404
 *   C1    books + name        200 (depth 3)               yes           yes          404
 *   D E C2 D1 Z   nothing     403 BOOKS_GRANT_NONE        no            no           404
 *   a stranger shop and a random uuid: the same 403 as D (no oracle), the same 404 on the subtree route.
 *   C revokes its grant: C 403 BOOKS_GRANT_ENDED at once, B and C1 still 200, client list {B, C1}. C gives again: 200. C ends the connection: C 403 BOOKS_GRANT_NOT_LIVE, store list loses C, B and C1 still 200.
 *   Control: C (a member) lists the whole network {B, C, D, E, C1, C2, D1, Z} and not A; B lists its members and not A.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/net-tree-firm-sight.realstack.cjs   (a SIT box's throwaway database only, via toolset/sit-realstack.sh; the guard below refuses anything else)
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'net_tree_firm_sight_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
fakeAuth.forgetKey = () => {};
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'nt' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];
const TAGS = ['b', 'c', 'd', 'e', 'c1', 'c2', 'd1', 'z', 'x'];

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, catalogue_visibility) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3, 'network') RETURNING identity_id, display_name`,
    [bridgeId, 'NETTREE ' + tag.toUpperCase() + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
/** the child asks the parent's tree (governance): the parent approves; approving moves the child's whole subtree under the parent (NET-93) */
async function underTree(parent, child) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: child.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, child.node);
}
/** the firm asks (agency), the shop accepts: the edge. The consent to READ is the shop's own grant (grantTo). */
async function firmEdge(firm, shop) {
  const asked = await net.requestConnect({ parentId: firm.node.id, childId: shop.node.id, type: 'agency' }, firm.node);
  await net.approve({ edgeId: asked.id }, shop.node);
  return asked.id;
}
let base = '';
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'nt-' + crypto.randomUUID() };
  if (o.member) headers['x-books-for'] = o.member;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const grantTo = (firm, shop) => call(ownerOf(shop), 'POST', '/api/books-grants', { body: { grantee: firm.id, preset: 'auditor', purpose: 'audit', consent: true } });
const readBooks = (firm, shop) => call(ownerOf(firm), 'GET', '/api/books/trial-balance', { member: typeof shop === 'string' ? shop : shop.id });
const code = (r) => (r.body && r.body.code) || null;
const sameAnswer = (first, second) => first.status === second.status && code(first) === code(second);
const listOf = async (who) => ((await call(ownerOf(who), 'GET', '/api/network-design/stores')).body.stores || []).map((s) => s.entity_id).sort();
const clientsOf = async (firm) => ((await call(ownerOf(firm), 'GET', '/api/books-grants/practice')).body.clients || []).map((c) => c.entity_id).sort();
const ids = (...shops) => shops.map((s) => s.id).sort();
async function ledgerOn(M) {
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} });
  if (on.status !== 200) throw new Error('ledger of ' + M.tag + ' did not turn on: ' + JSON.stringify(on));
}

async function build() {
  const A = await business('a');
  const S = {};
  for (const tag of TAGS) S[tag] = await business(tag);
  for (const [parent, child] of [['c1', 'z'], ['c', 'c1'], ['c', 'c2'], ['d', 'd1'], ['b', 'c'], ['b', 'd'], ['b', 'e']]) await underTree(S[parent], S[child]);
  for (const tag of TAGS) await ledgerOn(S[tag]);
  for (const tag of ['b', 'c', 'c1']) { S[tag].edge = await firmEdge(A, S[tag]); const given = await grantTo(A, S[tag]); S[tag].grant = given.body && given.body.grant_id; if (given.status !== 201) throw new Error('grant ' + tag + ': ' + JSON.stringify(given)); }
  return { A, S };
}

async function treeShape(S) {
  const depth = async (shop) => (await query('SELECT nlevel(path) AS n FROM cb_entity WHERE id = $1', [shop.node.id])).rows[0].n;
  ok('0 the tree is built as drawn: B 1, C 2, C1 3, Z 4, D1 3', (await depth(S.b)) === 1 && (await depth(S.c)) === 2 && (await depth(S.c1)) === 3 && (await depth(S.z)) === 4 && (await depth(S.d1)) === 3);
}

async function controls(A, S) {
  const whole = ids(S.b, S.c, S.d, S.e, S.c1, S.c2, S.d1, S.z);
  const fromC = await listOf(S.c), fromB = await listOf(S.b);
  ok('1 control: a member (C) lists the whole network from the top and not the firm', whole.every((id) => fromC.includes(id)) && !fromC.includes(A.id), fromC.join(','));
  ok('1 control: the network (B) lists its members and not the firm', whole.every((id) => fromB.includes(id)) && !fromB.includes(A.id), fromB.join(','));
}

async function sight(A, S) {
  const yes = [S.b, S.c, S.c1], no = [S.d, S.e, S.c2, S.d1, S.z];
  for (const shop of yes) { const r = await readBooks(A, shop); ok('2 A reads the books of ' + shop.tag.toUpperCase() + ' (it consented)', r.status === 200, JSON.stringify(r).slice(0, 300)); }
  const stranger = await business('s');
  const unknown = await readBooks(A, crypto.randomUUID());
  for (const shop of no.concat([stranger])) {
    const r = await readBooks(A, shop);
    ok('3 A is refused the books of ' + shop.tag.toUpperCase() + ': 403 BOOKS_GRANT_NONE, no figures in the answer', r.status === 403 && code(r) === 'BOOKS_GRANT_NONE' && !JSON.stringify(r.body).includes('"accounts"') && !JSON.stringify(r.body).includes('"rows"'), JSON.stringify(r).slice(0, 300));
    ok('3 the refusal for ' + shop.tag.toUpperCase() + ' is the same as for a random id (no way to tell a real shop from none)', sameAnswer(r, unknown) && JSON.stringify(r.body && r.body.detail) === JSON.stringify(unknown.body && unknown.body.detail), JSON.stringify([r, unknown]).slice(0, 400));
  }
  ok('4 the firm\'s client list is exactly {B, C, C1}', JSON.stringify(await clientsOf(A)) === JSON.stringify(ids(S.b, S.c, S.c1)), (await clientsOf(A)).join(','));
  const list = await listOf(A);
  ok('5 the firm\'s store list holds B, C, C1 and none of D, E, C2, D1, Z', [S.b, S.c, S.c1].every((s) => list.includes(s.id)) && no.every((s) => !list.includes(s.id)), list.join(','));
  return { stranger, unknown };
}

async function treeAndNames(A, S, stranger) {
  const subtree = (shop) => call(ownerOf(A), 'GET', '/api/network/entities/' + (typeof shop === 'string' ? shop : shop.node.id) + '/subtree');
  const gone = await subtree(crypto.randomUUID());
  for (const shop of [S.b, S.c, S.c1, S.d, S.e, S.c2, S.d1, S.z, stranger]) {
    const r = await subtree(shop);
    ok('6 the tree route for ' + shop.tag.toUpperCase() + ' answers A 404 NOT_FOUND, as for an unknown id: no tree and no names through a connection', r.status === 404 && sameAnswer(r, gone), JSON.stringify(r).slice(0, 300));
  }
  const place = await call(ownerOf(A), 'GET', '/api/network/place?bridgeId=' + S.d.bridgeId);
  /* the made-up bridge ids of this test are not minted ids, so lookup answers found:false here; the tree itself is read by net.subtree, the call the 404 rows above pin */
  ok('6 the place route for a shop of another network gives A no tree (no nodes, no names)', [200, 404].includes(place.status) && !(place.body && place.body.nodes) && !JSON.stringify(place.body).includes(S.d.name), JSON.stringify(place).slice(0, 300));
  const mine = await call(ownerOf(A), 'GET', '/api/network/entities/' + A.node.id + '/connections');
  const edgeNames = (mine.body || []).map((e) => e.child_name + '|' + e.parent_name).join(' ');
  ok('7 the firm\'s own connections are the three it holds (B, C, C1), named', mine.status === 200 && mine.body.length === 3 && [S.b, S.c, S.c1].every((s) => edgeNames.includes(s.name)), JSON.stringify(mine).slice(0, 400));
  const seen = JSON.stringify([await call(ownerOf(A), 'GET', '/api/network-design/stores'), await call(ownerOf(A), 'GET', '/api/books-grants/practice'), mine, gone, place]);
  ok('7 nothing A is told names D, E, C2, D1 or Z', [S.d, S.e, S.c2, S.d1, S.z].every((s) => !seen.includes(s.name) && !seen.includes(s.bridgeId)), 'a name of a non-client is in an answer');
}

async function consentEnds(A, S) {
  const revoked = await call(ownerOf(S.c), 'POST', '/api/books-grants/' + S.c.grant + '/revoke');
  ok('8 C revokes its grant', revoked.status === 200, JSON.stringify(revoked).slice(0, 300));
  const cNow = await readBooks(A, S.c);
  ok('8 at once: A reading C is 403 BOOKS_GRANT_ENDED', cNow.status === 403 && code(cNow) === 'BOOKS_GRANT_ENDED', JSON.stringify(cNow).slice(0, 300));
  ok('8 B and C1 are untouched (the sight is per shop, never inherited up or down)', (await readBooks(A, S.b)).status === 200 && (await readBooks(A, S.c1)).status === 200);
  ok('8 the client list drops C: {B, C1}', JSON.stringify(await clientsOf(A)) === JSON.stringify(ids(S.b, S.c1)), (await clientsOf(A)).join(','));
  const again = await grantTo(A, S.c);
  ok('9 C gives a new grant: A reads C again', again.status === 201 && (await readBooks(A, S.c)).status === 200, JSON.stringify(again).slice(0, 300));
  const ended = await call(ownerOf(S.c), 'POST', '/api/network/connections/' + S.c.edge + '/disconnect', { body: {} });
  ok('9 C ends the connection to the firm', ended.status === 200, JSON.stringify(ended).slice(0, 300));
  const cEdge = await readBooks(A, S.c);
  ok('9 at once: A reading C is 403 BOOKS_GRANT_NOT_LIVE (the live grant does not outlive the edge)', cEdge.status === 403 && code(cEdge) === 'BOOKS_GRANT_NOT_LIVE', JSON.stringify(cEdge).slice(0, 300));
  const list = await listOf(A);
  ok('9 the store list drops C, keeps B and C1; B and C1 still read', !list.includes(S.c.id) && list.includes(S.b.id) && list.includes(S.c1.id) && (await readBooks(A, S.b)).status === 200 && (await readBooks(A, S.c1)).status === 200, list.join(','));
  const bOff = await call(ownerOf(S.b), 'POST', '/api/books-grants/' + S.b.grant + '/revoke');
  ok('10 the NETWORK B revokes its own grant: A loses B and keeps C1 (a member\'s consent is its own, not the network\'s)', bOff.status === 200 && (await readBooks(A, S.b)).status === 403 && (await readBooks(A, S.c1)).status === 200, JSON.stringify(bOff).slice(0, 200));
}

async function cleanup() {
  const nodes = (await query('SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])', [made])).rows.map((x) => x.id);
  await query('DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])', [nodes]);
  await query('DELETE FROM cb_entity WHERE id = ANY($1::uuid[])', [nodes]);
}
async function main() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.id = 'req-test'; next(); });
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/network-design', require(path.join(API, 'routes', 'network-design.js')));
  app.use('/api/network', require(path.join(API, 'src', 'routes', 'network.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    console.log('\n── net-tree-firm-sight, real Postgres · run ' + RUN + ' ──');
    const { A, S } = await build();
    await treeShape(S);
    await controls(A, S);
    const { stranger } = await sight(A, S);
    await treeAndNames(A, S, stranger);
    await consentEnds(A, S);
  } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { server.close(); await cleanup().catch((e) => console.log('  note  throwaway rows stay: ' + e.message)); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
