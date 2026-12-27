'use strict';
/**
 * tests/bank-rules-order.realstack.cjs - the order a person gives two bank rules (bank_rule.place, b986), on a REAL Postgres as cb_app (RLS on), through the real routes.
 * HAND-COMPUTED  rules saved a, then b, then c: with no order the newest is first: c b a, no places.
 *   up a      -> c a b, places 1 2 3 (the whole order written)      up a again -> a c b
 *   up a at the top: 0 written, unchanged                          d saved afterwards: no place, listed LAST: a c b d
 *   two moves at once (down a, up d) -> both answer, places are 1 2 3 4 with no number twice
 * Matching by place (lowest speaks, equal places ask) is the engine's: chitbridge-engines tests/bank-rules-written-1227.test.js.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-order.realstack.cjs   (needs b980 and b986)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rulesorder_test_secret_at_least_32_chars_pad';
process.env.BOOKS_BANK_CONDITIONS = '1';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => { try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const EXPECTED = 6; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 900))); } };
const RUN = 'ro' + (Date.now() % 1e10).toString(36).padStart(6, '0');

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ro-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Rules order ' + RUN, bridgeId.toLowerCase()]);
    const id = identity.identity_id;
    await withEntity(id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, id));
    const O = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    const on = await call(O, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));

    const ids = {};
    const send = (change) => call(O, 'POST', '/api/books/bank/rules', { conditions: [change] });
    const save = async (name) => {
      ids[name] = crypto.randomUUID();
      const done = await send({ act: 'save', id: ids[name], side: 'out', when: { match: 'all', text: [{ field: 'description', op: 'has', value: 'word' + name }] }, answer: { type: 'expense', class: 'bank_charges', paid_from: 'bank' }, pack: 'AU@1.0.0' });
      if (done.status !== 201) throw new Error('save ' + name + ' ' + JSON.stringify(done));
    };
    const listed = async () => {
      const seen = (await call(O, 'GET', '/api/books/bank/rules')).body;
      const nameOf = (one) => Object.keys(ids).find((name) => ids[name] === one.id);
      return { ordered: seen.ordered, names: seen.conditions.map(nameOf).join(' '), places: seen.conditions.map((one) => one.place || '-').join(' ') };
    };
    await save('a'); await save('b'); await save('c');
    const first = await listed();
    ok('no order given: the newest first, no places', first.ordered === true && first.names === 'c b a' && first.places === '- - -', first);
    await send({ act: 'up', id: ids.a });
    const one = await listed();
    ok('one move writes the whole order', one.names === 'c a b' && one.places === '1 2 3', one);
    await send({ act: 'up', id: ids.a });
    const two = await listed();
    ok('and again', two.names === 'a c b' && two.places === '1 2 3', two);
    const top = await send({ act: 'up', id: ids.a });
    ok('up at the top: nothing written', top.status === 201 && top.body.written === 0 && (await listed()).names === 'a c b', top.body);
    await save('d');
    const four = await listed();
    ok('a rule made later has no place and is last', four.names === 'a c b d' && four.places === '1 2 3 -', four);
    const both = await Promise.all([send({ act: 'down', id: ids.a }), send({ act: 'up', id: ids.d })]);
    const after = await listed();
    ok('two moves at once: both answer, no place twice', both.every((r) => r.status === 201) && after.places === '1 2 3 4', [after, both.map((r) => r.status)]);
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
