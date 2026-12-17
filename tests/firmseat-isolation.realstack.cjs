'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day (tzsweep) */
/**
 * tests/firmseat-isolation.realstack.cjs — REQ-FIRM-SEAT-WRONG-DOCUMENT slice 1, T6/T7 on a REAL Postgres as cb_app (RLS on), through the real routes and the real grant front (as adviser-bank.realstack).
 * An accountant firm P holds an ADVISER grant on two client books A and B. Each client's account number sits in its OWN vault on the server (lib/profile saveVault), never on a device.
 * HAND-COMPUTED  A holds ...11111111 (tail 1111), B holds ...22222222 (tail 2222); the statement S-A is an OFX that carries A's ACCTID, 1 Oct to 31 Oct.
 *   1 the accountant loads S-A into B (X-Books-For B): 422 ACCOUNT_NOT_THIS_BOOK, words name B and ****1111/****2222 and never A; the statements box of B stays empty.
 *   2 the same from the OWNER of B (no firm): the same 422 (every seat).   3 B's access history holds one bank_statement_refused row per refusal (2), by the person, masked, no full number, no file name; A's holds none.
 *   4 the accountant loads S-A into A: 201, kept (the right book still works).   5 the owner of A loading it again: ALREADY_IN_BOX 409 (not a wrong-account refusal).   6 no journal entry in A or B.
 * Migrations b872, b866 and b946 must be applied. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/firmseat-isolation.realstack.cjs   (a SIT box's throwaway database only; the guard below refuses anything else)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.VAULT_ENC_KEY = process.env.VAULT_ENC_KEY || '1f'.repeat(32); /* a made-up key for the throwaway database: the vault is sealed, saveVault fails closed without one */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firmseat_isolation_secret_at_least_32_chars_pad';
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
  if (who.identity_type === 'actor' && /^[0-9a-f-]{36}$/i.test(String(who.identity_id))) {
    const row = (await query('SELECT break_status, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    if (!row || ['removed', 'deactivated'].includes(row.break_status)) return res.status(401).json({ code: 'ACCESS_REVOKED' });
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'fs' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const code = (r) => r.body && r.body.code;

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'FirmSeat ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function person(biz, tag, level) {
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, true, true, 'act') RETURNING identity_id, display_name", [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
let base = '';
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'fs-' + crypto.randomUUID() };
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const give = (P, M, extra) => call(ownerOf(M), 'POST', '/api/books-grants', { body: Object.assign({ grantee: P.id, purpose: 'bank reconciliation', consent: true }, extra) });
const adv = (who, M, method, route, body) => call(who, method, '/api/books' + route, { member: M.id, role: 'adviser', body });
void shopToday;

async function ledgerOn(M) {
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} });
  ok('the ledger of ' + M.tag + ' is on', on.status === 200, JSON.stringify(on));
}
const bankCodeOf = async (M) => { const a = (await call(ownerOf(M), 'GET', '/api/books/accounts')).body; const l = a.accounts || a.rows || a; return (l.find((x) => x.role === 'bank') || {}).code; };

const NUM_A = '062000' + '11111111', NUM_B = '062000' + '22222222'; /* made up */
const OFX = '<OFX><BANKACCTFROM><BANKID>062000</BANKID><ACCTID>' + NUM_A + '</ACCTID></BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNAMT>-10.00</TRNAMT><DTPOSTED>20261001</DTPOSTED></STMTTRN></BANKTRANLIST></OFX>';
const vaultOf = (number) => ({ sections: [{ type: 'bank', label: 'Bank', rows: [{ name: 'Account no.', value: number, tag: 'account_no' }] }] });
const statementBody = (bankCode) => ({ account: bankCode, period_from: '2026-10-01', period_to: '2026-10-31', currency: 'AUD', sha256: crypto.createHash('sha256').update(OFX, 'utf8').digest('hex'), name: 'statement.ofx', text: OFX });
const filesOf = (M) => withEntity(M.id, (h) => h.query('SELECT id FROM bank_statement_file WHERE entity_id = $1', [M.id])).then((r) => r.rows);
const refusalsOf = (M) => withEntity(M.id, (h) => h.query("SELECT changed_by, reason, after_value FROM access_events WHERE entity_id = $1 AND action = 'bank_statement_refused'", [M.id])).then((r) => r.rows);
const entryCount = (M) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id])).then((r) => r.rows[0].n);

async function main() {
  const P = await business('p'); const A = await business('a'); const B = await business('b');
  for (const M of [A, B]) await join(P, M);
  const who = await person(P, 'x', 'editor');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const M of [A, B]) await ledgerOn(M);
    const profile = require(path.join(API, 'lib', 'profile.js'));
    await profile.saveVault(A.id, vaultOf(NUM_A), { trusted: true });
    await profile.saveVault(B.id, vaultOf(NUM_B), { trusted: true });
    const gA = await give(P, A, { preset: 'adviser', posting: 'adviser_posts' }); const gB = await give(P, B, { preset: 'adviser', posting: 'adviser_posts' });
    ok('grants given on both clients', gA.status === 201 && gB.status === 201, JSON.stringify([gA, gB]));
    const bankA = await bankCodeOf(A), bankB = await bankCodeOf(B);

    const wrong = await adv(who, B, 'POST', '/bank/statement-files', statementBody(bankB));
    ok('1 client A\'s statement into client B\'s book by the same accountant: 422 ACCOUNT_NOT_THIS_BOOK', wrong.status === 422 && code(wrong) === 'ACCOUNT_NOT_THIS_BOOK', JSON.stringify(wrong));
    const said = JSON.stringify(wrong.body);
    ok('1 the words name B and the masked tails, never A or a full number', said.includes(B.name) && said.includes('****1111') && said.includes('****2222') && !said.includes(A.name) && !said.includes(NUM_A) && !said.includes(NUM_B), said);
    ok('1 B\'s statements box stays empty', (await filesOf(B)).length === 0);

    const ownerWrong = await call(ownerOf(B), 'POST', '/api/books/bank/statement-files', { body: statementBody(bankB) });
    ok('2 the OWNER of B loading the same file meets the same refusal', ownerWrong.status === 422 && code(ownerWrong) === 'ACCOUNT_NOT_THIS_BOOK', JSON.stringify(ownerWrong));

    const rows = await refusalsOf(B);
    const all = JSON.stringify(rows);
    ok('3 B\'s access history holds one refusal row per attempt (2): masked, no full number, no file name', rows.length === 2 && all.includes('****1111') && !all.includes(NUM_A) && !all.includes('statement.ofx') && rows.some((r) => r.changed_by === who.identity_id), all.slice(0, 600));
    ok('3 A\'s history holds none (the other client sees nothing)', (await refusalsOf(A)).length === 0);

    const right = await adv(who, A, 'POST', '/bank/statement-files', statementBody(bankA));
    ok('4 the same file into its own book A by the accountant: 201 kept', right.status === 201, JSON.stringify(right));
    const again = await call(ownerOf(A), 'POST', '/api/books/bank/statement-files', { body: statementBody(bankA) });
    ok('5 the owner of A loading it again is ALREADY_IN_BOX 409, not a wrong-account refusal', again.status === 409 && code(again) === 'ALREADY_IN_BOX', JSON.stringify(again));
    ok('6 books unchanged: no journal entry in A or B from any of it', (await entryCount(A)) === 0 && (await entryCount(B)) === 0);
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
