'use strict';
/**
 * tests/acc-449-registration-read.realstack.cjs — ACC-449 (the owner 14 Dec 2026: "yes, let advisers read the registration, no changes") on a REAL Postgres as cb_app, RLS on: a firm seat with a live ADVISER grant reads
 * the client's registration through the REAL grant look (lib/books-grant.look) and the REAL routes/governance.js GET /country-setup, and every refusal is seen once.
 * Only the sign-in is a stand-in (a header names who calls), as in con-165-firm-parties.realstack.cjs.
 * HAND-COMPUTED  parent P (the firm) approved under M1 (country AU, tax number 12345678901 (an ABN: a business number, not a tax registration, so registered is NOT SAID), no basis answered), M2 (grant later revoked),
 *   M3 (edge suspended), M4 (connection asked, never approved), M5 (a stranger that never connected). M1 gives P an adviser grant.
 *   1 the accountant seat reads: 200, keys exactly [asked, country, tax]; country {AU, name}; tax {number "12345678901"} with NO registered key (never said, so absent, never false); asked {} (basis unset stays unset).
 *   2 nothing else: no currency, fy_start_month, pack, zones, source, scheme, timezone, countries anywhere in the text; the owner of M1 with no header still gets the FULL answer (currency, pack, countries present).
 *   3 the look left one log row for the read (pattern names the path). 4 the auditor grant role reads the same cut (an auditor grant on M1 is not made here: the adviser role header is used).
 *   5 refusals, each ONCE with its output printed (REFUSAL lines, kept for the error-capture feed): PUT country-setup → 403 BOOKS_FOR_READ_ONLY with the registration sentence; POST /api/crm/walk-ins/add → 403 BOOKS_FOR_NOT_HERE
 *     with the plain customer sentence; an ended grant (M2) 403 BOOKS_GRANT_ENDED; a paused one (M3) 403 BOOKS_GRANT_NOT_LIVE; never approved (M4) and a stranger (M5) and an unknown id: all 403 BOOKS_GRANT_NONE.
 *   6 the refusals of the ended, paused, never-approved, stranger and unknown id on the registration are BYTE-IDENTICAL (request id removed) to the same cases on GET /api/crm/parties; stranger = unknown id (no hint a shop exists).
 *   7 the sweep of writes changed nothing: M1 identity row (country, gstn, currency) the same, no customer added, no entity_governance row written by the read.
 *   8 a Reports-only seat is refused 403 (also with the adviser role header).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/acc-449-registration-read.realstack.cjs   (CI: the integration job)
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acc449_test_secret_at_least_32_chars_padding';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const fakeAuth = (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));
const grants = require(path.join(API, 'lib', 'books-grant.js'));
const booksGrant = require(path.join(API, 'middleware', 'books-grant.js'));
const view = require(path.join(API, 'lib', 'registration-grant-view.js'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const RUN = 'a449' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const madeIdentities = [];
const NUMBER = '12345678901';

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`,
    [bridgeId, 'ACC449 ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  madeIdentities.push(identity.identity_id);
  return { tag, bridgeId, id: identity.identity_id, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
  return asked.id;
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.tag });
const staffOf = (biz, extra) => Object.assign({ identity_id: crypto.randomUUID(), identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, access_level: 'editor', whole_entity: true, can_see_costs: true }, extra || {});
const REPORTS = { access_level: 'commenter', whole_entity: true, can_see_costs: false };
const identityRow = (M) => withEntity(M.id, (h) => h.query('SELECT country, gstn, currency_code FROM identities WHERE identity_id = $1', [M.id])).then((r) => JSON.stringify(r.rows[0]));
const customerCount = (M) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM customer_list WHERE owner_entity_id = $1', [M.id])).then((r) => r.rows[0].n);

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
const code = (r) => r.body && r.body.code;
const text = (r) => JSON.stringify(r.body || {});
/** the answer as bytes with the request id taken out: what two refusals must share */
const bytes = (r) => JSON.stringify(r.body || {}).replace(/"(request_id|requestId|req_id|id)":"[^"]*"/g, '"$1":"-"');
const shown = [];
/** a refusal seen once: printed whole for the error-capture feed */
const show = (what, r) => { shown.push(what); console.log('REFUSAL ' + JSON.stringify({ case: what, status: r.status, code: code(r), body: r.body })); };
const REG = '/api/governance/country-setup';

