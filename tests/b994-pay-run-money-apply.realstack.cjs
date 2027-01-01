'use strict';
/**
 * tests/b994-pay-run-money-apply.realstack.cjs — the migration b994 on a database that already holds it, on one holding pay-run lines but not yet b994, and on one holding an earlier form of its table. REAL Postgres. OWNER cb-people · RISK money
 * Each form is applied twice. Everything runs in ONE transaction that is rolled back, so the database is left as it was found. (The fresh database is the schema step of every run.)
 * Run: CB_OWNER_DB_URL=postgres://postgres:...@<sit host>/... node tests/b994-pay-run-money-apply.realstack.cjs   (SIT or CI only)
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { Client } = require('pg');

const url = process.env.ADMIN_DATABASE_URL || process.env.CB_OWNER_DB_URL || '';
if (!/@(localhost|127\.0\.0\.1|db|sit-[a-z0-9.-]+)[:/]/.test(url)) { console.error('REFUSED: needs the owner\'s database url (CB_OWNER_DB_URL) on localhost, the compose db or a SIT host'); process.exit(3); }
const FILE = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b994_pay_run_money.sql'), 'utf8').replace(/\r/g, '');
/* the file's own transaction is this check's: its BEGIN and COMMIT lines are left out */
const BODY = FILE.replace(/^(BEGIN|COMMIT);$/gm, '');
/* the file's own CHECK query, taken out of its comment lines */
const CHECK = FILE.slice(FILE.indexOf('-- CHECK'), FILE.indexOf('-- RLS:')).split('\n').slice(1).map((line) => line.replace(/^--\s*/, '')).join('\n');
const SHOP = '00000000-0000-4000-8000-0000000b9940', ENTRY = '00000000-0000-4000-8000-0000000b9941', PERSON = '00000000-0000-4000-8000-0000000b9942';
const ADD = `INSERT INTO pay_run_money (entity_id, entry_id, run_id, person_key, employee_id, kind, amount_minor, currency, retain_until, naming_key) VALUES ($1, $2, $2, 'kit', $3, 'paid', $4, 'AUD', current_date + 3000, $5)`;

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); } };

(async () => {
  assert.ok(/^BEGIN;$/m.test(FILE) && /^COMMIT;$/m.test(FILE), 'the file has its own transaction');
  const db = new Client({ connectionString: url });
  await db.connect();
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  /** a statement that must be refused, without losing the transaction */
  const refused = async (sql, args, why) => {
    await db.query('SAVEPOINT refusal');
    await assert.rejects(db.query(sql, args), why);
    await db.query('ROLLBACK TO SAVEPOINT refusal');
  };
  const allOk = async () => {
    const found = await rows(CHECK);
    assert.ok(found.length >= 4 && found.every((row) => row.ok === true), 'the file\'s own CHECK: ' + JSON.stringify(found));
  };
  try {
    await db.query('BEGIN');
    await t('on a database that has it, the file runs twice more and its CHECK reads ok', async () => { await db.query(BODY); await db.query(BODY); await allOk(); });
    await t('on a filled database without it: applied and applied again, the pay-run line kept with no run of its own', async () => {
      await db.query('DROP TABLE pay_run_money');
      await db.query('ALTER TABLE pay_run_line DROP COLUMN run_id, DROP COLUMN replaces_entry_id');
      await db.query(`INSERT INTO pay_run_line (entity_id, entry_id, person_key, person_name, period_from, period_to, currency, gross_minor, withheld_minor, net_minor, retain_until) VALUES ($1, $2, 'kit', 'Kit', current_date, current_date, 'AUD', 10000, 0, 10000, current_date + 3000)`, [SHOP, ENTRY]);
      await db.query(BODY);
      await db.query(BODY);
      await allOk();
      assert.deepStrictEqual(await rows('SELECT run_id, replaces_entry_id, net_minor::int AS net FROM pay_run_line WHERE entity_id = $1', [SHOP]), [{ run_id: null, replaces_entry_id: null, net: 10000 }]);
    });
    await t('a second naming of one payment for one person is a further row, the same naming is refused, and neither can be changed', async () => {
      await db.query(ADD, [SHOP, ENTRY, PERSON, 100, 'first']);
      await db.query(ADD, [SHOP, ENTRY, PERSON, 9900, 'second']);
      await refused(ADD, [SHOP, ENTRY, PERSON, 9900, 'second'], /duplicate key/);
      await refused('UPDATE pay_run_money SET amount_minor = 1 WHERE entity_id = $1', [SHOP]);
      assert.deepStrictEqual(await rows('SELECT count(*)::int AS rows, sum(amount_minor)::int AS minor FROM pay_run_money WHERE entity_id = $1', [SHOP]), [{ rows: 2, minor: 10000 }]);
    });
    await t('refused: an earlier form of the table is here, so the file does not run over it', async () => {
      await db.query('ALTER TABLE pay_run_money DROP COLUMN naming_key');
      await refused(BODY, [], /b994 NOT RUN/);
    });
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
