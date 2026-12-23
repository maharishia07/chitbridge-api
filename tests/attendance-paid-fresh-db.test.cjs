#!/usr/bin/env node
/**
 * tests/attendance-paid-fresh-db.test.cjs — b964 attendance_week_paid on a REAL Postgres built from migrations/ (payroll build S02, 23 Dec 2026). CARD 17-people-employees-hr-and-payroll/attendance-shifts · OWNER cb-people · RISK money, privacy
 * The real SQL of lib/attendance-paid.js link(), in one rolled-back transaction; only the shop's flag and the schema probe are stubbed (the transaction client is the handle).
 * HAND CASE 10, Kit Lowen: two approved weeks of 38 h = 2,280 minutes each, 4,560 in all (4,560 x 2,950 / 60 = 224,200 minor = 2,242.00, proved in tests/attendance-paid.test.cjs); here the weeks are rows.
 *   1 run A names weeks W1 and W2: two links · 2 run B naming W2 is refused 409 ATTENDANCE_WEEK_PAID and writes nothing · 3 run A reversed (a reversal entry of it) frees both: run B then links W2 ·
 *   4 a week reopened after approval is refused ATTENDANCE_WEEK_NOT_APPROVED · 5 an UPDATE and a DELETE of a link are refused (insert-only trigger); cb_app has no UPDATE or DELETE ·
 *   6 MUTANT: the same check without the not-reversed join still holds the reversed run's week, so check 3 fails against it.
 * Run: CB_FRESH_DB_URL=postgres://… node tests/attendance-paid-fresh-db.test.cjs   (no URL → skipped, exit 0: the guards job has no DB; the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto'), fs = require('fs');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - attendance-paid-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exitCode = 0; return; }
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
const policy = require('../lib/policy');
const schema = require('../lib/schema');
policy.get = async () => ({ payroll_suite: 'on' });
schema.hasTable = async () => true;
const paid = require('../lib/attendance-paid');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const entity = crypto.randomUUID(), kit = crypto.randomUUID(), approver = crypto.randomUUID();
    const runA = crypto.randomUUID(), runB = crypto.randomUUID(), reversal = crypto.randomUUID();
    const W1 = '2026-09-07', W2 = '2026-09-14';
    await db.query('BEGIN');
    /** run work in a savepoint: the refusal code, or null when it went through (a refusal rolls its own statements back) */
    const attempt = async (work) => { await db.query('SAVEPOINT attempt'); try { await work(); await db.query('RELEASE attempt'); return null; } catch (err) { await db.query('ROLLBACK TO attempt'); return err.code || String(err.message); } };
    const entry = (id, reverses) => db.query("INSERT INTO journal_entry (entry_id, entity_id, entry_no, posting_date, fiscal_year, period, event_type, reverses_entry_id, currency, total_minor) VALUES ($1, $2, $3, '2026-09-25', '2026-27', 3, 'pay_run', $4, 'AUD', 841258)", [id, entity, 'T-' + id.slice(0, 6), reverses]);
    for (const id of [runA, runB]) await entry(id, null);
    for (const week of [W1, W2]) await db.query('INSERT INTO attendance_week (entity_id, person_id, week_start, worked_minutes, approved_by) VALUES ($1, $2, $3, 2280, $4)', [entity, kit, week, approver]);
    const links = async (entryId) => Number((await db.query('SELECT count(*) AS n FROM attendance_week_paid WHERE entity_id = $1 AND entry_id = $2', [entity, entryId])).rows[0].n);
    const tryLink = (entryId, weeks) => attempt(() => paid.link(db, entity, entryId, { attendance_weeks: weeks.map((week) => ({ person_id: kit, week_start: week })) }));

    ok('1 run A names W1 and W2: no refusal, two links', (await tryLink(runA, [W1, W2])) === null && (await links(runA)) === 2);
    ok('2 run B naming W2 again is refused ATTENDANCE_WEEK_PAID and writes nothing', (await tryLink(runB, [W2])) === 'ATTENDANCE_WEEK_PAID' && (await links(runB)) === 0);
    await entry(reversal, runA);
    ok('3 run A reversed: its weeks are free, run B links W2', (await tryLink(runB, [W2])) === null && (await links(runB)) === 1);

    const refused = async (sql) => (await attempt(() => db.query(sql, [entity]))) !== null;
    ok('5a an UPDATE of a link is refused', await refused('UPDATE attendance_week_paid SET person_id = person_id WHERE entity_id = $1'));
    ok('5b a DELETE of a link is refused', await refused('DELETE FROM attendance_week_paid WHERE entity_id = $1'));
    const grants = (await db.query("SELECT has_table_privilege('cb_app', 'attendance_week_paid', 'INSERT') AS i, has_table_privilege('cb_app', 'attendance_week_paid', 'UPDATE') AS u, has_table_privilege('cb_app', 'attendance_week_paid', 'DELETE') AS d")).rows[0];
    ok('5c cb_app may insert, and may neither update nor delete', grants.i && !grants.u && !grants.d);

    // 6 MUTANT: the check without its not-reversed join keeps holding the reversed run A's week W1, so check 3 would have failed against it
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'attendance-paid.js'), 'utf8');
    const checkSql = src.match(/`(SELECT w\.week_start[\s\S]*?)`/)[1];
    const mutantSql = checkSql.replace(/\s+AND NOT EXISTS \(SELECT 1 FROM journal_entry r[^\n]*\)/, '');
    ok('6a the real check holds a reversed run\'s week back no more', mutantSql !== checkSql && (await db.query(checkSql, [entity, runB, [kit + '|' + W1]])).rows.length === 0);
    ok('6b the MUTANT check (no reversal join) still holds W1 for reversed run A, so the join is what frees it', (await db.query(mutantSql, [entity, runB, [kit + '|' + W1]])).rows.length === 1);

    // 4 a reopened week (its approval reversed) is not payable: last, because the guard trigger makes the reversal one-way (rolled back with the transaction)
    await db.query("UPDATE attendance_week SET reversed_at = now(), reversed_by = $2, reverse_note = 'wrong week' WHERE entity_id = $1 AND week_start = $3", [entity, approver, W1]);
    ok('4 a week reopened after approval is refused ATTENDANCE_WEEK_NOT_APPROVED', (await tryLink(crypto.randomUUID(), [W1])) === 'ATTENDANCE_WEEK_NOT_APPROVED');
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    db.release();
    await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('  FAIL ' + ((err && err.stack) || err)); process.exitCode = 1; });
