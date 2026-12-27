'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/own-transfer-stop.realstack.cjs - requirement 5 step 0: THE SECOND SIDE OF A TRANSFER IS ASKED ABOUT, on a REAL Postgres as cb_app (RLS on), through the real routes and writer.
 * HAND  AUD, minor units. 2,500.00 from the main bank to the savings bank, posted from the main bank's statement line. The savings statement's line of the same money is then posted:
 *       asked (409 BANK_TRANSFER_STANDS), "same transfer" claims and posts nothing, so savings holds 2,500.00 once. A second real transfer of the same sum the same day: "another one" posts, 5,000.00.
 *       An arrival of 2,475.00 on the savings side is asked about too. Two lines of one account never claim one transfer. A split payment (two lines, one entry) still passes.
 * RED today (before the mend): the second side posts a second entry.
 * Needs b971 and b988 on the database. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/own-transfer-stop.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'transferstop_test_secret_at_least_32_chars';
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

const EXPECTED = 13; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'ts' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'e') + 'e'.repeat(24)).slice(0, 24);
const lineRef = (n) => 'bank:' + FP + '-' + n;
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ts-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Transfer stop ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id, bridgeId, name: identity.display_name };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const moneyIn = (M, code) => withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS held FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code])).then((r) => Number(r.rows[0].held));
const claimsOf = (M, ref) => withEntity(M.id, (h) => h.query('SELECT entry_id, account_id, transfer_side FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [M.id, ref])).then((r) => r.rows);

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const M = await shopOf('m');
  try {
    const main = await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank'", [M.id])).then((r) => r.rows[0].code);
    const added = await call(M.own, 'POST', '/api/books/accounts', { name: 'Savings account', parent_code: (await withEntity(M.id, (h) => h.query('SELECT p.code FROM ledger_account a JOIN ledger_account p ON p.account_id = a.parent_id WHERE a.entity_id = $1 AND a.code = $2', [M.id, main]))).rows[0].code });
    const savings = String((added.body.account || added.body).code);
    const move = (ref, extra, amount) => call(M.own, 'POST', '/api/books/events', Object.assign({ kind: 'contra', amount_minor: amount || 250000, date: day, from: main, to: savings, client_ref: ref, narration: 'Between my accounts' }, extra));

    const first = await move(lineRef(1), { line_account: main });
    ok('the money that left is posted once', first.status === 200 && (await moneyIn(M, savings)) === 250000, said(first));

    const second = await move(lineRef(2), { line_account: savings });
    const stands = (second.body && second.body.existing) || [];
    ok('the other side of it is asked about, naming the entry', second.status === 409 && second.body.code === 'BANK_TRANSFER_STANDS' && stands.length === 1 && stands[0].entry_id === first.body.entry_id && stands[0].may_be_same === true, said(second));
    ok('and nothing was posted', (await moneyIn(M, savings)) === 250000, String(await moneyIn(M, savings)));

    const same = await move(lineRef(2), { line_account: savings, same_entry: first.body.entry_id });
    const held = await claimsOf(M, lineRef(2));
    ok('"same transfer" claims the line for that account and posts nothing', same.status === 200 && same.body.duplicate === true && held.length === 1 && held[0].transfer_side === true && (await moneyIn(M, savings)) === 250000, said(same) + JSON.stringify(held));

    const other = await move(lineRef(3), { line_account: savings, same_entry: first.body.entry_id });
    ok('a second line of the same account cannot claim that transfer', other.status === 409 && other.body.code === 'BANK_TRANSFER_STANDS', said(other));

    const wrong = await move(lineRef(4), { line_account: '1000' });
    ok('an account that is no end of the transfer: 422, named', wrong.status === 422 && wrong.body.code === 'BANK_LINE_ACCOUNT_WRONG', said(wrong));

    const bare = await call(M.own, 'POST', '/api/books/events', { kind: 'contra', amount_minor: 250000, date: day, from: main, to: savings, client_ref: 'typed-' + RUN, same_entry: first.body.entry_id });
    ok('an answer without a bank line is refused', bare.status === 422, said(bare));

    const again = await move(lineRef(5), { line_account: main });
    const another = await move(lineRef(5), { line_account: main, another_than: ((again.body && again.body.existing) || []).map((one) => one.entry_id) });
    ok('a second real transfer the same day is asked about, then posts', again.status === 409 && another.status === 200 && (await moneyIn(M, savings)) === 500000, said(again) + said(another));

    const replay = await move(lineRef(5), { line_account: main });
    ok('the same press again is the same entry, not asked', replay.status === 200 && replay.body.duplicate === true && replay.body.entry_id === another.body.entry_id, said(replay));

    const moved = await move(lineRef(5), { line_account: savings });
    ok('the same line sent with another account is refused', moved.status === 409 && moved.body.code === 'EVENT_REF_REUSED', said(moved));

    const less = await move(lineRef(6), { line_account: savings }, 247500);
    ok('a smaller arrival on the receiving side is asked about too', less.status === 409 && less.body.code === 'BANK_TRANSFER_STANDS', said(less));

    const typed = await call(M.own, 'POST', '/api/books/events', { kind: 'drawings', amount_minor: 50000, date: day, paid_from: 'bank', client_ref: 'typed-' + RUN + '-d', narration: 'Typed' });
    const split = [];
    for (const n of [7, 8]) split.push(await call(M.own, 'POST', '/api/books/bank/marks', { account: main, marks: [{ act: 'accept', key: 'k-' + n, bank_line: lineRef(n), ledger: [typed.body.entry_no] }] }));
    ok('a split payment (two lines, one entry) still passes', split.every((one) => one.status === 201), said(split[1]));

    /* as a page sends it today, with no account said: this is the check that shows the double post on the code before the stop */
    const before = await moneyIn(M, savings);
    const oldFirst = await move(lineRef(9), {}, 130000);
    const oldSecond = await move(lineRef(10), {}, 130000);
    ok('with no account said, the second side is asked about and nothing is posted twice', oldFirst.status === 200 && oldSecond.status === 409 && oldSecond.body.code === 'BANK_TRANSFER_STANDS' && (await moneyIn(M, savings)) === before + 130000, said(oldSecond) + String(await moneyIn(M, savings)));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EXPECTED) { console.error('  ran ' + (pass + fail) + ' of ' + EXPECTED + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
