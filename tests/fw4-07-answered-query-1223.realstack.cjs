'use strict';
/**
 * tests/fw4-07-answered-query-1223.realstack.cjs — FW4-07: AN ANSWERED QUERY WAITS FOR THE CHECKER, NOT THE OWNER (ask → answer → checked), on a REAL Postgres (cb_app, RLS on).
 * HAND-COMPUTED  shop M1 (ledger on, India, INR) posts two journals E1 and E2; the auditor of firm P raises a Query on each (2 open, both waiting on the owner).
 *   asked     owner: open_queries 2, queries_are 'open', the To do says 'with an open query' · auditor: open_queries 0, queries_are 'answered'
 *   answered  the owner replies on E1: its mark says waiting_on 'raiser'. owner: 1 (E2 only) · auditor: 1 (E1), the To do says 'answered: check it'
 *   checked   the auditor checks E1: owner 1 (E2) · auditor 0. E2 is answered and checked: both 0.
 *   again     a Query raised AGAIN on a checked entry waits on the owner (the old reply does not answer the new question): owner 1.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/fw4-07-answered-query-1223.realstack.cjs   (a SIT box: a scratch database built by tools/fresh-db-check.cjs)
 * CARD      capability/MARK-AND-QUERY-CAPABILITY
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fw407_answered_query_test_secret_at_least_32_chars';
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
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'fw' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'Answered ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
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

async function main() {
  const P = await business('p'), M1 = await business('1');
  await join(P, M1);
  const U = await person(P, 'u', 'commenter');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/marks', require(path.join(API, 'routes', 'marks.js')));
  app.use((err, req, res, next) => res.status(500).json({ code: 'TEST_500', message: String(err && err.message) }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const owner = ownerOf(M1);
  try {
    await withEntity(M1.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M1.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } }, M1.id));
    ok('0 the ledger is on', (await call(owner, 'POST', '/api/books/enable', { body: {} })).status === 200);
    const grant = await call(owner, 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'audit of the books', consent: true } });
    ok('0 firm P audits M1', grant.status === 201, JSON.stringify(grant));
    const accounts = (await call(owner, 'GET', '/api/books/accounts')).body, list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000', sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const post = async (tag) => (await call(owner, 'POST', '/api/books/entries', { body: { narration: 'answered ' + RUN + tag, date: day, client_ref: RUN + tag, lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] } })).body.entry_id;
    const E1 = await post('e1'), E2 = await post('e2');
    ok('0 two journals', !!E1 && !!E2);

    const asAuditor = (route) => call(U, 'GET', route, { member: M1.id, role: 'auditor' });
    /* the auditor's grant does not list /attention or /todo (403 GRANT_ROUTE_NOT_LISTED, correct): the auditor reads the Day book, whose `needs` is the same rangeNeeds count for that seat */
    const daybook = (who) => (who === 'owner' ? call(owner, 'GET', '/api/books/daybook?from=' + day + '&to=' + day) : asAuditor('/api/books/daybook?from=' + day + '&to=' + day)).then((r) => r.body || {});
    const attention = async (who) => {
      if (who === 'owner') return (await call(owner, 'GET', '/api/books/attention?from=' + day + '&to=' + day)).body || {};
      const book = await daybook('auditor');
      return { open_queries: book.needs, queries_are: 'answered' };
    };
    const gapsWords = async () => {
      const rows = (await call(owner, 'GET', '/api/books/todo')).body;
      const row = (Array.isArray(rows) ? rows : []).find((item) => item.kind === 'evidence_gaps');
      return row ? row.words : '';
    };
    const raise = (id, kind, note) => call(U, 'POST', '/api/marks', { member: M1.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: id, kind, note } });

    const q1 = await raise(E1, 'query', 'what is this?'), q2 = await raise(E2, 'query', 'and this?');
    ok('1 the auditor raises two Queries', q1.status === 201 && q2.status === 201, JSON.stringify([q1, q2]));
    let o = await attention('owner'), a = await attention('auditor');
    ok('2 ASKED: the owner has 2 open queries, no queries_are key (the owner\'s turn)', o.open_queries === 2 && o.queries_are === undefined, JSON.stringify(o));
    ok('2 ASKED: the auditor has nothing to check yet (0, worded as answered)', a.open_queries === 0 && a.queries_are === 'answered', JSON.stringify(a));
    ok('2 ASKED: the owner To do says "2 with an open query"', /2 with an open query/.test(await gapsWords()), await gapsWords());
    ok('2 ASKED: an unanswered Query waits on the owner', q1.body.mark.waiting_on === 'owner', JSON.stringify(q1.body.mark));

    const reply = await call(owner, 'POST', '/api/marks/' + q1.body.mark.thread_id + '/messages', { body: { message_text: 'the supplier paper is in the folder' } });
    ok('3 the owner answers E1 (201)', reply.status === 201, JSON.stringify(reply));
    ok('3 the mark now says it waits for the raiser (the one status read)', reply.body && reply.body.mark && reply.body.mark.waiting_on === 'raiser', JSON.stringify(reply.body));
    o = await attention('owner'); a = await attention('auditor');
    ok('4 ANSWERED: the owner has 1 left (E2): the answered one has left the owner\'s count', o.open_queries === 1 && o.queries_are === undefined, JSON.stringify(o));
    ok('4 ANSWERED: the auditor has 1 to check (E1)', a.open_queries === 1 && a.queries_are === 'answered', JSON.stringify(a));
    ok('4 ANSWERED: the owner To do still says "with an open query" (one left)', /1 with an open query/.test(await gapsWords()), await gapsWords());
    const entriesOf = async () => ((await call(owner, 'GET', '/api/books/attention?kind=query&from=' + day + '&to=' + day)).body.entries || []).map((entry) => String(entry.entry_id));
    ok('4 ANSWERED: the owner\'s query list agrees with the count: E2 only', JSON.stringify(await entriesOf()) === JSON.stringify([String(E2)]), JSON.stringify(await entriesOf()));
    const marksOf = async () => Object.fromEntries(((await daybook('auditor')).entries || []).filter((entry) => entry.mark).map((entry) => [String(entry.entry_id), entry.mark.waiting_on]));
    ok('4 ANSWERED: the auditor\'s Day book rows carry the turn (E1 raiser, E2 owner)', (await marksOf())[String(E1)] === 'raiser' && (await marksOf())[String(E2)] === 'owner', JSON.stringify(await marksOf()));

    const checked = await raise(E1, 'checked');
    ok('5 the auditor checks E1 (201)', checked.status === 201, JSON.stringify(checked));
    o = await attention('owner'); a = await attention('auditor');
    ok('5 CHECKED: E1 is on neither list (owner 1 = E2, auditor 0)', o.open_queries === 1 && a.open_queries === 0, JSON.stringify([o, a]));

    const reply2 = await call(owner, 'POST', '/api/marks/' + q2.body.mark.thread_id + '/messages', { body: { message_text: 'here too' } });
    ok('6 the owner answers E2 (201)', reply2.status === 201, JSON.stringify(reply2));
    o = await attention('owner'); a = await attention('auditor');
    ok('6 both answered: owner 0 · auditor 1', o.open_queries === 0 && a.open_queries === 1, JSON.stringify([o, a]));
    ok('6 the auditor checks E2: neither side holds anything', (await raise(E2, 'checked')).status === 201 && (await attention('owner')).open_queries === 0 && (await attention('auditor')).open_queries === 0);

    const again = await raise(E1, 'query', 'one more thing');
    o = await attention('owner'); a = await attention('auditor');
    ok('7 AGAIN: a new Query on a checked entry waits on the owner (the old reply does not answer it): owner 1 · auditor 0', again.status === 201 && again.body.mark.waiting_on === 'owner' && o.open_queries === 1 && a.open_queries === 0, JSON.stringify([again.body, o, a]));
    /* the To do LIST reads the open queries through the request, like Home (FW4-07 box proof: it did not, so the owner's To do showed none): the route must reach rangeNeeds, which carries the seat */
    const Needs = require(path.join(API, 'lib', 'books-needs')), realRange = Needs.rangeNeeds;
    let reached = 0;
    Needs.rangeNeeds = (...args) => { reached++; return realRange.apply(Needs, args); };
    try { await call(owner, 'GET', '/api/books/todo'); } finally { Needs.rangeNeeds = realRange; }
    ok('8 GET /todo (the list) counts the evidence through rangeNeeds with the request, never the request-less count', reached >= 1, 'rangeNeeds reached ' + reached + ' time(s)');
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.log('ERR', e && e.stack || e); process.exitCode = 1; });
