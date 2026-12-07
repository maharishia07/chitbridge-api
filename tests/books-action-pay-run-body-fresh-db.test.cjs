#!/usr/bin/env node
/**
 * tests/books-action-pay-run-body-fresh-db.test.cjs — b936: the held pay run's body on a REAL Postgres built from migrations/ (PPL-68, cb-compliance ruling on api #1758, cb-critic 7 Dec 2026).
 * Asked of the database itself, in a rolled-back transaction:
 *   1 an open action's body is NOT touched by redact_closed · 2 closing it → the body becomes the allowlisted stub (no names, no per-person pay; totals and refs kept) · 3 redact_closed never touches another store ·
 *   4 a direct UPDATE (any column), a direct DELETE and a hand-set flag with a wrong body are all refused · 5 retain_until under period_to + 7 years is refused, and so is one with no valid period_to ·
 *   6 the purge exit redacts a past-retention body of an OPEN action and leaves an in-retention one · 7 cb_app cannot call the purge or the internal redact · 8 an owner without bypassrls makes the functions RAISE ·
 *   9 MUTANTS: the guard without its flag test, and the stub widened to every key, each let a name through, so checks 4 and 2 would fail against them.
 * Run: CB_FRESH_DB_URL=postgres://… node tests/books-action-pay-run-body-fresh-db.test.cjs   (no URL → skipped, exit 0; the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - books-action-pay-run-body-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exitCode = 0; return; }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
const bodyOf = (periodFrom, periodTo) => JSON.stringify({ kind: 'pay_run', class: 'wages', date: periodTo, period_from: periodFrom, period_to: periodTo, client_ref: 'wk1', gross: 3700, employees: [{ name: 'Ava Quill', gross: 700 }], paste: 'Ava Quill\t700' });
const PREPARE = "INSERT INTO books_action_step (action_id, store, step, kind, body, body_hash, total_minor, currency, action_ref, actor_identity_id, role, retain_until) VALUES ($1, $2, 'prepared', 'event', $3::jsonb, 'h', 370000, 'AUD', $4, $5, 'staff', $6::date)";
const CLOSE = "INSERT INTO books_action_step (action_id, store, step, kind, body_hash, total_minor, currency, action_ref, actor_identity_id, role, reason) VALUES ($1, $2, 'withdrawn', 'event', 'h', 370000, 'AUD', $3, $4, 'owner', 'not needed')";
/** run one statement in a savepoint; true when the database refused it (rolled back either way) */
async function refused(db, sql, args) { await db.query('SAVEPOINT attempt'); try { await db.query(sql, args || []); await db.query('ROLLBACK TO attempt'); return false; } catch (err) { await db.query('ROLLBACK TO attempt'); return true; } }
/** run fn as cb_app inside a savepoint → the error it raised, or null */
async function asApp(db, sql) { await db.query('SAVEPOINT as_app'); await db.query('SET LOCAL ROLE cb_app'); let out = null; try { await db.query(sql); } catch (err) { out = err; } await db.query('ROLLBACK TO as_app'); return out; }
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  try {
    const shop = crypto.randomUUID(), other = crypto.randomUUID(), person = crypto.randomUUID(), a1 = crypto.randomUUID(), a2 = crypto.randomUUID(), a3 = crypto.randomUUID(), a4 = crypto.randomUUID();
    const q = async (sql, args) => (await db.query(sql, args)).rows;
    const body = async (id) => (await q("SELECT body FROM books_action_step WHERE action_id = $1 AND step = 'prepared'", [id]))[0].body;
    const day = async (interval) => (await q("SELECT (current_date + $1::interval)::date::text AS d", [interval]))[0].d;
    const old = await day('-9 years'), oldRetain = await day('-2 years'), future = await day('8 years');
    await db.query('BEGIN');
    await db.query(PREPARE, [a1, shop, bodyOf('2026-11-30', '2026-12-06'), 'r1', person, '2033-12-06']);
    await db.query(PREPARE, [a2, other, bodyOf('2026-11-30', '2026-12-06'), 'r2', person, '2033-12-06']);
    await db.query(PREPARE, [a3, shop, bodyOf(old, old), 'r3', person, oldRetain]);
    await db.query(PREPARE, [a4, shop, bodyOf('2026-11-30', '2026-12-06'), 'r4', person, '2033-12-06']);
    await db.query("SELECT set_config('app.current_entity', $1, true)", [shop]);
    ok('1 an open action keeps its body under redact_closed', (await q('SELECT public.books_action_redact_closed() AS n'))[0].n === 0 && JSON.stringify(await body(a1)).includes('Ava Quill'));
    await db.query(CLOSE, [a1, shop, 'r1', person]);
    ok('2a closing it and redacting touches one body', (await q('SELECT public.books_action_redact_closed() AS n'))[0].n === 1);
    const stub = await body(a1);
    ok('2b the stub has no name, no employees, no paste, and keeps kind, period and the keyed total', !JSON.stringify(stub).includes('Ava') && !('employees' in stub) && !('paste' in stub) && stub.redacted === true && stub.kind === 'pay_run' && stub.period_to === '2026-12-06' && stub.gross === 3700, JSON.stringify(stub));
    ok('2c the row and its references stay (total, ref, hash)', (await q("SELECT 1 FROM books_action_step WHERE action_id = $1 AND step = 'prepared' AND total_minor = 370000 AND action_ref = 'r1' AND body_hash = 'h'", [a1])).length === 1);
    ok('3 another store\'s body is untouched', JSON.stringify(await body(a2)).includes('Ava Quill'));
    ok('4a a direct UPDATE of the body is refused', await refused(db, "UPDATE books_action_step SET body = '{}'::jsonb WHERE action_id = $1 AND step = 'prepared'", [a4]));
    ok('4b a direct UPDATE of another column is refused', await refused(db, 'UPDATE books_action_step SET total_minor = 1 WHERE action_id = $1', [a4]));
    ok('4c a direct DELETE is refused', await refused(db, 'DELETE FROM books_action_step WHERE action_id = $1', [a4]));
    await db.query("SELECT set_config('cb.books_action_redact', 'on', true)");
    ok('4d a hand-set flag with a body that still holds a name is refused', await refused(db, "UPDATE books_action_step SET body = body || '{\"name\":\"Ava\"}'::jsonb WHERE action_id = $1 AND step = 'prepared'", [a4]));
    ok('4e a hand-set flag does not free another column', await refused(db, "UPDATE books_action_step SET actor_name = 'x' WHERE action_id = $1 AND step = 'prepared'", [a4]));
    await db.query("SELECT set_config('cb.books_action_redact', 'off', true)");
    ok('5a retain_until under period_to + 7 years is refused', await refused(db, PREPARE, [crypto.randomUUID(), shop, bodyOf('2026-11-30', '2026-12-06'), 'r5', person, '2026-12-06']));
    ok('5b a body with no valid period_to cannot carry retain_until', await refused(db, PREPARE, [crypto.randomUUID(), shop, bodyOf('06-12-26', '06-12-26'), 'r6', person, future]));
    const purged = Number((await q('SELECT ops.f_books_action_body_purge() AS n'))[0].n);
    ok('6a the purge redacts the past-retention body of an OPEN action', purged >= 1 && !JSON.stringify(await body(a3)).includes('Ava Quill'), 'purged ' + purged);
    ok('6b and leaves the in-retention open one', JSON.stringify(await body(a4)).includes('Ava Quill'));
    ok('7a cb_app cannot call the purge', (await asApp(db, 'SELECT ops.f_books_action_body_purge()')) !== null);
    ok('7b cb_app cannot call the internal redact', (await asApp(db, 'SELECT public.books_action_redact(NULL, false)')) !== null);
    ok('7c cb_app CAN call redact_closed (its own store)', (await asApp(db, 'SELECT public.books_action_redact_closed()')) === null);
    await db.query('SAVEPOINT nobypass');
    await db.query('CREATE ROLE books_action_nobypass_test NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT CREATE, USAGE ON SCHEMA public TO books_action_nobypass_test');
    await db.query('ALTER FUNCTION public.books_action_redact(uuid, boolean) OWNER TO books_action_nobypass_test');
    let said = '';
    await db.query('SAVEPOINT call8');
    try { await db.query('SELECT public.books_action_redact(NULL, true)'); } catch (err) { said = err.message; }
    await db.query('ROLLBACK TO call8');
    ok('8 the redaction RAISES under an owner without bypassrls', /bypass/i.test(said), said);
    await db.query('ROLLBACK TO nobypass');
    // 9 MUTANTS (rolled back)
    const def = (await q("SELECT pg_get_functiondef('public.books_action_step_guard()'::regprocedure) AS d"))[0].d;
    await db.query('SAVEPOINT mutant');
    const noFlag = def.replace(/current_setting\('cb\.books_action_redact'[^)]*\) = 'on'\s+AND\s+/i, '');
    ok('9a the no-flag mutant differs from the guard', noFlag !== def);
    await db.query(noFlag);
    ok('9b MUTANT without the flag test: a bare UPDATE to the stub goes through, so check 4 would fail', !(await refused(db, "UPDATE books_action_step SET body = public.books_action_stub(body) WHERE action_id = $1 AND step = 'prepared'", [a4])));
    await db.query('ROLLBACK TO mutant');
    await db.query('SAVEPOINT mutant2');
    const a5 = crypto.randomUUID(); /* a fresh past-retention open action: a3 was already redacted by the real purge in check 6 */
    await db.query(PREPARE, [a5, shop, bodyOf(old, old), 'r7', person, oldRetain]);
    await db.query("CREATE OR REPLACE FUNCTION public.books_action_stub(b jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT b || '{\"redacted\":true}'::jsonb $$");
    await db.query('SELECT public.books_action_redact(NULL, true)');
    await db.query("SELECT set_config('cb.books_action_redact', 'off', true)");
    ok('9c MUTANT with a widened stub keeps a name once redacted, so check 2b would fail', JSON.stringify(await body(a5)).includes('Ava Quill'));
    await db.query('ROLLBACK TO mutant2');
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
