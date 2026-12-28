'use strict';
/**
 * tests/net-131-client-access.realstack.cjs — NET-131: a firm asks an existing business for access and the owner's one yes connects and gives it. The real network and books-grant routers and their limiters on a REAL Postgres
 * as cb_app (identity row security off, as in production, until part 9 switches it on). Only the sign-in is a stand-in (a header names who calls); a second, owner connection plants the businesses and reads what was written.
 *   1 before b983: an ask with access answers in words, the old ask works.   2 who may ask, and with what.   3 what each end is shown before the yes.
 *   4 who may not say yes.   5 one yes: connected and exactly that access, all or nothing.   6 take back, No, Close.   7 the old Accept button, old asks.   8 wrong names are counted.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 CB_OWNER_DB_URL=postgres://postgres:postgres@localhost:5432/cb_s41 node tests/net-131-client-access.realstack.cjs
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ownerUrl = process.env.CB_OWNER_DB_URL || process.env.DATABASE_URL_OWNER || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
const ownerParts = /^postgres(?:ql)?:\/\/[^@]*@([^:/]+)/.exec(ownerUrl);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2]) || !ownerParts || !ALLOWED_HOSTS.test(ownerParts[1])) {
  console.error('REFUSED: needs DATABASE_URL as cb_app and CB_OWNER_DB_URL, both on localhost, the compose db or a SIT host (a throwaway database)');
  process.exit(3);
}
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'net131_test_secret_at_least_32_chars_padding';
process.env.CONNECTION_UNKNOWN_RATE_LIMIT_MAX = '3';
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Client } = require('pg');
const API = path.join(__dirname, '..');
const lib = (name) => require(path.join(API, 'lib', name));
/* the sign-in stand-in goes in BEFORE the modules that load middleware/auth */
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const fakeAuth = (req, res, next) => {
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (req.headers['x-test-key']) req.api_key = { id: 'test' };
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const { withEntity } = require(path.join(API, 'db'));
const net = require(path.join(API, 'src', 'services', 'network'));
const grants = lib('books-grant');

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + String(JSON.stringify(info)).slice(0, 700))); } };
const RUN = 'a131' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const owner = new Client({ connectionString: ownerUrl });
const own = async (sql, params) => (await owner.query(sql, params)).rows;
let base = '';

