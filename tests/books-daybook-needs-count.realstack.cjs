'use strict';
/**
 * tests/books-daybook-needs-count.realstack.cjs - THE DAY BOOK "NEEDS YOU" COUNT = THE LIST (10 Dec 2026, "same value, same helper") ON REAL POSTGRES, cb_app, RLS on.
 * THE UNIT is an ENTRY with an open query (or no tax invoice), like the Xero "items to review" count of items, not of messages: a second query on an entry that is already open adds nothing, because an entry has ONE latest mark.
 * Seen on a seeded AU shop: 3 open auditor queries, the pill read 2, the list showed 3 rows ("0 of 3 done"). Cause: attentionIn left every OPENING entry out of every count, a query included, while the Day book lists the opening entry and
 * the auditor's open list counts it. Opening entries stay out of the evidence states (no file / no source) and out of `total`; an open query on one is an ask.
 * HAND CASES (shop M1, India, INR, four cash sales E1..E4 today, then an opening entry O):
 *   a) nothing marked                                   needs 0 · list rows 0
 *   b) a query on E1                                    needs 1 · list rows 1
 *   c) a SECOND query on E1                             needs 1 (one entry, one ask) · list rows 1 · open list 1
 *   d) + a query on E2                                  needs 2 (3 queries asked, 2 entries) · list rows 2
 *   e) + a query on E3, then the owner reverses E3      needs 3 · list rows 3
 *   f) + a query on the OPENING entry O                 needs 4 · list rows 4 · open list 4 · `total` still counts the 5 sales/reversal entries only (O is no evidence work) · O is neither no_file nor no_source
 *   g) Home's Accounts card: the card's state follows the Day book's own boolean over the year so far (in_use when it says nothing waits) and its state is needs_you
 * The count, the rows the Day book lists, GET /attention?kind=needs and the auditor's open list are FOUR carried numbers compared; none is recomputed here.
 * Run (a SIT box, the api container): DATABASE_URL=postgres://cb_app:...@db:5432/chitbridge node tests/books-daybook-needs-count.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'books_daybook_needs_count_test_secret_at_least_32_chars';
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z0-9]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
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
const RUN = 'nc' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const yearStart = (Number(day.slice(5, 7)) >= 4 ? day.slice(0, 4) : String(Number(day.slice(0, 4)) - 1)) + '-04-01'; /* India's year: the To do's range for Home */
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'Needs ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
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
  app.use('/api/facts', require(path.join(API, 'routes', 'facts.js')));
  app.use((err, req, res, next) => res.status(500).json({ code: 'TEST_500', message: String(err && err.message) }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const owner = ownerOf(M1);
  try {
    await withEntity(M1.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M1.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } }, M1.id));
    ok('0 the ledger is on', (await call(owner, 'POST', '/api/books/enable', { body: {} })).status === 200);
    const g = await call(owner, 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'audit of the books', consent: true } });
    ok('0 firm P audits M1', g.status === 201, JSON.stringify(g));
    const accounts = (await call(owner, 'GET', '/api/books/accounts')).body, list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000', sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const equity = (list.find((a) => /capital|equity|owner/i.test(a.name || '')) || {}).code || sales;
    const E = {};
    for (const n of [1, 2, 3, 4]) E[n] = (await call(owner, 'POST', '/api/books/entries', { body: { narration: 'needs ' + RUN + n, date: day, client_ref: RUN + n, lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] } })).body.entry_id;
    const asU = (id, kind, note) => call(U, 'POST', '/api/marks', { member: M1.id, role: 'auditor', body: { adopter: 'acc.audit', subject_id: id, kind, note } });
    /* the four carried numbers for today: the pill, the rows the list matches (an entry whose mark is open), the attention list, the auditor's open list */
    const read = async () => {
      const d = (await call(owner, 'GET', '/api/books/daybook?from=' + day + '&to=' + day + '&limit=50&waiting=1')).body;
      const a = (await call(owner, 'GET', '/api/books/attention?from=' + day + '&to=' + day + '&kind=needs')).body;
      const m = (await call(owner, 'GET', '/api/marks?adopter=acc.audit&open=1&from=' + day + '&to=' + day)).body;
      return { day: d, needs: d.needs, rows: (d.entries || []).filter((e) => e.mark && e.mark.class === 'open').length, attention: a.count, open: m.total_open, att: a };
    };
    const same = (what, got, want) => ok(what + ' (needs ' + got.needs + ' = list rows ' + got.rows + ' = attention ' + got.attention + ' = open list ' + got.open + ')', got.needs === want && got.rows === want && got.attention === want && got.open === want, JSON.stringify([got.needs, got.rows, got.attention, got.open]));

    same('a nothing marked', await read(), 0);
    ok('b a query on E1 is written', (await asU(E[1], 'query', 'why')).status === 201);
    same('b a query on E1', await read(), 1);
    ok('c a second query on E1 is written', (await asU(E[1], 'query', 'and again')).status === 201);
    same('c a SECOND query on the same entry is still ONE ask (the unit is the entry)', await read(), 1);
    ok('d a query on E2 is written', (await asU(E[2], 'query', 'why')).status === 201);
    same('d three queries asked on two entries', await read(), 2);
    ok('e a query on E3 is written', (await asU(E[3], 'query', 'why')).status === 201);
    ok('e the owner reverses E3', (await call(owner, 'POST', '/api/books/entries/' + E[3] + '/reverse', { body: { reason: 'wrong account' } })).status === 200);
    same('e + E3, then reversed (its query stays open)', await read(), 3);

    const opening = await call(owner, 'POST', '/api/books/opening', { body: { date: day, rows: [{ code: cash, dr_minor: 50000 }, { code: equity, cr_minor: 50000 }] } });
    ok('f the opening entry is posted today', opening.status === 200 && !!opening.body.entry_id, JSON.stringify(opening.body));
    const before = await read();
    ok('f a query on the OPENING entry is written', (await asU(opening.body.entry_id, 'query', 'opening balance?')).status === 201);
    const after = await read();
    same('f + a query on the OPENING entry: the pill counts what the list shows', after, 4);
    ok('f the opening entry is no evidence work: total, no_file and no_source are unchanged by it', after.att.total === before.att.total && after.att.no_file === before.att.no_file && after.att.no_source === before.att.no_source, JSON.stringify([before.att, after.att]));

    const home = await call(owner, 'GET', '/api/facts/accounts');
    const year = (await call(owner, 'GET', '/api/books/daybook?from=' + yearStart + '&to=' + day + '&limit=1&waiting=1')).body;
    ok('g Home: the card state follows the Day book\'s own boolean over the year so far (the card carries no copy of it)', home.status === 200 && typeof year.nothing_waiting === 'boolean' && !('nothing_waiting' in home.body.figures) && (home.body.state === 'needs_you') === !year.nothing_waiting, JSON.stringify([home.status, home.body && home.body.figures, year.nothing_waiting]));
    ok('g Home: four open queries wait on the owner, so the card is not "all done": state needs_you', year.nothing_waiting === false && home.body.state === 'needs_you', JSON.stringify([year.nothing_waiting, home.body && home.body.state]));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.log('ERR', e && e.stack || e); process.exit(1); });
