#!/usr/bin/env node
/**
 * tests/payroll-columns-converge-fresh-db.test.cjs — b966 on a REAL Postgres built from migrations/: a database that ran the FIRST text of b935/b957 converges to the current one (cb-db 24 Dec 2026).
 * One transaction, rolled back at the end. It takes the new columns away (the old shape), runs b966's body and asks:
 *   1 on empty tables the columns and CHECKs are the current ones again · 2 a second run changes nothing ·
 *   3 an old pay run line stops the file (its currency is never assumed) and the shape is left as it was · 4 once the currency is stated by hand the file completes ·
 *   5 the line is still insert-only · 6 an employee_pay row with no rate_currency stops the file · 7 MUTANT: without the stop, the file would fail with a bare database error.
 * CI job `fresh-db` sets CB_FRESH_DB_URL; without it the file is skipped, exit 0 (the guards job has no DB).
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - payroll-columns-converge-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exitCode = 0; return; }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
const FILE = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b966_payroll_columns_converge.sql'), 'utf8').replace(/\r/g, '');
const BODY = FILE.replace(/^(BEGIN|COMMIT);$/gm, '');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
/** run sql in a savepoint and roll it back; the error message when the database refused it, else '' */
async function refusal(db, sql, args) {
  await db.query('SAVEPOINT attempt');
  try { await db.query(sql, args); await db.query('ROLLBACK TO attempt'); return ''; } catch (err) { await db.query('ROLLBACK TO attempt'); return err.message; }
}
/** every column and constraint of the two tables, as one comparable text */
async function shape(db) {
  const found = await db.query(`SELECT c.relname || ' col ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull AS line FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relname IN ('pay_run_line', 'employee_pay') AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT c.relname || ' con ' || k.conname || ' ' || pg_get_constraintdef(k.oid) FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE c.relname IN ('pay_run_line', 'employee_pay') ORDER BY 1`);
  return found.rows.map((row) => row.line).join('\n');
}
/** the shape the FIRST texts of b935 and b957 made */
const TO_FIRST_TEXT = `
  ALTER TABLE pay_run_line DROP CONSTRAINT pay_run_line_deduction_items, DROP CONSTRAINT pay_run_line_amounts, DROP CONSTRAINT pay_run_line_currency;
  ALTER TABLE pay_run_line DROP COLUMN currency, DROP COLUMN deductions_minor, DROP COLUMN deduction_items;
  ALTER TABLE pay_run_line ADD CONSTRAINT pay_run_line_amounts CHECK (gross_minor > 0 AND withheld_minor >= 0 AND withheld_minor <= gross_minor AND super_minor >= 0 AND net_minor = gross_minor - withheld_minor);
  DROP FUNCTION pay_run_line_items_sum(jsonb);
  ALTER TABLE employee_pay DROP COLUMN rate_currency;`;
/** an old-shape line with its journal entry (NZD) */
async function seedOldRun(db, entity, entry) {
  await db.query(`INSERT INTO journal_entry (entry_id, entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor) VALUES ($1, $2, 'T/1', current_date, '2026', 1, 'payroll', 'NZD', 100000)`, [entry, entity]);
  await db.query(`INSERT INTO pay_run_line (entity_id, entry_id, person_key, person_name, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor)
    VALUES ($1, $2, 'ava', 'ava', 'wages', current_date, current_date, (current_date + interval '7 years')::date, 100000, 10000, 12000, 90000)`, [entity, entry]);
}
/** what the stop message asks the owner to do; the currency comes with the column's default so no row is updated */
const STATE_BY_HAND = `ALTER TABLE pay_run_line ADD COLUMN currency text NOT NULL DEFAULT 'NZD'; ALTER TABLE pay_run_line ALTER COLUMN currency DROP DEFAULT;`;
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const entity = crypto.randomUUID(), entry = crypto.randomUUID();
    await db.query('BEGIN');
    const current = await shape(db);
    await db.query(TO_FIRST_TEXT);
    await db.query('SAVEPOINT first_text');
    await db.query(BODY);
    ok('1 empty tables: columns and CHECKs are the current ones', (await shape(db)) === current);
    await db.query(BODY);
    ok('2 a second run changes nothing', (await shape(db)) === current);
    await db.query('ROLLBACK TO first_text');
    await seedOldRun(db, entity, entry);
    const old = await shape(db);
    const stop = await refusal(db, BODY);
    ok('3 an old line stops the file and leaves the shape as it was', /without currency/.test(stop) && (await shape(db)) === old, stop);
    const mutant = await refusal(db, BODY.replace(/^ +RAISE EXCEPTION 'b966: pay_run_line has rows.*$/m, 'NULL;'));
    ok('7 MUTANT: without the stop the database refuses with its own bare error', /null values/i.test(mutant), mutant);
    await db.query(STATE_BY_HAND);
    await db.query(BODY);
    ok('4 once the currency is stated the file completes', (await shape(db)) === current);
    ok('5 the line is still insert-only', /insert-only/i.test(await refusal(db, 'UPDATE pay_run_line SET net_minor = net_minor WHERE entity_id = $1', [entity])));
    await db.query('ROLLBACK TO first_text');
    await db.query(`INSERT INTO employee_pay (entity_id, person_id, pay_basis, rate_minor, frequency, start_date, updated_by) VALUES ($1, $1, 'hourly', 3000, 'weekly', current_date, $1)`, [entity]);
    ok('6 a rate with no currency stops the file', /without rate_currency/.test(await refusal(db, BODY)));
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (err) { console.log('  rollback: ' + err.message); }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
