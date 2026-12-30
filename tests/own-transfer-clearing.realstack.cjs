'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/own-transfer-clearing.realstack.cjs - equal card settlements are separate money; a settlement typed by hand is still asked about. Real Postgres as cb_app, the real routes and writer.
 * HAND  AUD, minor units. Card clearing -> bank, no card statement kept. Two lines of 2,700.00 on the bank statement: both post, the bank holds 5,400.00; the second line sent again answers its entry.
 *       One of 1,000.00 typed by hand (6,400.00), then its bank line: asked (409 BANK_TRANSFER_STANDS), nothing posted.
 * RED before the clause: the second equal line is held. Needs b971 and b988.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/own-transfer-clearing.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'clearingstop_test_secret_at_least_32_chars';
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

const EXPECTED = 6; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'cs' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'e') + 'e'.repeat(24)).slice(0, 24);
const lineRef = (n) => 'bank:' + FP + '-' + n;
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'cs-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Clearing stop ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id, bridgeId, name: identity.display_name };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const moneyIn = (M, code) => withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS held FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code])).then((r) => Number(r.rows[0].held));

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const M = await shopOf('m');
  try {
    const bank = await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank'", [M.id])).then((r) => r.rows[0].code);
    const settle = (amount, ref) => call(M.own, 'POST', '/api/books/events', { kind: 'contra', from: 'card', to: 'bank', amount_minor: amount, date: day, narration: 'CARD SETTLEMENT', client_ref: ref });

    const first = await settle(270000, lineRef(1));
    ok('a settlement from its bank line posts', first.status === 200 && (await moneyIn(M, bank)) === 270000, said(first));
    const second = await settle(270000, lineRef(2));
    ok('an equal settlement on another line posts without a question', second.status === 200 && second.body.entry_id !== first.body.entry_id && (await moneyIn(M, bank)) === 540000, said(second));
    const again = await settle(270000, lineRef(2));
    ok('the same line again is the same entry', again.status === 200 && again.body.duplicate === true && again.body.entry_id === second.body.entry_id && (await moneyIn(M, bank)) === 540000, said(again));

    const typed = await settle(100000, 'typed-' + RUN);
    ok('a settlement typed by hand posts', typed.status === 200 && (await moneyIn(M, bank)) === 640000, said(typed));
    const line = await settle(100000, lineRef(3));
    const stands = (line.body && line.body.existing) || [];
    ok('its bank line is asked about, naming the typed entry', line.status === 409 && line.body.code === 'BANK_TRANSFER_STANDS' && stands.length === 1 && stands[0].entry_id === typed.body.entry_id, said(line));
    ok('and nothing was posted', (await moneyIn(M, bank)) === 640000, String(await moneyIn(M, bank)));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EXPECTED) { console.error('  ran ' + (pass + fail) + ' of ' + EXPECTED + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
