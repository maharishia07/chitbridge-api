#!/usr/bin/env node
/**
 * tests/pay-run-money-fresh-db.test.cjs — b994 pay_run_money and the two new pay_run_line columns on a REAL Postgres built from migrations/. Asked of the database itself, in one rolled-back transaction:
 *   insert-only (UPDATE and DELETE refused) · a row past retention goes by the ONE purge, one inside it stays · the CHECKs (kind, amount above nothing, currency, an advance names its ledger) · the same money row twice is refused ·
 *   two redos of one entry cannot both land · cb_app may only select and insert · the shop wall is forced.
 * Run: CB_FRESH_DB_URL=postgres://… node tests/pay-run-money-fresh-db.test.cjs   (no URL → skipped, exit 0; on a box the realstack runner's owner URL of its throwaway copy, CB_OWNER_DB_URL, is the same thing)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH || process.env.CB_OWNER_DB_URL;
if (!URL) { console.log('  - pay-run-money-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exitCode = 0; return; }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
const MONEY = 'INSERT INTO pay_run_money (entity_id, entry_id, run_id, person_key, kind, amount_minor, currency, ledger_code, retain_until, employee_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::uuid)';
const LINE = 'INSERT INTO pay_run_line (entity_id, entry_id, run_id, replaces_entry_id, currency, person_key, person_name, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor) VALUES ($1, $2, $3, $4, \'AUD\', \'kit\', \'kit\', \'wages\', current_date, current_date, (current_date + interval \'7 years\')::date, 100000, 10000, 12000, 90000)';
async function refused(db, sql, args) {
  await db.query('SAVEPOINT attempt');
  try { await db.query(sql, args || []); await db.query('ROLLBACK TO attempt'); return false; } catch (err) { await db.query('ROLLBACK TO attempt'); return true; }
}
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const shop = crypto.randomUUID(), entry = crypto.randomUUID(), runId = crypto.randomUUID();
    const money = (more) => Object.values(Object.assign({ shop, entry, runId, person: 'kit', kind: 'paid', minor: 206950, currency: 'AUD', ledger: null, until: '2040-01-01', who: '11111111-1111-4111-8111-111111111111' }, more));
    await db.query('BEGIN');
    await db.query(MONEY, money());
    await db.query(MONEY, money({ entry: crypto.randomUUID(), until: '2001-01-01' }));
    ok('an UPDATE is refused', await refused(db, 'UPDATE pay_run_money SET amount_minor = 1 WHERE entity_id = $1', [shop]));
    ok('a DELETE is refused', await refused(db, 'DELETE FROM pay_run_money WHERE entity_id = $1', [shop]));
    ok('the same money row twice is refused', await refused(db, MONEY, money()));
    ok('a kind outside the three is refused', await refused(db, MONEY, money({ person: 'a', kind: 'other' })));
    ok('nothing or less is refused', await refused(db, MONEY, money({ person: 'b', minor: 0 })));
    ok('a currency that is not three capitals is refused', await refused(db, MONEY, money({ person: 'c', currency: 'a$' })));
    ok('an advance move names its ledger', await refused(db, MONEY, money({ person: 'd', kind: 'to_advance' })));
    ok('money against nobody with an id is refused', await refused(db, MONEY, money({ person: 'e', who: null })));
    await db.query(LINE, [shop, crypto.randomUUID(), runId, entry]);
    ok('a second redo of the same entry is refused', await refused(db, LINE, [shop, crypto.randomUUID(), runId, entry]));
    const grants = (await db.query("SELECT has_table_privilege('cb_app', 'pay_run_money', 'SELECT') AND has_table_privilege('cb_app', 'pay_run_money', 'INSERT') AS may, has_table_privilege('cb_app', 'pay_run_money', 'UPDATE') OR has_table_privilege('cb_app', 'pay_run_money', 'DELETE') AS more")).rows[0];
    ok('cb_app may select and insert, nothing more', grants.may === true && grants.more === false);
    ok('the shop wall is enabled and forced', (await db.query("SELECT relrowsecurity AND relforcerowsecurity AS walled FROM pg_class WHERE relname = 'pay_run_money'")).rows[0].walled === true);
    await db.query('SELECT ops.f_pay_run_line_purge()');
    const left = (await db.query('SELECT retain_until::text AS until FROM pay_run_money WHERE entity_id = $1', [shop])).rows.map((r) => r.until);
    ok('the one purge takes the past-retention row and keeps the other', JSON.stringify(left) === '["2040-01-01"]', JSON.stringify(left));
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
