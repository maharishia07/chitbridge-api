#!/usr/bin/env node
/**
 * tests/bank-evidence-fresh-db.test.cjs — b916 on a REAL Postgres built from migrations/ (walk AU-R5 P1, 28 Nov 2026).
 * Asks the database itself: statement_to (date) and open_lines (integer) exist on bank_rec_log and are NULLABLE; open_lines refuses a negative; bank_rec_log is still forced-RLS and insert-only for cb_app;
 * a statement row inserted WITHOUT the two columns (an older api) reads back NULL and NULL, and one WITH them reads back what was written.
 * Run: CB_FRESH_DB_URL=postgres://… node tests/bank-evidence-fresh-db.test.cjs   (no URL → skipped, exit 0: the guards job has no DB; the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - bank-evidence-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exit(0); }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const cols = (await db.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name IN ('statement_to', 'open_lines')")).rows;
    const by = Object.fromEntries(cols.map((c) => [c.column_name, c]));
    ok('statement_to is a nullable date', by.statement_to && by.statement_to.data_type === 'date' && by.statement_to.is_nullable === 'YES', JSON.stringify(by.statement_to));
    ok('open_lines is a nullable integer', by.open_lines && by.open_lines.data_type === 'integer' && by.open_lines.is_nullable === 'YES', JSON.stringify(by.open_lines));
    const rls = (await db.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rec_log'::regclass")).rows[0];
    ok('bank_rec_log still has RLS enabled and forced', rls && rls.relrowsecurity && rls.relforcerowsecurity);
    const upd = (await db.query("SELECT has_table_privilege('cb_app', 'public.bank_rec_log', 'UPDATE') AS u")).rows[0].u;
    ok('cb_app still cannot UPDATE the log', upd === false);
    const entity = crypto.randomUUID(), account = crypto.randomUUID();
    await db.query('BEGIN');
    const base = "INSERT INTO bank_rec_log (entity_id, account_id, kind, file_hash, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied";
    await db.query(base + ") VALUES ($1, $2, 'statement', 'old', '2026-10-01', '2026-10-25', 0, 100, 100, 0, 'AUD', true)", [entity, account]);
    await db.query(base + ", statement_to, open_lines) VALUES ($1, $2, 'statement', 'new', '2026-10-01', '2026-10-25', 0, 100, 100, 0, 'AUD', true, '2026-10-25', 0)", [entity, account]);
    const got = (await db.query("SELECT file_hash, statement_to::text AS statement_to, open_lines FROM bank_rec_log WHERE entity_id = $1 ORDER BY seq", [entity])).rows;
    ok('a row written without the figures (older api) reads NULL and NULL', got[0] && got[0].statement_to === null && got[0].open_lines === null, JSON.stringify(got[0]));
    ok('a row written with them reads them back', got[1] && got[1].statement_to === '2026-10-25' && got[1].open_lines === 0, JSON.stringify(got[1]));
    let refused = false;
    await db.query('SAVEPOINT s');
    try { await db.query(base + ", open_lines) VALUES ($1, $2, 'statement', 'neg', '2026-10-01', '2026-10-25', 0, 100, 100, 0, 'AUD', true, -1)", [entity, account]); } catch (err) { refused = true; }
    await db.query('ROLLBACK TO s');
    ok('a negative open_lines is refused by the database', refused);
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
