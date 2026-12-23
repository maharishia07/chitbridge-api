#!/usr/bin/env node
/**
 * tests/pay-run-line-fresh-db.test.cjs — b935 pay_run_line on a REAL Postgres built from migrations/ (PPL-52, cb-db re-check 7 Dec 2026).
 * The ONLY delete path of payroll records is ops.f_pay_run_line_purge() (rows past retain_until). Asked of the database itself, each in a rolled-back transaction:
 *   1 the purge deletes a row past retention and KEEPS one inside it · 2 an UPDATE is refused · 3 a direct DELETE is refused (even of a past-retention row) ·
 *   4 a hand-set flag does not let an in-retention row go · 5 cb_app can neither call the purge nor delete · 6 the retention CHECK refuses retain_until under period_to + 7 years ·
 *   7 MUTANT: the same guard with its retain_until condition removed lets the in-retention row go, so check 4 would fail against it (the mutation is rolled back).
 * Run: CB_FRESH_DB_URL=postgres://… node tests/pay-run-line-fresh-db.test.cjs   (no URL → skipped, exit 0: the guards job has no DB; the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - pay-run-line-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exitCode = 0; return; }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
const ROW = 'INSERT INTO pay_run_line (entity_id, entry_id, currency, person_key, person_name, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor) VALUES ($1, $2, \'AUD\', $3, $3, \'wages\', $4::date, $4::date, ($4::date + interval \'7 years\')::date, 100000, 10000, 12000, 90000)';
/** run one statement in a savepoint; true when the database refused it (the savepoint is rolled back either way) */
async function refused(db, sql, args) {
  await db.query('SAVEPOINT attempt');
  try { await db.query(sql, args || []); await db.query('ROLLBACK TO attempt'); return false; } catch (err) { await db.query('ROLLBACK TO attempt'); return true; }
}
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const entity = crypto.randomUUID(), oldEntry = crypto.randomUUID(), newEntry = crypto.randomUUID();
    const oldDay = (await db.query("SELECT (current_date - interval '8 years')::date::text AS d")).rows[0].d, today = (await db.query('SELECT current_date::text AS d')).rows[0].d;
    await db.query('BEGIN');
    await db.query(ROW, [entity, oldEntry, 'ava past', oldDay]);
    await db.query(ROW, [entity, newEntry, 'ben inside', today]);
    const count = async () => Number((await db.query('SELECT count(*) AS n FROM pay_run_line WHERE entity_id = $1', [entity])).rows[0].n);
    ok('both rows are in', (await count()) === 2);
    ok('2 an UPDATE is refused', await refused(db, 'UPDATE pay_run_line SET net_minor = net_minor WHERE entity_id = $1', [entity]));
    ok('3 a direct DELETE is refused, even of the past-retention row', await refused(db, 'DELETE FROM pay_run_line WHERE entity_id = $1 AND entry_id = $2', [entity, oldEntry]));
    await db.query("SELECT set_config('cb.pay_run_line_purge', 'on', true)");
    ok('4 a hand-set flag does not free the in-retention row', await refused(db, 'DELETE FROM pay_run_line WHERE entity_id = $1 AND entry_id = $2', [entity, newEntry]));
    await db.query("SELECT set_config('cb.pay_run_line_purge', 'off', true)");
    ok('6 retain_until under period_to + 7 years is refused by the CHECK', await refused(db, ROW.replace("($4::date + interval '7 years')::date", '$4::date'), [entity, crypto.randomUUID(), 'x', today]));
    ok('5a cb_app cannot call the purge function', await (async () => { await db.query('SAVEPOINT as_app'); await db.query('SET LOCAL ROLE cb_app'); let denied = false; try { await db.query('SELECT ops.f_pay_run_line_purge()'); } catch (err) { denied = /permission denied/i.test(err.message); } await db.query('ROLLBACK TO as_app'); return denied; })());
    ok('5b cb_app cannot DELETE directly', await (async () => { await db.query('SAVEPOINT as_app2'); await db.query('SET LOCAL ROLE cb_app'); let denied = false; try { await db.query('DELETE FROM pay_run_line WHERE entity_id = $1', [entity]); } catch (err) { denied = /permission denied/i.test(err.message); } await db.query('ROLLBACK TO as_app2'); return denied; })());
    // 9 DEDUCTIONS (PAY-DED-1): net_minor is the TAKE-HOME = gross - withheld - deductions; the named items add up to the deductions
    const DED = 'INSERT INTO pay_run_line (entity_id, entry_id, currency, person_key, person_name, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor, deductions_minor, deduction_items) VALUES ($1, $2, \'AUD\', $3, $3, \'wages\', $4::date, $4::date, ($4::date + interval \'7 years\')::date, 100000, 10000, 12000, $5, $6, $7::jsonb)';
    const ded = (entry, net, total, items) => [entity, entry, 'ded-' + String(entry).slice(0, 6), today, net, total, items];
    const FEE = JSON.stringify([{ label: 'Union fee', amount_minor: 5000 }]);
    await db.query('SAVEPOINT ded_ok');
    await db.query(DED, ded(crypto.randomUUID(), 85000, 5000, FEE));
    ok('9a a 50.00 deduction stores net 850.00 = 1,000.00 - 100.00 - 50.00 and its named item', Number((await db.query('SELECT count(*) AS n FROM pay_run_line WHERE entity_id = $1 AND deductions_minor = 5000 AND net_minor = 85000', [entity])).rows[0].n) === 1);
    await db.query('ROLLBACK TO ded_ok');
    ok('9b the OLD net (gross - withheld) beside a deduction is refused', await refused(db, DED, ded(crypto.randomUUID(), 90000, 5000, FEE)));
    ok('9c a negative deduction is refused', await refused(db, DED, ded(crypto.randomUUID(), 95000, -5000, '[]')));
    ok('9d withheld + deductions over gross is refused', await refused(db, DED, ded(crypto.randomUUID(), -10000, 100000, JSON.stringify([{ label: 'Loan', amount_minor: 100000 }]))));
    ok('9e items that do not add up to the deductions are refused', await refused(db, DED, ded(crypto.randomUUID(), 85000, 5000, JSON.stringify([{ label: 'Union fee', amount_minor: 4000 }]))));
    const badItems = ['{"label":"x","amount_minor":5000}', '[{"label":"x","amount_minor":5000.5}]', '[{"label":"x","amount_minor":"5000"}]', '[{"label":" ","amount_minor":5000}]', '[{"amount_minor":5000}]'];
    let allRefused = true;
    for (const items of badItems) allRefused = (await refused(db, DED, ded(crypto.randomUUID(), 85000, 5000, items))) && allRefused;
    ok('9f items that are not a list, a fraction, a text amount, an unnamed or a label-less one are refused', allRefused);
    // 9g MUTANT: the old amounts CHECK (net = gross - withheld) lets the wrong net through, so 9b would fail against it (rolled back)
    await db.query('SAVEPOINT old_check');
    await db.query('ALTER TABLE pay_run_line DROP CONSTRAINT pay_run_line_amounts');
    await db.query('ALTER TABLE pay_run_line ADD CONSTRAINT pay_run_line_amounts CHECK (gross_minor > 0 AND withheld_minor >= 0 AND withheld_minor <= gross_minor AND super_minor >= 0 AND net_minor = gross_minor - withheld_minor)');
    ok('9g MUTANT: under the old CHECK the wrong net is accepted, so 9b would fail', !(await refused(db, DED, ded(crypto.randomUUID(), 90000, 5000, FEE))));
    await db.query('ROLLBACK TO old_check');
    // 7 MUTANT: the guard without its retain_until condition (rolled back with the transaction)
    await db.query('SAVEPOINT mutant');
    const def = (await db.query("SELECT pg_get_functiondef('public.pay_run_line_guard()'::regprocedure) AS d")).rows[0].d;
    const broken = def.replace(/\s+AND OLD\.retain_until < current_date/i, ''); /* pg_get_functiondef writes CURRENT_DATE */
    ok('7a the mutant differs from the guard (the condition was there to remove)', broken !== def);
    await db.query(broken);
    await db.query("SELECT set_config('cb.pay_run_line_purge', 'on', true)");
    ok('7b MUTANT: without the retain_until test the in-retention row goes, so check 4 would fail', !(await refused(db, 'DELETE FROM pay_run_line WHERE entity_id = $1 AND entry_id = $2', [entity, newEntry])));
    await db.query("SELECT set_config('cb.pay_run_line_purge', 'off', true)");
    await db.query('ROLLBACK TO mutant');
    // 8 an owner WITHOUT bypassrls would delete 0 rows silently (own_rows grants no DELETE): the function must refuse loudly
    await db.query('SAVEPOINT nobypass');
    await db.query('CREATE ROLE pay_run_nobypass_test NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT CREATE, USAGE ON SCHEMA ops TO pay_run_nobypass_test');
    await db.query('ALTER FUNCTION ops.f_pay_run_line_purge() OWNER TO pay_run_nobypass_test');
    let said = '';
    await db.query('SAVEPOINT call8');
    try { await db.query('SELECT ops.f_pay_run_line_purge()'); } catch (err) { said = err.message; }
    await db.query('ROLLBACK TO call8');
    ok('8 the purge refuses to run under an owner without bypassrls', /bypass/i.test(said), said);
    await db.query('ROLLBACK TO nobypass');
    const removed = Number((await db.query('SELECT ops.f_pay_run_line_purge() AS n')).rows[0].n);
    ok('1a the purge removed at least the past-retention row', removed >= 1, 'removed ' + removed);
    const left = (await db.query('SELECT entry_id FROM pay_run_line WHERE entity_id = $1', [entity])).rows.map((r) => r.entry_id);
    ok('1b the in-retention row is KEPT and the past-retention row is gone', left.length === 1 && left[0] === newEntry, JSON.stringify(left));
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
