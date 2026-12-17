#!/usr/bin/env node
/**
 * tests/p1-db-1216-fresh-db.test.cjs — walk 16 Dec 2026 rows 5 and 7, on a REAL Postgres built from migrations/ alone.
 * Row 5  signup_context is append-only for cb_app (b265: ONE INSERT policy). The sign-up INSERT must store as cb_app WITHOUT `RETURNING` and carry country_source itself;
 *        `RETURNING` and a later UPDATE are refused/empty under forced RLS — the proof the route must not use them.
 * Row 7  b941: ops.identities_governed_count / ops.identities_public_under exist after the chain, cb_app (only) may execute them, and they count under the shop binding (SECURITY DEFINER).
 * Run: CB_FRESH_DB_URL=postgres://… node tests/p1-db-1216-fresh-db.test.cjs   (no URL → skipped, exit 0: the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) console.log('  - p1-db-1216-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks');
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
/** run `sql` inside a savepoint; resolve to { rows } or { code } (the SQLSTATE) and roll the savepoint back */
async function probe(db, sql, params) {
  await db.query('SAVEPOINT p');
  try { const r = await db.query(sql, params); await db.query('ROLLBACK TO p'); return { rows: r.rows, rowCount: r.rowCount }; }
  catch (err) { await db.query('ROLLBACK TO p'); return { code: err.code }; }
}
(async () => {
  if (!URL) return;
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const tag = 'p1db' + crypto.randomBytes(3).toString('hex');
    const id = (await db.query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, status, catalogue_visibility)
                                VALUES ($1, 'P1 db shop', 'entity', 'AU', 'AUD', $2, 'active', 'public') RETURNING identity_id`, ['B' + tag, tag + '.shop'])).rows[0].identity_id;

    // ── row 7: the doors exist, are granted to cb_app only, and count ──────────────────────────────────────────────
    const fns = (await db.query("SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND p.proname IN ('identities_governed_count','identities_public_under') AND p.prosecdef ORDER BY 1")).rows.map((r) => r.proname);
    ok('b941: both ops count functions exist as SECURITY DEFINER', fns.length === 2, JSON.stringify(fns));
    const gr = (await db.query("SELECT has_function_privilege('cb_app','ops.identities_public_under(text)','EXECUTE') AS app, has_function_privilege('public','ops.identities_public_under(text)','EXECUTE') AS pub, has_function_privilege('cb_app','ops.identities_governed_count(uuid)','EXECUTE') AS app2")).rows[0];
    ok('b941: cb_app may execute them, PUBLIC may not', gr.app && gr.app2 && !gr.pub, JSON.stringify(gr));
    await db.query('SET LOCAL ROLE cb_app');
    const counted = await probe(db, 'SELECT ops.identities_public_under($1) AS n', [tag]);
    ok('b941: as cb_app (no shop bound) the public count sees the planted shop (definer bypasses RLS)', counted.rows && counted.rows[0].n === 1, JSON.stringify(counted));
    const none = await probe(db, 'SELECT ops.identities_public_under($1) AS n', ['no_such_handle_' + tag]);
    ok('b941: an unknown handle counts 0, not an error', none.rows && none.rows[0].n === 0, JSON.stringify(none));

    // ── row 5: signup_context is append-only; the route's INSERT must work within that ─────────────────────────────
    const cols = '(identity_id, claimed_country, claimed_currency, claimed_timezone, claimed_locale, claimed_languages, device, ip, user_agent, agreed_at, country_source)';
    const vals = "VALUES ($1, 'AU', 'AUD', 'Australia/Sydney', 'en-AU', '[]'::jsonb, '{}'::jsonb, '127.0.0.1', 'ua', now(), 'chosen')";
    const plain = await probe(db, 'INSERT INTO signup_context ' + cols + ' ' + vals, [id]);
    ok('row 5: cb_app INSERT (country_source included, no RETURNING) is stored', !plain.code && plain.rowCount === 1, JSON.stringify(plain));
    const returning = await probe(db, 'INSERT INTO signup_context ' + cols + ' ' + vals + ' RETURNING signup_context_id', [id]);
    ok('row 5: the same INSERT with RETURNING is refused by RLS (42501) — why the route must not use it', returning.code === '42501', JSON.stringify(returning));
    const read = await probe(db, 'SELECT count(*)::int AS n FROM signup_context', []);
    ok('row 5: cb_app still cannot read the evidence back (append-only kept)', read.code === '42501' || (read.rows && read.rows[0].n === 0), JSON.stringify(read));
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
