'use strict';
/**
 * tests/books-change-reason.realstack.cjs — ACC-210 on a REAL Postgres, BOTH STATES of migrations/b937_books_change_log_reason.sql (design: docs/critique/L1-ACC-210.md).
 * The file looks at the database it is given and proves the half that matches: column MISSING (run on a scratch db built from a migrations/ folder without b937: a reason is kept in `new`, the
 * trail reads it, nothing 500s) and column PRESENT (the same, plus the reason as its own field, trimmed, cut at 500, readable before and after through to_jsonb). Run it on both scratch databases.
 * Written red first on the laptop, NOT RUN there. Run: DATABASE_URL=postgres://cb_app:...@db:5432/<scratch> node tests/books-change-reason.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const { query, withEntity } = require(path.join(API, 'db'));
const store = require(path.join(API, 'lib', 'books-store'));
const schema = require(path.join(API, 'lib', 'schema'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'cr' + (Date.now() % 1e10).toString(36).padStart(6, '0');

async function main() {
  const { rows: [shop] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id`, ['CB' + RUN, 'Reason shop ' + RUN, ('cb' + RUN).toLowerCase()]);
  const E = shop.identity_id;
  try {
    const columnThere = (await query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books_change_log' AND column_name = 'reason'`)).rows.length > 0;
    console.log('\n══ ACC-210 real Postgres · state: reason column ' + (columnThere ? 'PRESENT (after b937)' : 'MISSING (before b937)') + ' ══');
    ok('the existing reader agrees with the catalogue', (await schema.hasColumn('books_change_log', 'reason')) === columnThere);

    const reopenWords = 'open — Auditor found a missing bill';
    await withEntity(E, (db) => store.logChange(db, E, { by: E, table_name: 'fiscal_period', row_id: '2026-27/4', field: 'status', old: 'hard_locked', new: reopenWords, reason: '  Auditor found a missing bill  ' }));
    await withEntity(E, (db) => store.logChange(db, E, { by: E, table_name: 'fiscal_period', row_id: '2026-27/5', field: 'status', old: 'hard_locked', new: 'open', reason: '   ' }));
    await withEntity(E, (db) => store.logChange(db, E, { by: E, table_name: 'fiscal_period', row_id: '2026-27/6', field: 'status', old: 'hard_locked', new: 'open — long', reason: 'x'.repeat(900) }));
    ok('no throw in this state (a write never 500s before or after the migration)', true);

    const trail = await withEntity(E, (db) => store.lockTrail(db, E, '2026-27'));
    const by = (key) => trail.find((row) => row.row_id === key);
    ok('the why is kept in `new` in both states (today\'s text)', by('2026-27/4') && by('2026-27/4').new === reopenWords, JSON.stringify(by('2026-27/4')));
    if (columnThere) {
      ok('PRESENT: the reason is its own field, trimmed', by('2026-27/4').reason === 'Auditor found a missing bill', JSON.stringify(by('2026-27/4')));
      ok('PRESENT: blank = null, never an empty string', by('2026-27/5').reason === null || by('2026-27/5').reason === undefined, JSON.stringify(by('2026-27/5')));
      ok('PRESENT: cut at 500', by('2026-27/6').reason && by('2026-27/6').reason.length === 500);
      const raw = (await query(`SELECT reason FROM books_change_log WHERE entity_id = $1 AND row_id = '2026-27/4'`, [E])).rows[0];
      ok('PRESENT: the stored column holds it (a bare select works after the migration)', raw && raw.reason === 'Auditor found a missing bill');
    } else {
      ok('MISSING: the reader answers with no reason field and no 42703', trail.length === 3 && by('2026-27/4').reason == null, JSON.stringify(trail));
      const lib = require(path.join(API, 'lib', 'books-month-advice')).lockTrailOf(trail, { fiscal_year: '2026-27', period: 4 })[0];
      ok('MISSING: the month trail still says the why, from the text', lib && lib.reason === 'Auditor found a missing bill', JSON.stringify(lib));
    }

    const last = await withEntity(E, (db) => store.yearLastEvent(db, E, '2026-27'));
    ok('yearLastEvent answers in this state (null: no year event was written here)', last === null || typeof last === 'object');
  } finally {
    await query(`SELECT 1`); /* the scratch identity is left to the test-entity purge (purge_test_entities_ROUTINE.sql) */
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(process.exitCode || 0), 100));
