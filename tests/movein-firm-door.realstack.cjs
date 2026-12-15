'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day (tzsweep) */
/**
 * movein-firm-door.realstack.cjs — MOVE-IN SLICE 2, the firm-seat door: a firm seat under a live ADVISER grant runs the DRY RUN (preflight, preview) of a client's move-in, READ ONLY; the IMPORT stays the owner's (403 MOVE_IN_OWNER_ONLY,
 * requirement 7.1: held for the owner's accept, slice 3). Real Postgres as cb_app (RLS on), the real routes (routes/books.js, routes/books-grants.js) and the real grant front (middleware/books-grant.js). Only the sign-in is a stand-in.
 * Migrations b765 (move_in_import) and b866/b871 (posting, by_firm) must be applied.
 * HAND-COMPUTED  AU shops M1 (adviser_posts grant to firm P, plus an AUDITOR grant), M2 (adviser owner_approves), M3 (adviser_posts, then revoked); firm Q has NO grant. Person A is an editor of P, U a commenter of P, Z an editor of Q.
 *   1 A preflight + preview on M1: 200 each, and the import, entry and customer counts of M1 are unchanged (the dry run wrote nothing).  2 the same on M2 (owner_approves): 200.
 *   3 A import on M1 and M2 (confirm true): 403 MOVE_IN_OWNER_ONLY in words, nothing written.  4 GET /move-in/imports as adviser: 403.  5 a case, encoded or dotted variant of the preview path: refused, never the handler.
 *   6 the auditor role: preflight 403.  7 U (commenter): the dry run is refused.  8 Z (firm Q, no grant, no edge): 403 BOOKS_GRANT_*.  9 M3 revoked: 403 BOOKS_GRANT_ENDED.
 *   10 the owner path is unchanged: preflight 200, preview 200, import without confirm 400.  11 proof.imported_by: stamped { grant_id, name, firm } under a grant (a body's own value overwritten), null for the owner.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/movein-firm-door.realstack.cjs   (a SIT box's throwaway database only; the guard below refuses anything else)
 * CARD      23-connectors-and-integrations/xero-quickbooks-myob
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'moveinfirm_test_secret_at_least_32_chars_pad';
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
const RUN = 'mf' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const code = (r) => r.body && r.body.code;

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'MoveIn ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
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
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'mf-' + crypto.randomUUID() };
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const give = (P, M, extra) => call(ownerOf(M), 'POST', '/api/books-grants', { body: Object.assign({ grantee: P.id, purpose: 'move-in dry run', consent: true }, extra) });
const adv = (who, M, method, route, body) => call(who, method, '/api/books' + route, { member: M.id, role: 'adviser', body });
const day = shopToday('Australia/Sydney');

async function ledgerOn(M) {
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { period: 'quarterly', basis: 'accrual' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} });
  ok('the ledger of ' + M.tag + ' is on', on.status === 200, JSON.stringify(on));
}

const CSV = 'Account Code,Account Name,Debit,Credit\n1000,Bank,100.00,0\n3000,Capital,0,100.00\n';
const dry = () => ({ kind: 'trial_balance', source: 'xero', source_country: 'AU', as_at: day, csv: CSV, decisions: [{ incoming: 'Account Name', field: 'account' }, { incoming: 'Debit', field: 'debit' }, { incoming: 'Credit', field: 'credit' }] });
const counts = (M) => withEntity(M.id, async (h) => {
  const one = async (sql) => Number((await h.query(sql, [M.id])).rows[0].n);
  return { imports: await one('SELECT count(*)::int AS n FROM move_in_import WHERE entity_id = $1'), entries: await one('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1'), parties: await one('SELECT count(*)::int AS n FROM customer_list WHERE owner_entity_id = $1') };
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function main() {
  const P = await business('p'); const Q = await business('q'); const M1 = await business('1'); const M2 = await business('2'); const M3 = await business('3');
  for (const M of [M1, M2, M3]) await join(P, M);
  const A = await person(P, 'a', 'editor'); const U = await person(P, 'u', 'commenter'); const Z = await person(Q, 'z', 'editor');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const M of [M1, M2, M3]) await ledgerOn(M);
    const g1 = await give(P, M1, { preset: 'adviser', posting: 'adviser_posts' });
    const g1a = await give(P, M1, { preset: 'auditor' });
    const g2 = await give(P, M2, { preset: 'adviser', posting: 'owner_approves' });
    const g3 = await give(P, M3, { preset: 'adviser', posting: 'adviser_posts' });
    ok('grants given', [g1, g1a, g2, g3].every((g) => g.status === 201), JSON.stringify([g1, g1a, g2, g3].map((g) => g.status + ' ' + (g.body.code || ''))));

    const before1 = await counts(M1);
    const pf = await adv(A, M1, 'POST', '/move-in/preflight', dry());
    const pv = await adv(A, M1, 'POST', '/move-in/preview', dry());
    ok('1 the firm seat runs preflight and preview on M1: 200 each', pf.status === 200 && pv.status === 200, JSON.stringify([pf.status, pf.body, pv.status, pv.body]).slice(0, 700));
    ok('1 the dry run wrote nothing (imports, entries, parties unchanged)', same(before1, await counts(M1)), JSON.stringify([before1, await counts(M1)]));
    const pf2 = await adv(A, M2, 'POST', '/move-in/preflight', dry());
    const pv2 = await adv(A, M2, 'POST', '/move-in/preview', dry());
    ok('2 an owner_approves grant may run the dry run too: 200 each', pf2.status === 200 && pv2.status === 200, JSON.stringify([pf2.status, pv2.status, pv2.body]).slice(0, 500));

    const before3 = [await counts(M1), await counts(M2)];
    const i1 = await adv(A, M1, 'POST', '/move-in/import', Object.assign(dry(), { confirm: true }));
    const i2 = await adv(A, M2, 'POST', '/move-in/import', Object.assign(dry(), { confirm: true }));
    ok('3 the IMPORT is the owner\'s: 403 MOVE_IN_OWNER_ONLY under adviser_posts and under owner_approves, in words', [i1, i2].every((r) => r.status === 403 && code(r) === 'MOVE_IN_OWNER_ONLY' && /owner/i.test(String((r.body && r.body.detail) || ''))), JSON.stringify([i1, i2]).slice(0, 600));
    ok('3 nothing was written by the refused imports', same(before3, [await counts(M1), await counts(M2)]));

    const list = await adv(A, M1, 'GET', '/move-in/imports');
    ok('4 GET /move-in/imports is not a firm door: 403', list.status === 403, JSON.stringify(list));
    const variants = [await adv(A, M1, 'POST', '/move-in/Preview', dry()), await adv(A, M1, 'POST', '/move-in/%70review', dry()), await adv(A, M1, 'POST', '/move-in/preview/../import', dry())];
    ok('5 a case, encoded or dotted variant of the door is refused, never the handler', variants.every((r) => r.status >= 400 && r.status < 500), JSON.stringify(variants.map((r) => r.status + ' ' + code(r))));

    const aud = await call(A, 'POST', '/api/books/move-in/preflight', { member: M1.id, role: 'auditor', body: dry() });
    ok('6 the auditor role is refused the dry run (read only, not listed)', aud.status === 403, JSON.stringify(aud));
    const rev = await adv(U, M1, 'POST', '/move-in/preflight', dry());
    ok('7 a commenter seat of the firm is refused the dry run', rev.status === 403, JSON.stringify(rev));
    const other = await call(Z, 'POST', '/api/books/move-in/preflight', { member: M1.id, role: 'adviser', body: dry() });
    ok('8 another firm\'s seat (no grant, no edge) is refused: 403 BOOKS_GRANT_*', other.status === 403 && /^BOOKS_GRANT_/.test(String(code(other))), JSON.stringify(other));

    const live = await adv(A, M3, 'POST', '/move-in/preview', dry());
    const rv = await call(ownerOf(M3), 'POST', '/api/books-grants/' + g3.body.grant_id + '/revoke', { body: {} });
    const gone = await adv(A, M3, 'POST', '/move-in/preview', dry());
    ok('9 revoked grant: the dry run was 200, then 403 BOOKS_GRANT_ENDED (read live at every request)', live.status === 200 && rv.status < 300 && gone.status === 403 && code(gone) === 'BOOKS_GRANT_ENDED', JSON.stringify([live.status, rv.status, gone.status, code(gone)]));

    const op = [await call(ownerOf(M1), 'POST', '/api/books/move-in/preflight', { body: dry() }), await call(ownerOf(M1), 'POST', '/api/books/move-in/preview', { body: dry() }), await call(ownerOf(M1), 'POST', '/api/books/move-in/import', { body: dry() })];
    ok('10 the owner path is unchanged: preflight 200, preview 200, import without confirm 400', op[0].status === 200 && op[1].status === 200 && op[2].status === 400, JSON.stringify(op.map((r) => r.status + ' ' + code(r))));

    const proofs = require(path.join(API, 'lib', 'move-in-proof.js')); const reqctx = require(path.join(API, 'lib', 'reqctx.js'));
    const rec = (extra) => ({ by: A.identity_id, proof: Object.assign({ source: 'xero', company_id: null, source_country: 'AU', country_how: 'stated', kind: 'trial_balance', side: null, as_at: day, landed: { added: 0 } }, extra) });
    const stored = await reqctx.runActingFor(g1.body.grant_id, () => withEntity(M1.id, (h) => proofs.store(h, M1.id, rec({ imported_by: { name: 'Forged', firm: 'Forged' } }))), { name: A.display_name, firm: P.name });
    const plain = await withEntity(M1.id, (h) => proofs.store(h, M1.id, rec()));
    const rows = (await withEntity(M1.id, (h) => h.query("SELECT import_id, proof -> 'imported_by' AS who FROM move_in_import WHERE entity_id = $1", [M1.id]))).rows;
    const whoOf = (r) => (rows.find((x) => x.import_id === r.import_id) || {}).who;
    ok('11 a firm import is stamped { grant_id, name, firm } and a body\'s own imported_by is overwritten', stored.stored && whoOf(stored) && whoOf(stored).grant_id === g1.body.grant_id && whoOf(stored).name === A.display_name && whoOf(stored).firm === P.name, JSON.stringify([stored, rows]));
    ok('11 an owner import carries imported_by null', plain.stored && whoOf(plain) === null, JSON.stringify([plain, rows]));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
