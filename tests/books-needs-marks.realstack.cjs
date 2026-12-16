'use strict';
/**
 * tests/books-needs-marks.realstack.cjs — FIN-125/126: openMarks(…, ids) on a REAL Postgres (cb_app, RLS on) answers exactly what the whole-shop open list says about THOSE entries.
 * HAND-COMPUTED  shop M1 (ledger on, India, INR) posts seven journals; auditor U (firm P) and a second firm's auditor V (firm Q) mark them:
 *   E1 Query (open) · E2 On hold (hold) · E3 Query then Mark removed (removed) · E4 Checked (clear) · E5 Query then Checked (clear, closes the open) · E6 never marked · E7 Query, then the owner reverses it (still open, altered)
 *   E8 Query by the OTHER firm V (open: a mark counts whoever set it) · a deleted entry id (a uuid no row holds) · M3's entry with an open Query (a stranger shop: its id read under M1 must give nothing)
 *   Expected open+hold set over [E1..E8, ghost, M3's entry] = { E1 open, E2 hold, E7 open, E8 open } (4 rows); over [E3, E4, E5, E6] = 0 rows; and the ids answer equals the openList answer restricted to the same ids.
 * FIN-126 (steps 9-20): the owner OVERRIDES E2 (hold of firm P) with a reason, is refused on a Query / released / unmarked entry, the checked count stays 2, the auditor raises again (history held, overridden, held) or accepts (checked 3), the auditor cannot write overridden.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-needs-marks.realstack.cjs   (a SIT box: a scratch database built by tools/fresh-db-check.cjs)
 * CARD      capability/MARK-AND-QUERY-CAPABILITY
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'books_needs_marks_test_secret_at_least_32_chars';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { shopToday } = require('./lib/shop-day.cjs');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor' && /^[0-9a-f-]{36}$/i.test(String(who.identity_id))) {
    const row = (await query('SELECT break_status, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    if (!row || ['removed', 'deactivated'].includes(row.break_status)) return res.status(401).json({ code: 'ACCESS_REVOKED' });
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const Needs = require(path.join(API, 'lib', 'books-needs'));
const Mark = require(path.join(API, 'lib', 'review-mark'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'bn' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'Needs ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function person(biz, tag, level) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, $5, true, true, 'act') RETURNING identity_id, display_name`, [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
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
const key = (row) => row.subject_id + ':' + row.class + ':' + row.kind;

async function main() {
  const P = await business('p'), Q = await business('q'), M1 = await business('1'), M3 = await business('3');
  await join(P, M1); await join(P, M3); await join(Q, P);
  const U = await person(P, 'u', 'commenter'), V = await person(Q, 'v', 'commenter');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/marks', require(path.join(API, 'routes', 'marks.js')));
  app.use((err, req, res, next) => res.status(500).json({ code: 'TEST_500', message: String(err && err.message) }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const owner = ownerOf(M1), stranger = ownerOf(M3);
  try {
    for (const shop of [M1, M3]) await withEntity(shop.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, shop.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } }, shop.id));
    ok('0 the ledgers are on', (await call(owner, 'POST', '/api/books/enable', { body: {} })).status === 200 && (await call(stranger, 'POST', '/api/books/enable', { body: {} })).status === 200);
    const gP = await call(owner, 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'audit of the books', consent: true } });
    const gQ = await call(owner, 'POST', '/api/books-grants', { body: { grantee: Q.id, purpose: 'a second firm audit', consent: true } });
    const gS = await call(stranger, 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'audit of the stranger books', consent: true } });
    ok('0 firm P audits M1 and M3, firm Q audits M1', gP.status === 201 && gQ.status === 201 && gS.status === 201, JSON.stringify([gP, gQ, gS]));
    const accounts = (await call(owner, 'GET', '/api/books/accounts')).body, list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000', sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const post = async (who, tag) => (await call(who, 'POST', '/api/books/entries', { body: { narration: 'needs ' + RUN + tag, date: day, client_ref: RUN + tag, lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] } })).body.entry_id;
    const E = {};
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) E[n] = await post(owner, 'e' + n);
    const S1 = await post(stranger, 's1');
    ok('0 eight journals in M1 and one in M3', Object.values(E).every(Boolean) && !!S1, JSON.stringify([E, S1]));
    const asU = (id, kind, note) => call(U, 'POST', '/api/marks', { member: M1.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: id, kind, note } });
    const asV = (id, kind, note) => call(V, 'POST', '/api/marks', { member: M1.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: id, kind, note } });
    const sets = [await asU(E[1], 'query', 'why'), await asU(E[2], 'on_hold', 'waiting'), await asU(E[3], 'query', 'why'), await asU(E[3], 'removed', 'by mistake'), await asU(E[4], 'checked'), await asU(E[5], 'query', 'why'), await asU(E[5], 'checked'),
      await asU(E[7], 'query', 'why'), await asV(E[8], 'query', 'the other firm asks'), await call(U, 'POST', '/api/marks', { member: M3.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: S1, kind: 'query', note: 'stranger' } })];
    ok('1 the marks are set (E1 open, E2 hold, E3 removed, E4 clear, E5 closed, E7 open, E8 other firm open, M3 open)', sets.every((r) => r.status === 201), JSON.stringify(sets.map((r) => r.status)));
    const rev = await call(owner, 'POST', '/api/books/entries/' + E[7] + '/reverse', { body: { reason: 'wrong account' } });
    ok('2 the owner reverses E7 (its Query stays open, altered)', rev.status === 200, JSON.stringify(rev));

    const ghost = crypto.randomUUID(), req = { identity: owner };
    const idsOf = (ids) => withEntity(M1.id, (h) => Needs.openMarks(h, M1.id, req, null, null, ids));
    const whole = await withEntity(M1.id, (h) => Needs.openMarks(h, M1.id, req, day, day));
    const all = [E[1], E[2], E[3], E[4], E[5], E[6], E[7], E[8], ghost, S1];
    const got = await idsOf(all);
    const want = [E[1] + ':open:query', E[2] + ':hold:on_hold', E[7] + ':open:query', E[8] + ':open:query'].sort();
    ok('3 over every kind + a deleted id + a stranger id: exactly E1 open, E2 hold, E7 open, E8 open', Array.isArray(got) && JSON.stringify(got.map(key).sort()) === JSON.stringify(want), JSON.stringify(got));
    const own = new Set(all);
    ok('4 the ids answer equals the whole-shop open list restricted to the same ids (the one rule)', JSON.stringify(got.map(key).sort()) === JSON.stringify(whole.filter((m) => own.has(m.subject_id)).map(key).sort()), JSON.stringify([got, whole]));
    ok('5 removed, clear, closed-by-Checked and unmarked bills raise nothing', (await idsOf([E[3], E[4], E[5], E[6]])).length === 0);
    ok('6 a deleted id and a stranger shop id (RLS) raise nothing', (await idsOf([ghost, S1])).length === 0);
    ok('7 the entry of a stranger shop is untouched: its own list still holds its Query', (await withEntity(M3.id, (h) => Needs.openMarks(h, M3.id, { identity: stranger }, null, null, [S1]))).length === 1);
    const big = Array.from({ length: 450 }, () => crypto.randomUUID()).concat([E[1], E[2]]);
    ok('8 450 unknown ids + 2 real ones read in chunks and still find exactly the 2', (await idsOf(big)).length === 2);

    /* FIN-126 HOLD OVERRIDE on the real door (b868/b869, RLS on): E2 is On hold by firm P's auditor; E1 a Query; E4 Checked. Checked so far: E4, E5 = 2 of 8 posted today. */
    const owns = (id, kind, note) => call(owner, 'POST', '/api/marks', { body: { adopter: 'acc.audit', subject_id: id, kind, note } });
    const checkedNow = async () => (await call(owner, 'GET', '/api/marks?adopter=acc.audit&open=1&from=' + day + '&to=' + day)).body.checked;
    const o1 = await owns(E[2], 'overridden', 'the supplier paper is in the folder');
    ok('9 the owner overrides the auditor firm\'s hold with a reason: 201, class clear, kind overridden', o1.status === 201 && o1.body.mark.kind === 'overridden' && o1.body.mark.class === 'clear', JSON.stringify(o1));
    const refused = [await owns(E[2], 'overridden', 'again'), await owns(E[1], 'overridden', 'a query'), await owns(E[4], 'overridden', 'released'), await owns(E[6], 'overridden', 'never marked'), await owns(E[2], 'checked'), await owns(E[1], 'on_hold', 'x')];
    ok('10 refused 403: a second override, a Query, a released entry, an unmarked entry; and the owner still cannot Check or Hold', refused.every((r) => r.status === 403), JSON.stringify(refused.map((r) => r.status)));
    ok('11 an override with no reason is 422', (await owns(E[2], 'overridden', ' ')).status !== 201);
    const asking = await withEntity(M1.id, (h) => Needs.openMarks(h, M1.id, req, null, null, [E[2]]));
    ok('12 the Needs-you read lists the override for the page entry (kind overridden), the same helper as every other reason', asking.length === 1 && asking[0].kind === 'overridden' && Needs.reasonsOf({ owed_minor: 100, mark: asking[0] })[0] === 'overridden', JSON.stringify(asking));
    ok('13 Overridden is NOT Checked: the checked count stays 2', (await checkedNow()) === 2, String(await checkedNow()));
    const gone = await call(owner, 'GET', '/api/marks?adopter=acc.audit&ids=' + E[2]);
    ok('14 the owner\'s per-word verdict on the overridden entry is closed (set_kinds.overridden.ok false)', gone.body.marks[E[2]].actions.set_kinds.overridden.ok === false);
    const again = await asU(E[2], 'on_hold', 'the paper does not match');
    ok('15 RAISE AGAIN: the auditor holds it again (201); the override stays in the history', again.status === 201 && again.body.mark.class === 'hold');
    const thread = await call(owner, 'GET', '/api/marks/' + again.body.mark.thread_id + '/messages');
    ok('16 the history keeps held, overridden, held (three rows, in order)', thread.status === 200 && JSON.stringify(thread.body.history.map((h) => h.kind)) === JSON.stringify(['on_hold', 'overridden', 'on_hold']), JSON.stringify(thread.body.history));
    ok('17 a second override on the re-raised hold needs a reason and is accepted with one', (await owns(E[2], 'overridden', 'the second paper')).status === 201);
    const accept = await asU(E[2], 'checked');
    ok('18 ACCEPT: the auditor checks it (201); now the checked count is 3', accept.status === 201 && (await checkedNow()) === 3, String(await checkedNow()));
    const rest = await withEntity(M1.id, (h) => Needs.openMarks(h, M1.id, req, null, null, [E[2]]));
    ok('19 after Accept the entry raises nothing', rest.length === 0);
    const byAuditor = await call(U, 'POST', '/api/marks', { member: M1.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: E[1], kind: 'overridden', note: 'x' } });
    ok('20 the auditor cannot write overridden (403), whatever the entry', byAuditor.status === 403, JSON.stringify(byAuditor));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.log('ERR', e && e.stack || e); process.exit(1); });
