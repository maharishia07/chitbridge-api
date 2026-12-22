'use strict';
/**
 * tests/books-actions-queue-read-nowrite-1222.realstack.cjs — a READ of the approval queue never writes for a seat that may not write it (review finding 2, 22 Dec 2026, api #2052), on a REAL Postgres as cb_app (RLS on),
 * through the REAL routers and the REAL lib/books-action.js (no stub of listActions: the #2052 test stubs it and could not see this). Only the sign-in is a stand-in (as tests/acc-176b-adviser.realstack.cjs).
 * HAND-COMPUTED  shop M (Australia, AUD, ledger on) gives firm P an adviser grant; firm person A prepares one journal (Dr cash 10000 / Cr sales 10000 minor); the grant then runs out (expires_at 1.5 s ahead). M has an accountant seat (hat manager, editor).
 *   1 the accountant GET /api/books-actions: 200, books_action_step rows of M unchanged (2 before: none; 1 prepared before and after), NO 'withdrawn' step, the action still listed open with access_ended true.
 *   2 the accountant asks state=withdrawn: still nothing, still no row written.
 *   3 the OWNER GET: exactly one 'withdrawn' step, role 'owner', actor = the owner's identity, reason 'withdrawn: grant expired'; a second owner GET adds none (the closing-step index).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-actions-queue-read-nowrite-1222.realstack.cjs   (CI: the integration job; a SIT box: tests/sit-api-tests.sh)
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'queue1222_test_secret_at_least_32_chars_padding';
const path = require('path');
const express = require('express');
const { shopToday } = require('./lib/shop-day.cjs');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor') {
    const row = (await query('SELECT break_status, access_level, whole_entity, can_see_costs, hat FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    if (!row || ['removed', 'deactivated'].includes(row.break_status)) return res.status(401).json({ code: 'ACCESS_REVOKED' });
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true, hat: row.hat });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
const grants = require(path.join(API, 'lib', 'books-grant.js'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'q1222' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name`, [bridgeId, 'Q1222 ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function person(biz, tag, hat, whole) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', $5, true, $6) RETURNING identity_id, display_name`, [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), whole, hat]);
  made.push(row.identity_id);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who) };
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const stepsOf = (M, where) => withEntity(M.id, (h) => h.query('SELECT step, role, actor_identity_id::text AS who, reason FROM books_action_step WHERE store = $1' + (where || '') + ' ORDER BY step_id', [M.id])).then((r) => r.rows);

async function main() {
  const P = await business('p'); const M = await business('m');
  const asked = await net.requestConnect({ parentId: P.node.id, childId: M.node.id }, P.node);
  await net.approve({ edgeId: asked.id }, M.node);
  const A = await person(P, 'a', 'act', true);
  const ACCOUNTANT = await person(M, 'k', 'manager', true);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, particulars: { basis: 'accrual', period: 'monthly' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    ok('the ledger of the shop is switched on', (await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} })).status === 200);
    const accounts = (await call(ownerOf(M), 'GET', '/api/books/accounts')).body;
    const list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000';
    const sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const grant = await call(ownerOf(M), 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'adviser of the books', consent: true, preset: 'adviser', posting: 'owner_approves' } });
    const prepared = await call(A, 'POST', '/api/books-actions', { member: M.id, role: 'adviser', body: { store_id: M.id, kind: 'journal', client_ref: RUN + 'j', body: { narration: 'q1222 ' + RUN, date: shopToday(), lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] } } });
    ok('setup: the grant is given and the firm prepared one journal (201)', grant.status === 201 && prepared.status === 201, JSON.stringify([grant.status, prepared.status, prepared.body]));
    await grants.change(M.id, M.id, grant.body.grant_id, { expires_at: new Date(Date.now() + 1500).toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 2300));
    const before = await stepsOf(M);

    const accountantRead = await call(ACCOUNTANT, 'GET', '/api/books-actions?limit=100&page=1');
    const afterRead = await stepsOf(M);
    ok('1 the accountant GET of the queue: 200, and ZERO rows written (before ' + before.length + ', after ' + afterRead.length + ')', accountantRead.status === 200 && before.length === 1 && afterRead.length === before.length && !afterRead.some((r) => r.step === 'withdrawn'), JSON.stringify([accountantRead.status, afterRead]));
    ok('1 the action stays listed open, flagged access_ended (the record is untouched, the page says it in words)', (accountantRead.body.actions || []).some((a) => a.action_id === prepared.body.action_id && a.access_ended === true), JSON.stringify(accountantRead.body && accountantRead.body.actions));
    const accountantWithdrawn = await call(ACCOUNTANT, 'GET', '/api/books-actions?state=withdrawn');
    ok('2 the accountant asking state=withdrawn: 200, nothing listed, still zero rows written', accountantWithdrawn.status === 200 && (accountantWithdrawn.body.actions || []).length === 0 && (await stepsOf(M)).length === before.length, JSON.stringify(accountantWithdrawn.body));

    const ownerRead = await call(ownerOf(M), 'GET', '/api/books-actions?state=withdrawn');
    const withdrawn = (await stepsOf(M, " AND step = 'withdrawn'"));
    ok('3 the OWNER GET still withdraws the ended action: one step, role owner, actor the owner, reason "withdrawn: grant expired"', ownerRead.status === 200 && withdrawn.length === 1 && withdrawn[0].role === 'owner' && withdrawn[0].who === M.id && withdrawn[0].reason === 'withdrawn: grant expired' && (ownerRead.body.actions || []).some((a) => a.action_id === prepared.body.action_id), JSON.stringify([withdrawn, ownerRead.body]));
    await call(ownerOf(M), 'GET', '/api/books-actions?state=withdrawn');
    ok('3 a second owner GET adds no second step', (await stepsOf(M, " AND step = 'withdrawn'")).length === 1);
  } finally {
    server.close();
  }
}

async function cleanup() {
  const nodes = (await query(`SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])`, [made])).rows.map((x) => x.id);
  await query(`DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [made]);
}
(async () => {
  console.log('\n── a read of the approval queue never writes, real lib on real Postgres · run ' + RUN + ' ──');
  try { await main(); } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  the throwaway businesses stay (insert-only rows keep them): ' + (e && e.code))); }
  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
