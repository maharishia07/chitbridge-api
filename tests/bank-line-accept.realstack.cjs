'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-accept.realstack.cjs — FIN-255 part A: AN ACCEPTED MATCH HOLDS ITS BANK LINE, on a REAL Postgres as cb_app (RLS on), through the real routes and writer.
 * Figures (AUD, minor units): every entry is 500.00 out of the bank (50000). The bank ledger after the cases, by hand: case 1 one typed entry (500.00) · case 2 the refused post adds nothing ·
 *   case 3 undo then post adds one more (500.00) · case 5 a second typed entry is reversed and nets to nothing = 1,000.00 out.
 * Needs b971 on the database. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-accept.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankaccept_test_secret_at_least_32_chars';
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

const EXPECTED = 14; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);
const RUN = 'ba' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'd') + 'd'.repeat(24)).slice(0, 24);
const lineRef = (n) => 'bank:' + FP + '-' + n;
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ba-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank accept ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id, bridgeId, name: identity.display_name };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const claims = (M, ref) => withEntity(M.id, (h) => h.query('SELECT entry_id, accepted FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [M.id, ref])).then((r) => r.rows);
const marksOf = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM bank_rec_log WHERE entity_id = $1 AND kind = 'mark'", [M.id])).then((r) => r.rows[0].n);
const bankOut = (M) => withEntity(M.id, (h) => h.query("SELECT COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS out FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = 'bank'", [M.id])).then((r) => Number(r.rows[0].out));

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const there = await query("SELECT to_regclass('public.books_bank_line') IS NOT NULL AS there");
  if (!there.rows[0].there) throw new Error('b971 is not on this database: run migrations/b971_bank_line_claim.sql first');
  const M = await shopOf('m');
  try {
    const bank = await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank'", [M.id])).then((r) => r.rows[0].code);
    const typed = (n) => call(M.own, 'POST', '/api/books/events', { kind: 'drawings', amount_minor: 50000, date: day, paid_from: 'bank', client_ref: 'typed-' + RUN + '-' + n, narration: 'Typed ' + n });
    const post = (ref) => call(M.own, 'POST', '/api/books/events', { kind: 'drawings', amount_minor: 50000, date: day, paid_from: 'bank', client_ref: ref, narration: 'From the statement' });
    const mark = (act, ref, entryNo, key) => call(M.own, 'POST', '/api/books/bank/marks', { account: bank, marks: [Object.assign({ act, key: key || 'k-' + ref.slice(-2), bank_line: ref }, entryNo ? { ledger: [entryNo] } : {})] });

    /* 1 — accept holds the line for the entry it names */
    const first = await typed(1);
    const yes = await mark('accept', lineRef(1), first.body.entry_no);
    const held = await claims(M, lineRef(1));
    ok('an accept holds its line for that entry', yes.status === 201 && held.length === 1 && held[0].entry_id === first.body.entry_id && held[0].accepted === true, said(yes) + JSON.stringify(held));

    /* 2 — posted from a second page: refused, the entry named */
    const again = await post(lineRef(1));
    ok('posting an accepted line is refused 409 naming the entry', again.status === 409 && again.body.code === 'EVENT_REF_REUSED' && again.body.entry_no === first.body.entry_no, said(again));
    ok('and the bank is 500.00 less, once', (await bankOut(M)) === 50000, String(await bankOut(M)));

    /* 3 — undo gives the line back; it goes in once */
    const undo = await mark('undo', lineRef(1));
    ok('undo removes the accepted claim', undo.status === 201 && (await claims(M, lineRef(1))).length === 0, said(undo));
    const posted = await post(lineRef(1));
    const after = await claims(M, lineRef(1));
    ok('and the line then posts once', posted.status === 200 && after.length === 1 && after[0].accepted === false, said(posted) + JSON.stringify(after));

    /* 4 — a line that already has a posting cannot be accepted for another entry, and nothing of the request is kept */
    const marksBefore = await marksOf(M);
    const other = await mark('accept', lineRef(1), first.body.entry_no, 'k-other');
    ok('accepting a posted line for another entry is refused 409 naming the holder', other.status === 409 && other.body.code === 'EVENT_REF_REUSED' && other.body.entry_no === posted.body.entry_no, said(other));
    ok('and no mark is kept', (await marksOf(M)) === marksBefore, marksBefore + ' -> ' + (await marksOf(M)));
    const same = await mark('accept', lineRef(1), posted.body.entry_no, 'k-same');
    ok('accepting it for its own entry is taken, and the claim stays the posting\'s', same.status === 201 && (await claims(M, lineRef(1)))[0].accepted === false, said(same));
    await mark('undo', lineRef(1), null, 'k-same');
    ok('its undo leaves the posting\'s claim', (await claims(M, lineRef(1))).length === 1, JSON.stringify(await claims(M, lineRef(1))));

    /* 5 — a second accept of one line replaces the first; a reversal frees it */
    const second = await typed(5);
    await mark('accept', lineRef(5), first.body.entry_no, 'k-5a');
    const moved = await mark('accept', lineRef(5), second.body.entry_no, 'k-5b');
    ok('a later accept of the same line replaces the earlier one', moved.status === 201 && (await claims(M, lineRef(5)))[0].entry_id === second.body.entry_id, said(moved));
    await call(M.own, 'POST', '/api/books/entries/' + second.body.entry_id + '/reverse', { reason: 'test reversal' });
    ok('reversing the matched entry frees the line', (await claims(M, lineRef(5))).length === 0, JSON.stringify(await claims(M, lineRef(5))));

    /* 6 — an older page, and a name that is not a line */
    const old = await call(M.own, 'POST', '/api/books/bank/marks', { account: bank, marks: [{ act: 'accept', key: 'k-old', ledger: [first.body.entry_no] }] });
    ok('a mark without bank_line is kept and claims nothing', old.status === 201, said(old));
    const bad = await mark('accept', 'bank:nothex-1', first.body.entry_no, 'k-bad');
    ok('a bank_line of the wrong shape is refused', bad.status === 422, said(bad));
    ok('bank at the end: 1,000.00 out (typed 1, posted 1; the typed 5 was reversed)', (await bankOut(M)) === 100000, String(await bankOut(M)));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EXPECTED) { console.error('  ran ' + (pass + fail) + ' of ' + EXPECTED + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
