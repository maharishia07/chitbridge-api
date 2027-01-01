'use strict';
/**
 * tests/bank-signed-statement.realstack.cjs - the owner's rule of 1 Jan 2027: signed belongs to the statement that was signed, never to a span of days. Real Postgres as cb_app (RLS on), through the real routes.
 * OWNS      the proof that a statement kept after a sign-off of its days is open: counted, said on the To do row, and holding the next sign-off until it is answered; the old sign-off stays.
 * USES      lib/books-todo-bank-lines.js (covered, lineCounts) · lib/bank-rec-reopen.js (signedSpansSql) · lib/bank-rec-signoff.js (otherStatementsAnswered)
 * FAILS WHEN  the days alone decide "signed" again, or the sign-off's or the statement's own time is not read.
 * HAND FIGURES (AUD minor units): books 125000, the statement of two days ago to today signed at 125000. A second statement of today is kept after it with ONE new line of 30000:
 *   1 line to answer; the next sign-off is refused BANK_LINES_UNMATCHED; the line posted (books 155000) and counted 0, the second statement signs at 155000.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-signed-statement.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const hostOk = (u) => { const p = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(u || ''); return p && ALLOWED_HOSTS.test(p[2]) ? p[1] : null; };
if (hostOk(url) !== 'cb_app') { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'banksigned_test_secret_at_least_32_chars_p';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const { shopToday } = require('./lib/shop-day.cjs');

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
const Lines = require(path.join(API, 'lib', 'books-todo-bank-lines'));
const EXPECTED = 14; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'bg' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const today = shopToday(ZONE);
const twoAgo = new Date(Date.parse(today + 'T00:00:00Z') - 2 * 86400000).toISOString().slice(0, 10);
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bg-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let parsed = null;
  try { parsed = await res.json(); } catch (_) { parsed = null; }
  return { status: res.status, body: parsed };
}
const codeOf = (r) => r.body && (r.body.code || (r.body.legacy && r.body.legacy.code));
const sha = () => crypto.randomBytes(32).toString('hex');

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-statement-count.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Signed ' + RUN, bridgeId.toLowerCase()]);
    const id = identity.identity_id;
    await net.nodeOf(id, { ensure: true });
    const owner = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    await withEntity(id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, id));
    const on = await call(owner, 'POST', '/api/books/enable', {});
    ok('the ledger is on', on.status === 200, JSON.stringify(on));
    const rows = (await withEntity(id, (h) => h.query('SELECT account_id, code, role FROM ledger_account WHERE entity_id = $1 AND NOT is_group ORDER BY code', [id]))).rows;
    const bank = rows.find((r) => r.role === 'bank'), sales = rows.find((r) => r.role === 'sales');
    const post = (minor) => call(owner, 'POST', '/api/books/entries', { narration: 'money in', date: today, lines: [{ code: bank.code, dr_minor: minor }, { code: sales.code, cr_minor: minor }] });
    const keep = async (name, from, hash) => (await withEntity(id, (h) => h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source) VALUES ($1, $2, $3, $4, 'AUD', $5, $6, $7, 10, 'text/csv', 'owner') RETURNING id", [id, bank.account_id, from, today, hash, crypto.randomUUID(), name]))).rows[0].id;
    const count = (file, n) => call(owner, 'POST', '/api/books/bank/statement-files/' + file + '/count', { open_lines: n });
    const toAnswer = () => withEntity(id, (h) => Lines.lineCounts(h, id));
    const todoRow = (counts) => { const out = []; Lines.addBankLines((kind, n, words) => out.push({ kind, n, words }), counts); return out; };
    const signNow = (from, minor, hash) => call(owner, 'POST', '/api/books/bank/statements', { account: bank.code, period_from: from, period_to: today, opening_minor: 0, closing_bank_minor: minor, closing_books_minor: minor, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: hash });
    const signedRows = () => withEntity(id, (h) => h.query("SELECT seq FROM bank_rec_log WHERE entity_id = $1 AND kind = 'statement' ORDER BY seq", [id])).then((r) => r.rows.map((row) => String(row.seq)));

    ok('125000 is posted', (await post(125000)).status === 200);
    const firstSha = sha(), laterSha = sha();
    const first = await keep('first.csv', twoAgo, firstSha);
    await count(first, 0);
    const signed = await signNow(twoAgo, 125000, firstSha);
    ok('the statement of two days ago to today signs off at 125000', signed.status === 201, JSON.stringify(signed.body));
    const before = await toAnswer();
    ok('nothing to answer after it, no To do row', before.open === 0 && todoRow(before).length === 0, JSON.stringify(before));
    const old = await signedRows();

    const later = await keep('later.csv', today, laterSha);
    const counted = await count(later, 1);
    ok('a statement of today kept after the sign-off takes its count 1', counted.status === 200, JSON.stringify(counted.body));
    const after = await toAnswer();
    ok('its one line is to answer', after.open === 1 && after.uncounted === 0, JSON.stringify(after));
    ok('the To do row says it', todoRow(after).length === 1 && todoRow(after)[0].n === 1 && /^1 bank line is still to answer\./.test(todoRow(after)[0].words), JSON.stringify(todoRow(after)));
    const laterMonth = new Date(Date.parse(today + 'T00:00:00Z') + 62 * 86400000).toISOString().slice(0, 7);
    const page = await call(owner, 'GET', '/api/books/bank/statement-files?months=1&to=' + laterMonth);
    const keptIds = ((page.body && page.body.kept) || []).map((one) => one.id);
    ok('a page of later months still carries it as an older unsigned statement, and not the signed one', keptIds.includes(later) && !keptIds.includes(first), JSON.stringify([page.status, keptIds, later, first]));
    const held = await signNow(today, 125000, sha());
    ok('the next sign-off is held: BANK_LINES_UNMATCHED', held.status === 409 && codeOf(held) === 'BANK_LINES_UNMATCHED', JSON.stringify(held.body));
    ok('the old sign-off stays', old.length === 1 && (await signedRows()).join() === old.join(), JSON.stringify([old, await signedRows()]));

    ok('the new line, 30000, is posted', (await post(30000)).status === 200);
    await count(later, 0);
    const done = await toAnswer();
    ok('answered: nothing left, the row goes', done.open === 0 && done.uncounted === 0 && todoRow(done).length === 0, JSON.stringify(done));
    const second = await signNow(today, 155000, laterSha);
    ok('and the later statement signs at 155000; both sign-offs stand', second.status === 201 && (await signedRows()).length === 2, JSON.stringify(second.body));

    const ownSha = sha();
    const onDevice = await signNow(today, 155000, ownSha.slice(0, 16));
    ok('a sign-off made of a file before it is kept', onDevice.status === 201, JSON.stringify(onDevice.body));
    await count(await keep('device.csv', today, ownSha), 1);
    const mine = await toAnswer();
    ok('the file it names stays signed when kept afterwards', mine.open === 0, JSON.stringify(mine));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  if (fail === 0 && pass < EXPECTED) { console.log('FAIL: only ' + pass + ' checks ran, ' + EXPECTED + ' expected'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((err) => { console.error('bank-signed-statement.realstack FAILED', err && err.stack || err); process.exit(1); });