async function call(who, method, route, body, headers) {
  const res = await fetch(base + route, { method, headers: Object.assign({ 'content-type': 'application/json' }, { 'x-test-as': JSON.stringify(who) }, headers), body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json || {}, code: (json && json.code) || null };
}
const is = (r, status, code) => r.status === status && (!code || r.code === code);

let seq = 0;
/** a business with its node, planted by the owner; a firm declares a practice (the one firm rule) */
async function shop(tag, firm = false) {
  const bridgeId = 'CB' + RUN + tag + (seq++);
  const userId = bridgeId.toLowerCase();
  const name = 'A131 ' + tag + ' ' + seq + ' ' + RUN;
  const [identity] = await own(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, email, status) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3, $4, 'active') RETURNING identity_id`,
    [bridgeId, name, userId, userId + '@test.chitbridge']);
  const id = identity.identity_id;
  await withEntity(id, (h) => net.nodeOf(id, { ensure: true }, h));
  if (firm) await withEntity(id, (h) => h.query(`INSERT INTO entity_governance (entity_id, constitution_key, installation_key, setup_source) VALUES ($1, 'practice', 'platform-0', '{}'::jsonb)`, [id]));
  const [node] = await own('SELECT id FROM cb_entity WHERE bridge_id = $1', [bridgeId]);
  return { id, bridgeId, userId, name, node: node.id, who: { identity_id: id, identity_type: 'entity', parent_entity_id: null, bridge_id: bridgeId } };
}

const ask = (firm, client, access, extra) => call(firm.who, 'POST', '/api/network/connections', Object.assign({ childHandle: client.userId, type: 'agency' }, access ? { access } : {}, extra));
const asksOf = async (who) => (await call(who.who || who, 'GET', '/api/network/asks')).body;
const answer = (who, edgeId, verb) => call(who.who || who, 'POST', '/api/network/connections/' + edgeId + '/' + verb, {});
/** the owner's Give access page pressed as it was filled from the ask */
const yesBody = (seen) => Object.assign({ ask_id: seen.edge_id, grantee: seen.grantee, preset: seen.access.preset, can_see_costs: seen.access.can_see_costs, expires_at: seen.access.expires_at, consent: true }, seen.access.posting ? { posting: seen.access.posting } : {});
const yes = (who, body, headers) => call(who.who || who, 'POST', '/api/books-grants', body, headers);
const edgeOf = async (id) => (await own('SELECT state, asked FROM cb_edge WHERE id = $1', [id]))[0];
const grantsOf = (client) => own('SELECT grantee_entity, preset, posting, can_see_costs, expires_at, revoked_at FROM books_access_grant WHERE grantor_entity = $1', [client.id]);
const sql = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8').replace(/DO \$guard\$[\s\S]*?END \$guard\$;/, '');

async function beforeTheFile(firm) {
  console.log('1 before b983');
  await owner.query('ALTER TABLE cb_edge DROP COLUMN IF EXISTS asked');
  lib('schema')._reset();
  const client = await shop('old');
  ok('an ask with access: 503 in words, nothing saved', is(await ask(firm, client, { may: 'look', costs: false }), 503, 'CLIENT_ACCESS_NOT_SWITCHED_ON') && (await own('SELECT 1 FROM cb_edge WHERE child_id = $1', [client.node])).length === 0);
  ok('the ask without access works as before', is(await ask(firm, client), 200));
  const mine = await asksOf(firm);
  ok('the list reads, nothing refused', mine.by_me.some((a) => a.bridge_id === client.bridgeId) && mine.refused.length === 0, mine);
  await owner.query(sql('b983_client_access.sql'));
  await owner.query(sql('b983_client_access.sql'));
  lib('schema')._reset();
  ok('b983 runs twice', (await own("SELECT 1 FROM pg_policy WHERE polname = 'identities_read_my_firm'")).length === 1);
  return client;
}

async function whoMayAsk(firm) {
  console.log('2 who may ask, and with what');
  const client = await shop('c');
  const other = await shop('f2', true);
  ok('another firm cannot be asked for its books', is(await ask(firm, other, { may: 'look', costs: false }), 403, 'CLIENT_ACCESS_FIRM_ONLY'));
  ok('a shop that is no firm cannot ask for access', is(await ask(await shop('s'), client, { may: 'look', costs: false }), 403, 'CLIENT_ACCESS_FIRM_ONLY'));
  ok('the client asking its accountant cannot carry access', is(await call(client.who, 'POST', '/api/network/connections', { parentHandle: firm.userId, childHandle: client.userId, type: 'agency', access: { may: 'post', costs: true } }), 403, 'CLIENT_ACCESS_FIRM_ONLY'));
  ok('no choice made: refused', is(await ask(firm, client, { costs: true }), 422, 'CLIENT_ACCESS_NEEDED'));
  ok('costs not answered: refused', is(await ask(firm, client, { may: 'post' }), 422, 'CLIENT_COSTS_NEEDED'));
  const third = await ask(firm, client, { may: 'post', costs: true, until: '2099-01-01' });
  ok('a key that is not one of the two: refused by the schema', third.status === 400, third);
  ok('access on a commercial edge: refused', is(await ask(firm, client, { may: 'look', costs: true }, { type: 'commercial' }), 400));
  ok('nothing was saved by any of these', (await own('SELECT 1 FROM cb_edge WHERE child_id = $1', [client.node])).length === 0);
}

async function beforeTheYes(firm, client) {
  console.log('3 what each end is shown');
  const made = await ask(firm, client, { may: 'prepare', costs: false });
  ok('asked: the answer names no record of the business', made.status === 200 && made.body.child_id === null, made.body);
  const mine = (await asksOf(firm)).by_me.find((a) => a.edge_id === made.body.id);
  ok('the firm sees only what it typed', !!mine && mine.name === client.userId && mine.bridge_id === null && mine.country === null && !JSON.stringify(mine).includes(client.name), mine);
  const listed = (await call(firm.who, 'GET', '/api/network/entities/' + firm.node + '/connections')).body;
  const row = listed.find((e) => e.id === made.body.id);
  ok("the firm's connections: the same", !!row && row.child_id === null && row.child_name === client.userId && !('asked' in row) && !JSON.stringify(row).includes(client.name), row);
  const seen = (await asksOf(client)).to_me.find((a) => a.edge_id === made.body.id);
  ok('the owner sees who asks, what, and until when', !!seen && seen.name === firm.name && seen.access.preset === 'adviser' && seen.access.posting === 'owner_approves' && seen.access.can_see_costs === false && Date.parse(seen.access.expires_at) > Date.now() + 360 * 864e5, seen);
  ok('a second waiting ask of the same firm: already asked', is(await ask(firm, client, { may: 'post', costs: true }), 409, 'EXISTS'));
  let second = null;
  try { await own("INSERT INTO cb_edge (parent_id, child_id, type, state, requested_by) VALUES ($1, $2, 'agency', 'requested', $1)", [firm.node, client.node]); } catch (e) { second = e.code; }
  ok('the database itself refuses two open asks', second === '23505', second);
  ok('no access yet', (await grantsOf(client)).length === 0);
  return seen;
}

async function whoMayNot(firm, client, seen) {
  console.log('4 who may not say yes');
  const body = yesBody(seen);
  const staff = { identity_id: (await shop('seat')).id, identity_type: 'actor', parent_entity_id: client.id, bridge_id: client.bridgeId, access_level: 'manager' };
  ok('the firm, with its own ask', is(await yes(firm, body), 404));
  ok('a third business', is(await yes(await shop('third'), body), 404));
  ok('a staff seat of the business', (await yes(staff, body)).status === 403);
  ok('an API key', (await yes(client, body, { 'x-test-key': '1' })).status === 403);
  ok('without the consent tick', is(await yes(client, Object.assign({}, body, { consent: false })), 422, 'BOOKS_GRANT_CONSENT_NEEDED'));
  ok('the costs not said outright: refused, not read as yes', is(await yes(client, Object.assign({}, body, { can_see_costs: undefined })), 422, 'CLIENT_COSTS_NEEDED'));
  ok('naming another firm in the body', is(await yes(client, Object.assign({}, body, { grantee: (await shop('f3', true)).id })), 422, 'BOOKS_GRANT_NO_PARENT'));
  ok('an adviser without who posts', is(await yes(client, Object.assign({}, body, { posting: undefined })), 422, 'BOOKS_GRANT_POSTING_NEEDED'));
  ok('after all of these: still waiting, no access', (await edgeOf(seen.edge_id)).state === 'requested' && (await grantsOf(client)).length === 0);
}

async function oneYes(firm, client, seen) {
  console.log('5 one yes');
  const real = grants.giveOn;
  grants.giveOn = async (...args) => { await real(...args); throw new Error('broken on purpose'); };
  const broken = await yes(client, yesBody(seen));
  grants.giveOn = real;
  ok('a failure after the grant was written: nothing stays', broken.status === 500 && (await edgeOf(seen.edge_id)).state === 'requested' && (await grantsOf(client)).length === 0, broken);
  const both = await Promise.all([yes(client, yesBody(seen)), yes(client, yesBody(seen))]);
  const rows = await grantsOf(client);
  ok('two presses at once: one yes', both.map((r) => r.status).sort().join() === '201,409', both);
  ok('connected, with exactly the access shown', (await edgeOf(seen.edge_id)).state === 'active' && rows.length === 1 && rows[0].grantee_entity === firm.id && rows[0].preset === 'adviser' && rows[0].posting === 'owner_approves' && rows[0].can_see_costs === false && new Date(rows[0].expires_at).toISOString() === seen.access.expires_at, rows);
  ok('the firm now sees the business', (await asksOf(firm)).by_me.every((a) => a.edge_id !== seen.edge_id) && (await call(firm.who, 'GET', '/api/books-grants')).body.received.some((g) => g.grantor_entity === client.id));
  const [grant] = await own('SELECT grant_id FROM books_access_grant WHERE grantor_entity = $1', [client.id]);
  ok('End access: the revoke', is(await call(client.who, 'POST', '/api/books-grants/' + grant.grant_id + '/revoke', {}), 200) && !!(await grantsOf(client))[0].revoked_at);
}

async function noAndClose(firm) {
  console.log('6 take back, No, Close');
  const client = await shop('n');
  const first = (await ask(firm, client, { may: 'look', costs: true })).body;
  const seen = (await asksOf(client)).to_me[0];
  const back = await answer(firm, first.id, 'decline');
  ok('the firm takes it back; the answer names no record of the business', back.status === 200 && back.body.child_id === null, back.body);
  ok('a yes on the taken back ask: refused, nothing changes', is(await yes(client, yesBody(seen)), 409, 'BAD_STATE') && (await grantsOf(client)).length === 0);
  ok('a take-back is not a No', (await asksOf(firm)).refused.every((r) => r.edge_id !== first.id));
  const again = await ask(firm, client, { may: 'post', costs: true });
  ok('it can ask again at once', is(again, 200), again);
  await answer(client, again.body.id, 'decline');
  const refused = (await asksOf(firm)).refused.find((r) => r.edge_id === again.body.id);
  ok('the firm reads the No, with what it typed and nothing else', !!refused && refused.name === client.userId && !JSON.stringify(refused).includes(client.name) && !JSON.stringify(refused).includes(client.bridgeId), refused);
  ok('no access after a No', (await grantsOf(client)).length === 0);
  ok('asking again at once after a No: cooling off', is(await ask(firm, client, { may: 'look', costs: true }), 429, 'ASK_COOLING_OFF'));
  ok('the other business cannot close it', (await answer(client, again.body.id, 'close')).status === 409 && (await asksOf(firm)).refused.some((r) => r.edge_id === again.body.id));
  ok('a third business: not found', is(await answer(await shop('third2'), again.body.id, 'close'), 404));
  ok('decline keeps its one meaning: nothing is waiting', is(await answer(firm, again.body.id, 'decline'), 409, 'BAD_STATE') && (await asksOf(firm)).refused.some((r) => r.edge_id === again.body.id));
  const closed = await answer(firm, again.body.id, 'close');
  ok('Close takes it off the list, the record stays', closed.status === 200 && closed.body.child_id === null && (await asksOf(firm)).refused.every((r) => r.edge_id !== again.body.id) && (await edgeOf(again.body.id)).state === 'declined', closed);
}

async function oldWays(firm, oldClient) {
  console.log('7 the old Accept button, old asks');
  const client = await shop('o');
  const made = (await ask(firm, client, { may: 'post', costs: true })).body;
  ok('the old Accept connects and gives nothing', is(await answer(client, made.id, 'approve'), 200) && (await edgeOf(made.id)).state === 'active' && (await grantsOf(client)).length === 0);
  ok('what was asked was not changed', JSON.stringify((await edgeOf(made.id)).asked) === JSON.stringify({ may: 'post', costs: true, typed: client.userId }) || (await edgeOf(made.id)).asked.typed === client.userId);
  const [old] = await own("SELECT id FROM cb_edge WHERE child_id = $1 AND state = 'requested'", [oldClient.node]);
  ok('an ask made before: accepted, no access filled in', !(await asksOf(oldClient)).to_me[0].access && is(await answer(oldClient, old.id, 'approve'), 200) && (await grantsOf(oldClient)).length === 0);
  const head = await shop('head');
  const under = await shop('u');
  const join = await call(head.who, 'POST', '/api/network/connections', { childHandle: under.userId });
  await answer(under, join.body.id, 'approve');
  await ask(firm, under, { may: 'look', costs: false });
  const read = await call(head.who, 'GET', '/api/network/entities/' + under.node + '/connections');
  ok('a head office reads its store’s connections: not what a firm asked', read.status === 200 && read.body.length > 0 && !/asked|"may"|costs/.test(JSON.stringify(read.body)), read.body);
}

async function wrongNames(firm) {
  console.log('8 wrong names');
  /* real signed tokens, so the limiter sees sessions (the sign-in stand-in reads its own header) */
  const session = (who, jti) => ({ authorization: 'Bearer ' + require('jsonwebtoken').sign({ identity_id: who.id, jti }, process.env.JWT_SECRET) });
  const miss = async (who, jti, n) => (await call(who.who, 'POST', '/api/network/connections', { childHandle: 'nobody' + RUN + n, type: 'agency', access: { may: 'look', costs: false } }, session(who, jti))).status;
  const first = [];
  for (let n = 0; n < 3; n++) first.push(await miss(firm, 'one', n));
  ok('a few names we do not know', first.every((status) => status === 404), first);
  const again = await miss(firm, 'two', 3);
  ok('then stopped, also after signing in again: counted per business', again === 429, again);
  const other = await miss(await shop('firm6', true), 'one', 4);
  ok('another business keeps its own count', other === 404, other);
}

/* last, because it switches identity row security on for the whole database (b860 is not on in production). The yes door and the list of asks hold under it; the ask is made before, because today's ask door
 * (src/routes/network actorOf, the handle look-up and the firm rule's first read) reads identities with no binding: not ready for b860, a row for cb-db in PM/area-queue/network.md */
/* made before part 8, which spends a day's budget */
async function askForLater(firm) {
  const client = await shop('r');
  const made = await ask(firm, client, { may: 'prepare', costs: true });
  return { firm, client, id: made.body.id, seen: (await asksOf(client)).to_me[0] };
}
async function underRowSecurity({ firm, client, id, seen }) {
  console.log('9 identity row security on');
  for (const name of ['RUN-2026-11-14-b860-identities-rls.sql', 'RUN-2026-11-16-identities-read-grant-party.sql', 'RUN-2026-11-22-b909-identities-creator-narrow.sql']) await owner.query(sql(name));
  const read = (await asksOf(client)).to_me.find((a) => a.edge_id === id);
  const mine = (await asksOf(firm)).by_me.find((a) => a.edge_id === id);
  ok('both ends read the ask', !!read && read.access.preset === 'adviser' && !!mine && mine.name === client.userId && mine.bridge_id === null, [read, mine]);
  await owner.query('DROP POLICY identities_read_my_firm ON identities');
  const without = await yes(client, yesBody(seen));
  ok('without the b983 policy the yes is refused and nothing stays', without.status !== 201 && (await edgeOf(id)).state === 'requested' && (await grantsOf(client)).length === 0, without);
  await owner.query(sql('b983_client_access.sql'));
  const withIt = await yes(client, yesBody(seen));
  ok('with it the yes connects and gives', withIt.status === 201 && (await edgeOf(id)).state === 'active' && (await grantsOf(client)).length === 1, withIt);
}

async function main() {
  await owner.connect();
  const app = express();
  app.use(express.json());
  lib('own-limiters').mount(app, { rateLimit: lib('rate-limit').rateLimit, intFromEnv: (name, fallback) => Number(process.env[name] || fallback) });
  app.use('/api/network', require(path.join(API, 'src', 'routes', 'network.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const firm = await shop('firm', true);
    const oldClient = await beforeTheFile(firm);
    await whoMayAsk(firm);
    const client = await shop('x');
    const seen = await beforeTheYes(firm, client);
    await whoMayNot(firm, client, seen);
    await oneYes(firm, client, seen);
    await noAndClose(await shop('firm2', true));
    await oldWays(await shop('firm3', true), oldClient);
    const later = await askForLater(await shop('firm5', true));
    await wrongNames(await shop('firm4', true));
    await underRowSecurity(later);
  } finally {
    try { await owner.query('ALTER TABLE identities NO FORCE ROW LEVEL SECURITY'); await owner.query('ALTER TABLE identities DISABLE ROW LEVEL SECURITY'); } catch (e) { console.log('  RESTORE FAILED: ' + e.message); fail++; }
    server.close();
  }
}

main()
  .catch((e) => { fail++; console.log('  FAIL the run stopped: ' + e.stack); })
  .then(async () => {
    await owner.end().catch(() => {});
    console.log('\n' + pass + ' ok, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  });
