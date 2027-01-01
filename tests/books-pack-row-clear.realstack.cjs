'use strict';
/**
 * tests/books-pack-row-clear.realstack.cjs — an Australian shop that uses 6095 and 2440 itself still posts; the country list's ledger stands beside, once, and the return reads the same.
 * REAL Postgres as cb_app (RLS on), real routes and writer; a sign-in stand-in. OWNER cb-accounting · RISK money
 * HAND: bank fee 10.00 twice = 2000 minor on the list's fee ledger, 0 on the shop's own; an ordinary journal of 100.00 posts. The return's G1/G11/1A/1B equal a shop with no ledger of its own.
 * Run: DATABASE_URL=postgres://cb_app:...@localhost:5432/<throwaway db> node tests/books-pack-row-clear.realstack.cjs   CARD 16-finance/books-posting
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_JOURNALS = 'on';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'packclear_test_secret_at_least_32_chars_pad';
const path = require('path');
const express = require('express');
const { shopDayAt } = require('./lib/shop-day.cjs');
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

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 700))); } };
const RUN = 'pc' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney', DAY = shopDayAt(-1, ZONE);
let base = '';
const FEES = 'bank_account_fees', HELD_BACK = 'deductions_payable';

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': RUN + Math.random().toString(36).slice(2) };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const said = (r) => [r.status, r.body && (r.body.code || r.body.state), r.body && (r.body.detail || r.body.error)];
const must = (what, r) => { if (r.status >= 300) throw new Error(what + ': ' + JSON.stringify(said(r))); return r.body; };
const post = (M, body) => call(M.own, 'POST', '/api/books/events', body);
const sql = (M, text, values) => withEntity(M.id, (h) => h.query(text, values));
const ledgers = async (M) => (await sql(M, 'SELECT code, name, role, is_group, parent_id, nature FROM ledger_account WHERE entity_id = $1', [M.id])).rows;
const balanceOf = async (M, code) => Number((await sql(M, 'SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code])).rows[0].n);

async function shop(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Clear ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const M = { id: identity.identity_id, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  M.own = { identity_id: M.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  must('books on', await call(M.own, 'POST', '/api/books/enable', {}));
  await require('./lib/shop-day.cjs').beganLongAgo(M);
  return M;
}
/** the shop uses `code` itself, under `name`: the country list's ledger is not there (books from before the version that added it, or moved in) */
async function takeOver(M, role, code, name) {
  await sql(M, 'UPDATE ledger_account SET role = NULL, code = $3, name = $4 WHERE entity_id = $1 AND role = $2', [M.id, role, code, name]);
}
const bankFee = (M, tag) => post(M, { kind: 'expense', class: FEES, amount: 10, paid_from: 'bank', date: DAY, client_ref: RUN + ':' + tag });
const journal = (M, tag) => {
  return call(M.own, 'POST', '/api/books/entries', { narration: 'Own to bank', date: DAY, lines: [{ code: M.ownCode, dr_minor: 10000 }, { code: M.bank, cr_minor: 10000 }], client_ref: RUN + ':' + tag });
};
const boxes = async (M) => {
  const answer = must('the return', await call(M.own, 'GET', '/api/books/returns?frequency=quarterly&on=' + DAY + '&simpler=0'));
  const found = [];
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (['G1', 'G11', '1A', '1B'].includes(value.code)) found.push([value.code, value.amount_minor, value.tax_minor]);
    Object.values(value).forEach(walk);
  };
  walk(answer);
  return JSON.stringify(found);
};

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;

  const plain = await shop('p');
  must('fee, plain shop', await bankFee(plain, 'p1'));
  must('fee, plain shop again', await bankFee(plain, 'p2'));

  const M = await shop('o');
  M.bank = (await ledgers(M)).find((row) => row.role === 'bank').code;
  M.ownCode = '6095';
  await takeOver(M, FEES, '6095', 'Delivery van');
  await takeOver(M, HELD_BACK, '2440', 'Owner loan');
  const own = await journal(M, 'j1');
  ok('an ordinary entry posts for a shop that uses 6095 and 2440 itself', own.status < 300, said(own));
  /* a ledger added at the number that would be next, before the first fee */
  const sample = (await ledgers(M)).find((row) => row.code === '6095');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-store')).insertAccount(h, M.id, { code: '6096', name: 'Cleaning', parent_id: sample.parent_id, is_group: false, nature: sample.nature, role: null }));
  const first = await bankFee(M, 'f1'), second = await bankFee(M, 'f2');
  ok('the bank fee posts, twice', first.status < 300 && second.status < 300, [said(first), said(second)]);
  const held = (await ledgers(M)).filter((row) => row.role === FEES);
  ok('the list\'s fee ledger is written once, clear of 6095 and 6096', held.length === 1 && !['6095', '6096'].includes(held[0].code), held);
  const feeCode = held[0] ? held[0].code : '';
  ok('both fees are on it, 20.00', (await balanceOf(M, feeCode)) === 2000, await balanceOf(M, feeCode));
  ok('the shop\'s own 6095 holds its own 100.00 and no fee', (await balanceOf(M, '6095')) === 10000, await balanceOf(M, '6095'));
  /* the return: the same fees with and without a moved ledger */
  const mine = await boxes(M), theirs = await boxes(plain);
  ok('G1, G11, 1A and 1B read the same as the plain shop\'s for the same fees', mine === theirs, [mine, theirs]);

  const N = await shop('n');
  await takeOver(N, FEES, '6500', 'Bank account fees (input-taxed)');
  const named = await bankFee(N, 'n1');
  ok('a shop with a ledger of that name posts the fee too', named.status < 300, said(named));
  const beside = (await ledgers(N)).find((one) => one.role === FEES) || {};
  ok('the list\'s ledger keeps the number and takes a plain ending', beside.code === '6095' && beside.name === 'Bank account fees (input-taxed) (country list)', beside);

  /* a ledger the shop RETIRED still holds its number and its name */
  const retire = (shopOf, code, active) => sql(shopOf, 'UPDATE ledger_account SET active = $3 WHERE entity_id = $1 AND code = $2', [shopOf.id, code, active]);
  const feeRows = async (shopOf) => (await ledgers(shopOf)).filter((one) => one.role === FEES);
  const R = await shop('r');
  await takeOver(R, FEES, '6095', 'Old van');
  await retire(R, '6095', false);
  const byNumber = await bankFee(R, 'r1'), stood = await feeRows(R);
  ok('retired by number: the fee posts, on another number', byNumber.status < 300 && stood.length === 1 && stood[0].code !== '6095', [said(byNumber), stood]);
  const T = await shop('t');
  await takeOver(T, FEES, '6500', 'Bank account fees (input-taxed)');
  await retire(T, '6500', false);
  const byName = await bankFee(T, 't1'), taken = await feeRows(T);
  ok('retired by name: the fee posts, the list\'s ledger takes a plain ending', byName.status < 300 && taken.length === 1 && taken[0].name === 'Bank account fees (input-taxed) (country list)', [said(byName), taken]);
  for (const [shopOf, code, tag, how] of [[R, '6095', 'r2', 'number'], [T, '6500', 't2', 'name']]) {
    const before = await feeRows(shopOf);
    await retire(shopOf, code, true);
    const again = await bankFee(shopOf, tag), after = await feeRows(shopOf);
    ok('retired by ' + how + ', then switched on again: the next fee posts on the same ledger', again.status < 300 && after.length === 1 && before.length === 1 && after[0].code === before[0].code, [said(again), before, after]);
  }

  server.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((failure) => { console.log('  FAIL the run stopped: ' + (failure && failure.message)); process.exit(1); });
