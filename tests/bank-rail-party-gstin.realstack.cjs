'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-rail-party-gstin.realstack.cjs — lanePartyGstin (4 Dec 2026): GET /api/books/bank/rail `books.parties[].gstin` on a REAL Postgres as cb_app (RLS on), through the real route.
 * The Bank sheet of an India shop asks for the supplier GSTIN and defaults it from the supplier's stored party record (party_tax_id, written by party-fields.patch, the one writer).
 * HAND-COMPUTED  IN shop (INR), two suppliers on its list: S1 holds GSTIN 27AAPFU0939F1ZV (checksum V, profile-map.gstinChecksum), S2 holds none.
 *   1 the rail answers books.parties[S1].gstin = '27AAPFU0939F1ZV'.   2 books.parties[S2].gstin = null (never absent, never a made-up value).
 * Named in the RECON-QA-1 step of ci.yml (it needs DATABASE_URL as cb_app, which the *-truth glob step does not set); tests/realstack-enrolled.test.cjs holds that list to the files.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rail-party-gstin.realstack.cjs   (throwaway database only; the guard below refuses anything else)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'partygstin_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const PartyFields = require(path.join(API, 'lib', 'party-fields'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'pg' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const GSTIN = '27AAPFU0939F1ZV';
async function business(tag, country, currency) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id, display_name", [bridgeId, 'PartyGstin ' + tag + ' ' + RUN, country, currency, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'pg-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const addSupplier = (M, S, nick) => withEntity(M.id, async (h) => (await h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3) RETURNING supplier_list_id', [M.id, S.id, nick])).rows[0].supplier_list_id);

async function main() {
  const M = await business('m', 'IN', 'INR'); const S1 = await business('1', 'IN', 'INR'); const S2 = await business('2', 'IN', 'INR');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'IN', particulars: {}, currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: false }, source: { tax: 'typed' } }, M.id));
    const row1 = await addSupplier(M, S1, 'Gstin Traders');
    await addSupplier(M, S2, 'Plain Traders');
    await withEntity(M.id, (h) => PartyFields.patch(h, M.id, 'supplier', row1, { tax_ids: [{ scheme: 'GSTIN', value: GSTIN }] }, M.id));
    const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    ok('the ledger is on', on.status === 200, JSON.stringify(on));
    const day = shopToday();
    const rail = await call(ownerOf(M), 'GET', '/api/books/bank/rail?from=' + day + '&to=' + day);
    const list = (rail.body && rail.body.books && rail.body.books.parties) || [];
    const byId = (id) => list.find((x) => x.id === String(id)) || {};
    ok('the rail reads: 200', rail.status === 200, JSON.stringify(rail));
    ok('1 a supplier with a stored GSTIN shows it', byId(S1.id).gstin === GSTIN, JSON.stringify(list));
    ok('2 a supplier with none shows null (the key is there)', byId(S2.id).name === 'Plain Traders' && byId(S2.id).gstin === null, JSON.stringify(list));
  } finally { server.close(); }
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
}
main().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exitCode = 1; });
