'use strict';
/**
 * tests/lib/in-realstack-shop.cjs - the set-up the India real-Postgres tests share (lifted from tests/in-hc4-typed-purchase-reversal.realstack.cjs, which still holds its own copy until its owner moves it here):
 * the database guard (cb_app on localhost / db / a SIT host), the sign-in stand-in (x-test-as), a GSTIN with a true check character, a business row, the registered-shop setup, and a caller of the real doors.
 * Throwaway database only. Require it BEFORE any route (it swaps middleware/auth for the stand-in).
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'in_realstack_secret_at_least_32_chars_padding';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..', '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
fakeAuth.requireScope = () => (req, res, next) => next();
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));

/** a GSTIN: 2-digit state + PAN-shaped 10 + entity 1 + Z + the check character (the standard mod-36 sum), so the door's own number check passes */
function gstin(state, pan) {
  const set = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', body = state + pan + '1Z';
  const sum = body.split('').reduce((total, ch, i) => { const v = set.indexOf(ch) * (i % 2 ? 2 : 1); return total + Math.floor(v / 36) + (v % 36); }, 0);
  return body + set[(36 - (sum % 36)) % 36];
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });

/** the shared pieces for one test file: its run id, an ok() that counts, a business maker, a registered-shop setup and a mounted app */
function rig(prefix) {
  const state = { pass: 0, fail: 0, base: '' };
  const RUN = prefix + (Date.now() % 1e10).toString(36).padStart(6, '0');
  const ok = (what, cond, info) => { if (cond) { state.pass++; console.log('  ok   ' + what); } else { state.fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
  async function business(tag, { country = 'IN', currency = 'INR' } = {}) {
    const bridgeId = 'CB' + RUN + tag;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $4, $5, $3) RETURNING identity_id, display_name", [bridgeId, prefix + ' shop ' + tag + ' ' + RUN, bridgeId.toLowerCase(), country, currency]);
    return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  }
  /** the country set-up answers saved through the one door (lib/country-setup.save), whatever the country: the body is the same shape the set-up screen sends */
  const setup = (shop, body) => withEntity(shop.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, shop.id, body, shop.id));
  /** a registered regular India shop, GSTIN `number`, FY from April */
  const registered = (shop, number) => setup(shop, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: true, number, scheme: 'regular' }, source: { tax: 'typed' } });
  async function call(who, method, route, body, member) {
    const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': prefix + '-' + crypto.randomUUID() };
    if (member) Object.assign(headers, { 'x-books-for': member, 'x-books-role': 'adviser' }); /* a firm's person acting for a client */
    const res = await fetch(state.base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let out = null;
    try { out = await res.json(); } catch (_) { out = null; }
    return { status: res.status, body: out };
  }
  /** the app with the routes asked for ({ '/api/books': 'books.js' }, or a list of files for one mount as server.js does), listening on a free port */
  async function serve(mounts) {
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    Object.keys(mounts).forEach((mount) => [].concat(mounts[mount]).forEach((file) => app.use(mount, require(path.join(API, 'routes', file)))));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    state.base = 'http://127.0.0.1:' + server.address().port;
    return server;
  }
  const finish = () => { console.log('\n' + state.pass + ' passed, ' + state.fail + ' failed'); process.exit(state.fail ? 1 : 0); };
  return { RUN, ok, business, setup, registered, call, serve, finish, state };
}

module.exports = { gstin, ownerOf, rig, query, withEntity, API, net };
