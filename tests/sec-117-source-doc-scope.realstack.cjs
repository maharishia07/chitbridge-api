'use strict';
/**
 * tests/sec-117-source-doc-scope.realstack.cjs — SEC-117 P1-4 follow-up: the auditor's source-document read, proved on a REAL Postgres as the app role (RLS on), not on a fake handle.
 * Firm F holds an auditor grant on client C. X is a source document linked to an entry of F's OWN books (the "same document in the firm entity" case: the grant seat holds the id of F's document), Y is linked to an entry of C's books.
 *   1  isSourceOf(C, Y) is true; isSourceOf(C, X) is false (X is F's, not C's); isSourceOf(F, X) is true (the test is entity-scoped, not a global lookup)
 *   1b the same SQL on the OWNER connection (row security bypassed): the entity condition alone refuses the other shop's chit
 *   2  the real middleware sourceLinked (routes/chits.js) under the grant: Y passes to the route; X and an id that exists nowhere both answer the one 404 NOT_FOUND, byte-equal bodies (no oracle)
 *   3  a seat with NO grant on C (firm G) naming C in X-Books-For is refused by the grant look: 403 BOOKS_GRANT_NONE, before any chit is read.
 *      No X-Books-For at all is the owner path (routes/chits.js sourceLinked: `if (!req.acting_for_grant) return next()`): the chit read is then the caller's own copy under RLS and the rail's rule, not this middleware.
 * Run: ADMIN=postgres://postgres:...@host/db APP=postgres://cb_app:...@host/db node tests/sec-117-source-doc-scope.realstack.cjs   (CI: the realstack step; without ADMIN/APP: skipped, exit 0)
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 */
const assert = require('assert');
const crypto = require('crypto');
const ADMIN = process.env.ADMIN || process.env.CB_OWNER_DB_URL, APP = process.env.APP || process.env.DATABASE_URL;
if (!ADMIN || !APP) { console.log('skipped: needs ADMIN and APP (a throwaway migrated database)'); process.exit(0); }
process.env.DATABASE_URL = APP;
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const { Client } = require('pg');
const net = require(path.join(API, 'src', 'services', 'network'));
const grants = require(path.join(API, 'lib', 'books-grant'));
const evidence = require(path.join(API, 'lib', 'books-evidence'));
const { withEntity } = require(path.join(API, 'db'));
const uuid = () => crypto.randomUUID();
let pass = 0;
const ok = (what, cond, info) => { assert.ok(cond, what + (info ? ' :: ' + info : '')); pass++; console.log('  ok   ' + what); };

/** the real middleware: the `sourceLinked` layer of GET /:chit_id in routes/chits.js, found by name on the router */
function sourceLinkedLayer() {
  const router = require(path.join(API, 'routes', 'chits'));
  const layer = router.stack.find((l) => l.route && l.route.path === '/:chit_id' && l.route.methods.get);
  const mw = layer.route.stack.map((s) => s.handle).find((h) => h.name === 'sourceLinked');
  assert.ok(mw, 'GET /:chit_id carries the sourceLinked middleware');
  return mw;
}
/** run it with a grant-acting request for client C and a chit id: { next, status, body } */
async function runIt(mw, client, chitId) {
  const out = { next: false, status: null, body: null };
  const res = { locals: {}, status(s) { out.status = s; return this; }, set() { return this; }, getHeader() { return undefined; }, json(b) { out.body = JSON.stringify(b); return this; } };
  const req = { acting_for_grant: 'g-1', identity: { identity_id: client, parent_entity_id: null }, params: { chit_id: chitId }, id: 'r1', headers: {}, method: 'GET', originalUrl: '/api/chits/' + chitId, baseUrl: '', get() { return undefined; } };
  await mw(req, res, (err) => { if (err) throw err; out.next = true; });
  return out;
}

