'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-second-account.realstack.cjs — BANK-SECOND-ACCOUNT-1 (P1), RED CASE ONLY, no fix: a statement of a SECOND bank ledger B (added by the owner, role null) with 500.00 in from a customer and
 * 300.00 out to the same customer, added as the Bank page does today: POST /payments with mode 'bank' (cap-bank-post.js statementMode: B has no role, so the mode falls back to 'bank').
 * HAND-COMPUTED (AUD, minor units): ledger A = the shop's role-bank ledger, B = a ledger the owner added. What the statement of B means: B +500.00, then -300.00 (B closes 200.00), A 0, customer account Cr 500 then Dr 300.
 *   WANTED  B closes 20000, A closes 0.   TODAY (the fault): A closes 20000 and B 0, because POST /payments takes no account and the pack maps the mode 'bank' to the ONE ledger with role bank.
 * The checks below assert WHAT IS WANTED, so they FAIL today: that is the red case. The SEE lines print the real closing figures.
 * Throwaway database only. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-second-account.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secondacct_test_secret_at_least_32_chars_pad';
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
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const show = (what, value) => console.log('  SEE  ' + what + ' ' + JSON.stringify(value).slice(0, 600));
const RUN = 'sb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Second account ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sb-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);

async function main() {
  const M = await business('m'), C = await business('c');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, C.id, 'Customer C']));
    const own = ownerOf(M);
    ok('0 the ledger is on', (await call(own, 'POST', '/api/books/enable', {})).status === 200);
    const chart = (await call(own, 'GET', '/api/books/accounts')).body;
    const list = chart.accounts || chart.rows || chart || [];
    const bankA = list.find((a) => a.role === 'bank');
    const added = await call(own, 'POST', '/api/books/accounts', { name: 'Second bank ' + RUN, parent_code: bankA.parent_code });
    const bankB = added.body && added.body.account;
    ok('0 a second bank ledger B is added by the owner (role null)', added.status < 300 && !!bankB && bankB.code !== bankA.code, JSON.stringify([added.status, added.body]));
    /* the statement of B, line 1: 500.00 IN from the customer, added as the page does today (mode bank, a bank: reference, allocate none) */
    const L1 = 'bank:' + FP + '-1', L2 = 'bank:' + FP + '-2';
    const rin = await call(own, 'POST', '/api/books/payments', { party_id: C.id, direction: 'in', amount_minor: 50000, mode: 'bank', received_at: day, reference: L1, client_ref: L1, allocate: 'none' });
    ok('1 the 500.00 receipt posts', rin.status === 200, JSON.stringify([rin.status, rin.body]));
    /* line 2: 300.00 OUT to the same customer (a refund), the same way */
    const rout = await call(own, 'POST', '/api/books/payments', { party_id: C.id, direction: 'out', amount_minor: 30000, mode: 'bank', received_at: day, reference: L2, client_ref: L2, allocate: 'none' });
    ok('2 the 300.00 payment out posts', rout.status === 200, JSON.stringify([rout.status, rout.body]));
    const closing = async (code) => {
      const led = await call(own, 'GET', '/api/books/ledger/' + code);
      const b = led.body || {};
      return Number(b.closing_minor != null ? b.closing_minor : (b.balance_minor != null ? b.balance_minor : (b.closing && b.closing.balance_minor)));
    };
    const a = await closing(bankA.code), b = await closing(bankB.code);
    const debtors = list.find((x) => x.role === 'debtors'), d = debtors ? await closing(debtors.code) : null;
    show('closing figures (minor units): A, B, debtors', { A: a, B: b, debtors: d });
    ok('3 WANTED: the statement of B closes the books\' ledger B at 200.00 (500.00 in less 300.00 out)', b === 20000, JSON.stringify({ A: a, B: b, debtors: d }));
    ok('3 WANTED: ledger A, whose statement was not read, stays at 0.00', a === 0, JSON.stringify({ A: a, B: b, debtors: d }));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed (RED CASE: the two WANTED checks fail today by design)');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