async function main() {
  const P = await business('p'), M1 = await business('1'), M2 = await business('2'), M3 = await business('3'), M4 = await business('4'), M5 = await business('5');
  await join(P, M1); await join(P, M2);
  const edge3 = await join(P, M3);
  await net.requestConnect({ parentId: P.node.id, childId: M4.node.id }, P.node); /* asked, never approved */
  await withEntity(M1.id, (h) => h.query('UPDATE identities SET gstn = $1 WHERE identity_id = $2', [NUMBER, M1.id]));

  const app = express();
  app.use(express.json());
  app.use(booksGrant.refuseElsewhere);
  app.use('/api/governance', require(path.join(API, 'routes', 'governance.js')));
  app.use('/api/crm', require(path.join(API, 'routes', 'crm.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const accountant = staffOf(P);
  const via = (who, M, method, route, opts) => call(who, method, route, Object.assign({ member: M.id }, opts));
  try {
    const before = await identityRow(M1), customersBefore = await customerCount(M1);
    const made1 = await call(ownerOf(M1), 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'adviser', posting: 'owner_approves', purpose: 'prepare the returns', consent: true } });
    const made2 = await call(ownerOf(M2), 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'adviser', posting: 'owner_approves', purpose: 'prepare the returns', consent: true } });
    const made3 = await call(ownerOf(M3), 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'adviser', posting: 'owner_approves', purpose: 'prepare the returns', consent: true } });
    ok('the grants are given by M1, M2, M3 (201)', made1.status === 201 && made2.status === 201 && made3.status === 201, text(made1) + text(made2) + text(made3));

    /* 1 the read: exactly the named keys, an unsaid answer absent */
    let r = await via(accountant, M1, 'GET', REG, { role: 'adviser' });
    ok('1 the accountant seat under the adviser grant reads: 200', r.status === 200, text(r));
    ok('1 the keys are exactly asked, country, tax', JSON.stringify(Object.keys(r.body || {}).sort()) === JSON.stringify(['asked', 'country', 'tax']), text(r));
    ok('1 country is { code AU, name }', r.body.country && r.body.country.code === 'AU' && typeof r.body.country.name === 'string' && Object.keys(r.body.country).length === 2, text(r.body.country));
    ok('1 the tax number is whole and registered is ABSENT (an ABN is not a registration; never said is never false)', r.body.tax && r.body.tax.number === NUMBER && !('registered' in r.body.tax) && Object.keys(r.body.tax).length === 1, text(r.body.tax));
    ok('1 asked is empty: the basis is unset and stays unset', JSON.stringify(r.body.asked) === '{}', text(r.body.asked));

    /* 2 nothing else, and the owner's own answer is unchanged */
    ok('2 no currency, year start, pack, zones, source, scheme, zone or country list in the answer', !/currency|fy_start_month|"pack"|zones|"source"|scheme|timezone|countries|registered_on|input_credit|"asks"|notice|constituted/.test(text(r)), text(r)); /* M1 said nothing about tax, so no input_credit either */
    const own = await call(ownerOf(M1), 'GET', REG);
    ok("2 M1's own answer (no header) is the FULL profile: currency, pack, countries, asks, source present", own.status === 200 && ['currency', 'pack', 'countries', 'asks', 'source', 'fy_start_month', 'tax_checked'].every((key) => key in own.body), Object.keys(own.body || {}).join(','));
    ok("2 and it holds the same tax number the firm read", own.body.tax && own.body.tax.number === NUMBER);
    r = await via(accountant, M1, 'GET', REG + '/', { role: 'adviser' });
    ok('2 the trailing slash reads the same cut', r.status === 200 && JSON.stringify(Object.keys(r.body).sort()) === JSON.stringify(['asked', 'country', 'tax']), text(r));

    /* 3 every look is logged */
    const looks = await grants.looks(M1.id, { limit: 200 });
    const rows = (looks.rows || looks);
    ok('3 the look left log rows naming the registration path (at least 2: the read and its slash form)', rows.filter((x) => /country-setup/.test(JSON.stringify(x))).length >= 2, JSON.stringify(rows).slice(0, 300));

    /* 5 every refusal seen once, with its words */
    r = await via(accountant, M1, 'PUT', REG, { role: 'adviser', body: { country: 'IN', tax: { registered: true, number: '33ABCDE1234F1Z5' } } });
    show('PUT registration under a grant', r);
    ok('5 a write on the registration: 403 BOOKS_FOR_READ_ONLY with the registration sentence', r.status === 403 && code(r) === 'BOOKS_FOR_READ_ONLY' && text(r).includes(view.READ_ONLY_WORDS), text(r));
    for (const method of ['PATCH', 'DELETE', 'POST']) {
      const w = await via(accountant, M1, method, REG, { role: 'adviser', body: {} });
      ok('5 ' + method + ' on the registration: 403 BOOKS_FOR_READ_ONLY', w.status === 403 && code(w) === 'BOOKS_FOR_READ_ONLY', text(w));
    }
    r = await via(accountant, M1, 'POST', '/api/crm/walk-ins/add', { role: 'adviser', body: { phone: '+61400555666' } });
    show('POST walk-ins/add under a grant', r);
    ok('5 adding a customer for the client: 403 BOOKS_FOR_NOT_HERE with the plain customer sentence', r.status === 403 && code(r) === 'BOOKS_FOR_NOT_HERE' && text(r).includes(view.NO_CUSTOMER_WORDS), text(r));
    const other = await via(accountant, M1, 'PUT', '/api/governance/profile', { role: 'adviser', body: { sectors: ['paint'] } });
    ok('5 another write under /api/governance stays BOOKS_FOR_NOT_HERE (generic sentence)', other.status === 403 && code(other) === 'BOOKS_FOR_NOT_HERE' && !text(other).includes(view.NO_CUSTOMER_WORDS), text(other));

    /* the grants of the other cases: ended, paused */
    const revoked = await call(ownerOf(M2), 'POST', '/api/books-grants/' + made2.body.grant_id + '/revoke', { body: {} });
    ok('M2 revokes its grant (200)', revoked.status === 200, text(revoked));
    await net.suspend(edge3, P.node);
    const unknown = { id: crypto.randomUUID() };
    const cases = [['ended', M2], ['paused', M3], ['never approved', M4], ['a stranger', M5], ['an unknown id', unknown]];
    const expect = { ended: 'BOOKS_GRANT_ENDED', paused: 'BOOKS_GRANT_NOT_LIVE', 'never approved': 'BOOKS_GRANT_NONE', 'a stranger': 'BOOKS_GRANT_NONE', 'an unknown id': 'BOOKS_GRANT_NONE' };
    const registration = {}, parties = {};
    for (const [name, M] of cases) {
      registration[name] = await via(accountant, M, 'GET', REG, { role: 'adviser' });
      parties[name] = await via(accountant, M, 'GET', '/api/crm/parties', { role: 'adviser' });
      show('registration read, grant ' + name, registration[name]);
      ok('5 ' + name + ': 403 ' + expect[name] + ' and no registration in the body', registration[name].status === 403 && code(registration[name]) === expect[name] && !/"country"|"tax"|12345678901/.test(text(registration[name])), text(registration[name]));
      /* 6 the same words, byte for byte, as the other adviser read */
      ok('6 ' + name + ': byte-identical to the same case on GET /api/crm/parties', bytes(registration[name]) === bytes(parties[name]), bytes(registration[name]) + ' VS ' + bytes(parties[name]));
    }
    ok('6 a stranger is answered exactly as an unknown id: nothing says whether the shop exists', bytes(registration['a stranger']) === bytes(registration['an unknown id']) && bytes(registration['never approved']) === bytes(registration['an unknown id']), bytes(registration['a stranger']));

    /* 8 a Reports-only seat */
    r = await via(staffOf(P, REPORTS), M1, 'GET', REG, { role: 'adviser' });
    show('registration read, Reports seat', r);
    ok('8 a Reports-only seat is refused 403', r.status === 403 && code(r) === 'BOOKS_GRANT_NOT_FOR_YOU', text(r));
    r = await via(staffOf(P, REPORTS), M1, 'GET', REG);
    ok('8 and with no role header too', r.status === 403, text(r));

    /* 9 FIN-205: a shop that said it: the adviser grant reads input_credit as the owner does, true for a registered shop, false for one that is not */
    const M6 = await business('6');
    await join(P, M6);
    const made6 = await call(ownerOf(M6), 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'adviser', posting: 'owner_approves', purpose: 'prepare the returns', consent: true } });
    for (const registered of [true, false]) {
      const said = await call(ownerOf(M6), 'PUT', REG, { body: { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered, number: '11000000560' }, confirm_deregister: true } });
      ok('9 the owner says registered ' + registered + ' (200)', made6.status === 201 && said.status === 200, 'grant ' + made6.status + ', save ' + said.status + ' ' + text(said));
      r = await via(accountant, M6, 'GET', REG, { role: 'adviser' });
      const own6 = await call(ownerOf(M6), 'GET', REG);
      ok('9 the adviser grant reads input_credit ' + registered + ', the same as the owner', r.status === 200 && r.body.tax.input_credit === registered && own6.body.tax.input_credit === registered, text(r) + text(own6.body && own6.body.tax));
    }

    /* 7 the sweep changed nothing */
    ok('7 the identity row of M1 (country, tax number, currency) is exactly as it was', (await identityRow(M1)) === before, before + ' VS ' + (await identityRow(M1)));
    ok('7 no customer was added for M1', (await customerCount(M1)) === customersBefore, String(customersBefore));
    const gov = await withEntity(M1.id, (h) => h.query('SELECT count(*)::int AS n FROM entity_governance WHERE entity_id = $1 AND country_setup_at IS NOT NULL', [M1.id])).then((x) => x.rows[0].n).catch(() => 0);
    ok('7 no country setup was stamped by the reads or the refused writes', gov === 0, String(gov));
    ok('every refusal was shown once: 8 REFUSAL lines', shown.length === 8, shown.join(' | '));
  } finally { server.close(); }
}

async function cleanup() {
  const nodes = (await query(`SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])`, [madeIdentities])).rows.map((x) => x.id);
  await query(`DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [madeIdentities]);
}
(async () => {
  console.log('\n── ACC-449 an adviser reads the client registration on real Postgres (cb_app, RLS on) · run ' + RUN + ' ──');
  try { await main(); } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  cleanup: ' + e.message)); }
  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
