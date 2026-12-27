'use strict';
/**
 * tests/bank-rules-general.realstack.cjs - requirement 9: an accounting firm's general rules, on a REAL Postgres as cb_app (RLS on), through the real routes and the real grant front.
 * HAND-COMPUTED  AU firm P with owner O (the firm's own login), editor person E; clients A, B, C (C connected AFTER the rule is made general). One rule on "paperco", money out, up to 100.00 (10000).
 *   G1 saved at A, not shared: B reads 0.   G2 O shares it: B reads 1, general, answer class = the role.   G3 C is connected later: reads 1.
 *   G4 a client with no account of that role reads it with `waits` and no account.   G6 access to B ends: B's firm seat reads nothing.
 *   never: E cannot share (403); B's owner reads 0; a "has not" rule and a transfer are refused; A's own books say no general rule; O's firm books read none of it as their own.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-general.realstack.cjs   (needs b980 on the database)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'generalrules_test_secret_at_least_32_chars_pad';
process.env.BOOKS_BANK_CONDITIONS = '1';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor' && /^[0-9a-f-]{36}$/i.test(String(who.identity_id))) {
    const row = (await query('SELECT break_status, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 17; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'gr' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'General ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'gr-' + crypto.randomUUID() };
  if (o.member) Object.assign(headers, { 'x-books-for': o.member, 'x-books-role': o.role || 'adviser' });
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
/** a client of the firm: connected, books on, an adviser grant given → the grant id */
async function connect(P, M) {
  const asked = await net.requestConnect({ parentId: P.node.id, childId: M.node.id }, P.node);
  await net.approve({ edgeId: asked.id }, M.node);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} });
  if (on.status !== 200) throw new Error('enable ' + said(on));
  const grant = await call(ownerOf(M), 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'bank lines', consent: true, preset: 'adviser', posting: 'adviser_posts' } });
  if (grant.status !== 201) throw new Error('grant ' + said(grant));
  return grant.body.grant_id;
}
const at = (who, M, method, route, body) => call(who, method, '/api/books' + route, { member: M.id, body });
const rulesAt = (who, M) => at(who, M, 'GET', '/bank/rules');
const send = (who, M, change) => at(who, M, 'POST', '/bank/rules', { conditions: [change] });
const rule = (words, extra) => Object.assign({ act: 'save', id: crypto.randomUUID(), side: 'out', when: { match: 'all', text: [{ field: 'description', op: 'has', value: words }], amount_to: 10000 }, answer: { type: 'expense', class: 'bank_charges', paid_from: 'bank' }, pack: 'AU@1.0.0' }, extra);
const general = (r) => (r.body && r.body.conditions || []).filter((one) => one.general);

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const P = await business('p'), A = await business('a'), B = await business('b');
    await connect(P, A);
    const grantB = await connect(P, B);
    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, 'act') RETURNING identity_id, display_name", [P.bridgeId + 'e', 'Person e ' + RUN, P.id, (P.bridgeId + 'e').toLowerCase()]);
    const E = { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: P.id, bridge_id: P.bridgeId, display_name: row.display_name };
    const O = ownerOf(P);

    const paper = rule('paperco');
    const saved = await send(O, A, paper);
    ok('the firm owner saves a rule at client A', saved.status === 201 && saved.body.written === 1, said(saved));
    ok('G1 not shared: client B reads none', general(await rulesAt(O, B)).length === 0);
    const lead = await rulesAt(O, A), staff = await rulesAt(E, A);
    ok('the owner is offered the question with the number of clients, a staff person is not', lead.body.may_share === true && lead.body.clients === 2 && staff.body.may_share === false && staff.body.clients === undefined, said(lead) + said(staff));
    const refused = await send(E, A, { act: 'share', id: paper.id });
    ok('never: a staff person shares it (403, nothing kept)', refused.status === 403 && general(await rulesAt(O, B)).length === 0, said(refused));

    const shared = await send(O, A, { act: 'share', id: paper.id });
    ok('the owner shares it', shared.status === 201 && shared.body.written === 1, said(shared));
    const atB = general(await rulesAt(E, B));
    ok('G2 client B reads it as general, its account found by role', atB.length === 1 && atB[0].id === paper.id && atB[0].answer.class === 'bank_charges' && !atB[0].waits, JSON.stringify(atB));
    const atA = await rulesAt(O, A);
    ok('client A keeps its own, marked shared, listed once', atA.body.conditions.length === 1 && atA.body.conditions[0].shared === true && !atA.body.conditions[0].general, said(atA));
    const own = await call(ownerOf(B), 'GET', '/api/books/bank/rules');
    ok('never: the owner of B sees it', own.status === 200 && own.body.conditions.length === 0 && own.body.may_share === undefined, said(own));
    const firmBooks = await call(O, 'GET', '/api/books/bank/rules');
    ok('never: the firm reads it as a rule of its own books', !(firmBooks.body && firmBooks.body.conditions || []).length, said(firmBooks));

    const C = await business('c');
    await connect(P, C);
    ok('G3 a client connected later reads it', general(await rulesAt(O, C)).length === 1);

    await withEntity(C.id, (h) => h.query("UPDATE ledger_account SET role = NULL WHERE entity_id = $1 AND role = 'bank_charges'", [C.id]));
    const atC = general(await rulesAt(O, C));
    ok('G4 no account of that role: it waits and names no account', atC.length === 1 && !!atC[0].waits && atC[0].answer.class === undefined, JSON.stringify(atC));

    const notRule = rule('rent', { when: { match: 'all', text: [{ field: 'description', op: 'has', value: 'rent' }, { field: 'description', op: 'not', value: 'smith' }] } });
    await send(O, A, notRule);
    const noNot = await send(O, A, { act: 'share', id: notRule.id });
    ok('never: a "has not" rule is made general (422)', noNot.status === 422, said(noNot));
    const move = rule('sweep', { answer: { type: 'contra', from: 'bank', to: 'cash' } });
    await send(O, A, move);
    const noMove = await send(O, A, { act: 'share', id: move.id });
    ok('never: a transfer between own accounts is made general (422)', noMove.status === 422, said(noMove));
    const unknown = await send(O, A, { act: 'share', id: paper.id, firm: B.id });
    ok('never: a body that names a firm', unknown.status >= 400 && unknown.status < 500, said(unknown));

    await call(ownerOf(B), 'POST', '/api/books-grants/' + grantB + '/revoke', { body: {} });
    const ended = await rulesAt(O, B);
    ok('G6 access to B ended: the firm reads nothing there', ended.status === 403, said(ended));

    const gone = await send(O, A, { act: 'unshare', id: paper.id });
    ok('removed for everyone: C reads none', gone.status === 201 && gone.body.written === 1 && general(await rulesAt(O, C)).length === 0, said(gone));
    ok('and A still has its own', (await rulesAt(O, A)).body.conditions.some((one) => one.id === paper.id && !one.shared));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