(async () => {
  const admin = new Client({ connectionString: ADMIN });
  await admin.connect();
  const q = (sql, params) => admin.query(sql, params);
  const run = crypto.randomBytes(4).toString('hex');
  const business = async (tag) => {
    const id = (await q("INSERT INTO identities (bridge_id, display_name, country) VALUES ($1,$2,'AU') RETURNING identity_id", ['BR-SD117-' + run + tag, 'SD117 ' + tag])).rows[0].identity_id;
    return { id, node: await net.nodeOf(id, { ensure: true }) };
  };
  let n = 0;
  const entry = (shop, chit) => q(`INSERT INTO journal_entry (entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor, source_chit_id) VALUES ($1,$2,'2026-11-10','FY2026-27',5,'sale','AUD',10000,$3)`, [shop.id, 'SD117-' + run + '-' + (++n), chit]);
  let F, C, G;
  try {
    F = await business('F'); C = await business('C'); G = await business('G');
    await q("INSERT INTO cb_edge (parent_id, child_id, type, state) VALUES ($1,$2,'agency','active')", [F.node.id, C.node.id]);
    await q(`INSERT INTO books_access_grant (grantor_entity, grantee_entity, preset, purpose, granted_by, granted_at, expires_at) VALUES ($1,$2,'auditor','source scope test',$1, now() - interval '10 days', now() + interval '300 days')`, [C.id, F.id]);
    const X = uuid(), Y = uuid(), NONE = uuid();
    await entry(F, X); await entry(C, Y);

    /* 1 the one enforcer, in the real SQL, as the app role */
    const is = (shop, chit) => withEntity(shop.id, (db) => evidence.isSourceOf(db, shop.id, chit));
    ok('1 Y (an entry of C) is a source of C', (await is(C, Y)) === true);
    ok('1 X (an entry of the FIRM) is not a source of C', (await is(C, X)) === false);
    ok('1 X is a source of F: the test is scoped to the entity, not a global lookup', (await is(F, X)) === true);
    ok('1 an id that exists nowhere is not a source of C', (await is(C, NONE)) === false);

    /* 1b the SQL's OWN entity condition, with row security OFF (the owner connection, BYPASSRLS): the second wall proved on its own, so a mutation of `j.entity_id = $1` cannot hide behind RLS */
    const linkedAsOwner = async (shop, chit) => (await q('SELECT ' + evidence.sourceOfSql('$1', '$2::uuid') + ' AS linked', [shop.id, chit])).rows[0].linked;
    ok('1b owner role, no RLS: Y is a source of C (the control)', (await linkedAsOwner(C, Y)) === true);
    ok("1b owner role, no RLS: the FIRM's X is not a source of C (the entity condition alone refuses)", (await linkedAsOwner(C, X)) === false);
    ok("1b owner role, no RLS: C's Y is not a source of the FIRM", (await linkedAsOwner(F, Y)) === false);
    ok('1b owner role, no RLS: an id that exists nowhere is not a source of C', (await linkedAsOwner(C, NONE)) === false);

    /* 2 the real middleware: one 404, the same bytes */
    const mw = sourceLinkedLayer();
    const good = await runIt(mw, C.id, Y), other = await runIt(mw, C.id, X), none = await runIt(mw, C.id, NONE);
    ok('2 the linked chit Y passes to the route', good.next === true && good.status === null);
    ok('2 the firm-only chit X answers 404 NOT_FOUND and never reaches the route', other.next === false && other.status === 404 && /NOT_FOUND/.test(other.body), other.body);
    ok('2 the answer for X is byte-equal to the answer for a chit that does not exist (no oracle)', other.status === none.status && other.body === none.body, other.body + ' vs ' + none.body);

    /* 3 a seat with no grant on C is refused by the look */
    const look = await grants.look(G.id, C.id, { actor: uuid(), actor_name: 'G owner', owner: true, manager: true, role: 'auditor', pattern: 'GET /api/chits/:id', method: 'GET', listed: true, query_shape: null, bank_write: false });
    ok('3 firm G holds no grant on C: the look refuses (BOOKS_GRANT_NONE, 403)', look && look.allowed !== true && look.code === 'BOOKS_GRANT_NONE' && look.status === 403, JSON.stringify(look));
    console.log('\n' + pass + ' passed, 0 failed');
  } finally {
    try { await q('DELETE FROM books_access_grant WHERE grantee_entity = $1', [F && F.id]); } catch (_) { /* the books are insert-only */ }
    await admin.end();
  }
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e); process.exit(1); });
