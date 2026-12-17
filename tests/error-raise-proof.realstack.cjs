'use strict';
// @type: contract
// @guard
/**
 * tests/error-raise-proof.realstack.cjs - error capture, the codes whose raise site needs a database (lane error-capture-1217), on REAL Postgres as cb_app (RLS on), through the real routes.
 * OWNS      the proof that each code below is RAISED by its own function on real data and ANSWERED under its own code in the one error shape (request_id and type present), through the public route.
 * USES      routes/books.js · lib/bank-statement-undo.js · lib/books-pack.js; the sister file tests/error-raise-proof.test.cjs holds the database-free proofs.
 * FAILS WHEN  a code below is answered under another code, or without request_id / type, or a code is not in docs/error-codes.json.
 * Seeding: a made-up shop (identities row + the books on, the same helpers tests/bank-statement-undo.realstack.cjs uses); the states that no route builds (a held approval step, a statement entry that came from a chit,
 *   a pack row stored with no file) are written with the ADMIN url on the throwaway database only. Nothing is faked: the error comes from the api's own code.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> ADMIN_DATABASE_URL=postgres://postgres:...@<same host>/<same db> node <this file>   (toolset/sit-realstack.sh on a SIT box)
 * CARD      28-platform-and-operations/api-standard
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const hostOk = (u) => { const p = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(u || ''); return p && ALLOWED_HOSTS.test(p[2]) ? p[1] : null; };
if (hostOk(url) !== 'cb_app') { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
const ADMIN = process.env.ADMIN_DATABASE_URL || process.env.CB_OWNER_DB_URL || '';
if (!hostOk(ADMIN)) { console.error('REFUSED: needs ADMIN_DATABASE_URL (postgres role, the same throwaway db)'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'errproof_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const { shopToday } = require('./lib/shop-day.cjs');
const register = require(path.join(API, 'docs', 'error-codes.json'));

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
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'ep' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const today = shopToday(ZONE);

async function adminRun(sql, args) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: ADMIN });
  await client.connect();
  try {
    if (/^UPDATE journal_entry/.test(sql)) await client.query('SET session_replication_role = replica'); /* the books are insert-only: the seeded chit link is written on the throwaway database with the triggers off */
    return await client.query(sql, args);
  } finally { await client.end(); }
}
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Proof ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ep-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let parsed = null;
  try { parsed = await res.json(); } catch (_) { parsed = null; }
  return { status: res.status, body: parsed };
}
async function shopOf(tag, booksOn) {
  const M = await business(tag);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  if (booksOn === false) return M;
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
  ok('the ledger of ' + tag + ' is on', on.status === 200, JSON.stringify(on));
  const rows = (await withEntity(M.id, (h) => h.query('SELECT account_id, code, role FROM ledger_account WHERE entity_id = $1 AND NOT is_group ORDER BY code', [M.id]))).rows;
  const others = rows.filter((r) => r.role !== 'bank' && !/tax|gst|bas/i.test(String(r.role || '')));
  M.A = { bank: rows.find((r) => r.role === 'bank'), k1: others.find((r) => r.role === 'sales') || others[0] };
  return M;
}
async function fileOf(M, name) {
  const sha = crypto.randomBytes(32).toString('hex');
  return (await withEntity(M.id, (h) => h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source) VALUES ($1, $2, $3, $3, 'AUD', $4, $5, $6, 10, 'text/csv', 'owner') RETURNING id", [M.id, M.A.bank.account_id, today, sha, crypto.randomUUID(), name]))).rows[0].id;
}
let line = 0;
async function post(M, tag, amount, fileId) {
  line++;
  const fp = (RUN.replace(/[^0-9a-f]/g, 'a') + crypto.randomBytes(12).toString('hex')).slice(0, 24);
  const body = { narration: 'proof ' + tag, date: today, lines: [{ code: M.A.bank.code, dr_minor: amount }, { code: M.A.k1.code, cr_minor: amount }], client_ref: 'bank:' + fp + '-' + line, statement_file_id: fileId };
  const made = await call(ownerOf(M), 'POST', '/api/books/entries', body);
  return Object.assign(made, { entry_id: made.body && made.body.entry_id });
}
const undo = (M, fileId, ids) => call(ownerOf(M), 'POST', '/api/books/bank/statements/' + fileId + '/undo', { entry_ids: ids, reason: 'Wrong file' });
const codeOf = (r) => r.body && (r.body.code || (r.body.legacy && r.body.legacy.code));
/** the three checks every code gets: the status the route answers, its own code, the one shape (request_id and type), and the register */
function proves(code, status, r) {
  ok(code + ' is answered with ' + status + ' under its own code', r.status === status && codeOf(r) === code, JSON.stringify(r).slice(0, 400));
  ok(code + ' carries request_id and type (the one error shape)', !!(r.body && r.body.request_id && r.body.type), JSON.stringify(r.body || {}).slice(0, 200));
  ok(code + ' is a registered code', register.codes.some((row) => row.code === code));
}

async function main() {
  const app = express();
  app.use((req, _res, next) => { req.id = 'proof-' + crypto.randomUUID(); next(); }); /* the request id server.js stamps on every request */
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const M = await shopOf('m');

    /* UNDO_APPROVAL_HELD: an approval is waiting that would post from the file */
    const F1 = await fileOf(M, 'held.csv');
    const H1 = await post(M, 'H1', 1000, F1);
    ok('H1 posts under file F1', H1.status === 200 && !!H1.entry_id, JSON.stringify(H1.body));
    await adminRun("INSERT INTO books_action_step (action_id, store, step, kind, body, body_hash, actor_identity_id, role, grant_id) VALUES ($1, $2, 'prepared', 'journal', $3, 'h', $4, 'maker', $5)", [crypto.randomUUID(), M.id, JSON.stringify({ statement_file_id: F1 }), crypto.randomUUID(), crypto.randomUUID()]);
    proves('UNDO_APPROVAL_HELD', 409, await undo(M, F1, [H1.entry_id]));

    /* UNDO_ENTRY_FROM_CHIT: an entry of the statement came from a bill sent to the other side */
    const F2 = await fileOf(M, 'chit.csv');
    const C1 = await post(M, 'C1', 2000, F2);
    ok('C1 posts under file F2', C1.status === 200 && !!C1.entry_id, JSON.stringify(C1.body));
    await adminRun("UPDATE journal_entry SET source_ref = $1 WHERE entity_id = $2 AND entry_id = $3", ['chit:' + crypto.randomUUID(), M.id, C1.entry_id]);
    proves('UNDO_ENTRY_FROM_CHIT', 409, await undo(M, F2, [C1.entry_id]));

    /* PACK_NO_FILE: a pack built while storage was not connected has no file to download */
    const packId = crypto.randomUUID();
    await adminRun("INSERT INTO books_pack (pack_id, entity_id, kind, sha256, manifest) VALUES ($1, $2, $3, 'x', '{}'::jsonb)", [packId, M.id, 'year']);
    proves('PACK_NO_FILE', 409, await call(ownerOf(M), 'GET', '/api/books/packs/' + packId + '/file'));
  } finally { server.close(); }
}
main().then(() => { console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0); }).catch((err) => { console.log('  FAIL the run threw: ' + (err && err.stack || err)); process.exit(1); });
