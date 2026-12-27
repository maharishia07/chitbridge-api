'use strict';
/**
 * tests/bank-transfers.realstack.cjs - requirement 5 step 1: GET /bank/transfers and POST /bank/transfers/accept on a REAL Postgres as cb_app (RLS on), through the real routes and writer.
 * HAND  In each of AU IN AE NZ: 2,500.00 leaves the main bank and arrives in savings the same day: ONE entry, savings holds 2,500.00, the press again posts nothing. 900.00 leaves on 30 Sep style day and
 *       arrives two days later: dated the day it left. Two equal moves of 100.00 in one day: the second is asked, "another one" posts it, savings holds 200.00 more. One side only waits; 15 days is too late;
 *       amounts that differ are not posted; an arriving line already used undoes the whole pair. Total in savings: 2,500.00 + 900.00 + 200.00 = 3,600.00, and the profit is untouched.
 * Needs b971 and b988 on the database. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-transfers.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'transfers_test_secret_at_least_32_characters';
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

const COUNTRIES = [['AU', 'AUD', 'Australia/Sydney', 7], ['IN', 'INR', 'Asia/Kolkata', 4], ['AE', 'AED', 'Asia/Dubai', 1], ['NZ', 'NZD', 'Pacific/Auckland', 4]];
const EACH = 11; /* the checks per country, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'tf' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'tf-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const dayBefore = (today, back) => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);

async function shopOf(country, currency, timezone, fy) {
  const bridgeId = 'CB' + RUN + country;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id, display_name", [bridgeId, 'Transfers ' + country + ' ' + RUN, country, currency, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country, particulars: country === 'AU' ? { period: 'quarterly', basis: 'accrual' } : {}, currency, fy_start_month: fy, timezone, tax: { registered: false }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const moneyIn = (M, code) => withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS held FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code])).then((r) => Number(r.rows[0].held));
const entries = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND event_type = 'contra'", [M.id])).then((r) => r.rows[0].n);

async function country([code, currency, timezone, fy], n) {
  const M = await shopOf(code, currency, timezone, fy);
  const main = await withEntity(M.id, (h) => h.query("SELECT a.code, p.code AS parent FROM ledger_account a JOIN ledger_account p ON p.account_id = a.parent_id WHERE a.entity_id = $1 AND a.role = 'bank'", [M.id])).then((r) => r.rows[0]);
  const added = await call(M.own, 'POST', '/api/books/accounts', { name: 'Savings account', parent_code: main.parent });
  const savings = String((added.body.account || added.body).code);
  const today = require(path.join(API, 'tests', 'lib', 'shop-day.cjs')).shopToday(timezone);
  const fp = crypto.createHash('sha256').update(RUN + code).digest('hex').slice(0, 24);
  const line = (no, back, amount) => ({ ref: 'bank:' + fp + '-' + no, date: dayBefore(today, back), amount_minor: amount });
  const accept = (pairs, cur) => call(M.own, 'POST', '/api/books/bank/transfers/accept', { currency: cur || currency, pairs });
  const pair = (out, into, extra) => Object.assign({ from: main.code, to: savings }, out && { out }, into && { in: into }, extra);
  const is = (what, cond, info) => ok(code + ' ' + what, cond, info);

  const first = await accept([pair(line(1, 0, 250000), line(2, 0, 250000))]);
  is('one move for the pair, both sides seen', first.status === 200 && first.body.done.length === 1 && first.body.refused.length === 0 && (await moneyIn(M, savings)) === 250000 && (await entries(M)) === 1, said(first));
  const again = await accept([pair(line(1, 0, 250000), line(2, 0, 250000))]);
  is('the press again posts nothing', again.status === 200 && again.body.done.length === 1 && again.body.done[0].duplicate === true && (await entries(M)) === 1, said(again));

  const later = await accept([pair(line(3, 5, 90000), line(4, 3, 90000))]);
  const moves = await call(M.own, 'GET', '/api/books/bank/transfers?from=' + dayBefore(today, 20) + '&to=' + today);
  const nine = ((moves.body && moves.body.moves) || []).find((one) => one.amount_minor === 90000);
  is('two days apart: dated the day the money left', later.status === 200 && later.body.done.length === 1 && !!nine && nine.posting_date === dayBefore(today, 5), said(later) + said(moves));
  is('the list says from which account to which, and matched', !!nine && nine.from === main.code && nine.to === savings && nine.to_name === 'Savings account' && nine.state === 'matched' && nine.currency === currency, JSON.stringify(nine));

  await accept([pair(line(5, 1, 10000), line(6, 1, 10000))]);
  const twin = await accept([pair(line(7, 1, 10000), line(8, 1, 10000))]);
  const asked = (twin.body && twin.body.refused && twin.body.refused[0]) || {};
  is('a second equal move the same day is asked, and nothing posted', asked.code === 'BANK_TRANSFER_STANDS' && (asked.existing || []).length === 1 && (await moneyIn(M, savings)) === 350000, said(twin));
  const another = await accept([pair(line(7, 1, 10000), line(8, 1, 10000), { another_than: (asked.existing || []).map((one) => one.entry_id) })]);
  is('"another one" posts it: savings holds 3,600.00', another.status === 200 && another.body.done.length === 1 && (await moneyIn(M, savings)) === 360000, said(another));

  const alone = await accept([pair(line(9, 1, 5000), null)]);
  is('one side only waits', alone.body.done.length === 0 && /not seen yet/.test((alone.body.refused[0] || {}).why || ''), said(alone));
  const late = await accept([pair(line(10, 16, 5100), line(11, 1, 5100))]);
  is('fifteen days apart is not one move', late.body.done.length === 0 && /up to 14 days/.test((late.body.refused[0] || {}).why || ''), said(late));
  const short = await accept([pair(line(12, 1, 5200), line(13, 1, 5100))]);
  is('amounts that differ are not posted', short.body.done.length === 0 && /differ/.test((short.body.refused[0] || {}).why || ''), said(short));

  const before = await entries(M);
  const used = await accept([pair(line(14, 1, 5300), line(2, 1, 5300))]);
  is('an arriving line already used undoes the whole pair', used.status === 200 && used.body.done.length === 0 && (await entries(M)) === before && (await moneyIn(M, savings)) === 360000, said(used));
  const wrong = await accept([pair(line(15, 1, 5400), line(16, 1, 5400))], currency === 'AUD' ? 'INR' : 'AUD');
  is('another money is refused in words', wrong.status >= 400 && wrong.status < 500 && (await entries(M)) === before, said(wrong));
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-bank-transfers.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const [n, one] of COUNTRIES.entries()) await country(one, n);
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EACH * COUNTRIES.length) { console.error('  ran ' + (pass + fail) + ' of ' + EACH * COUNTRIES.length + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
