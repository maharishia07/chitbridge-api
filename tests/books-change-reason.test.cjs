// @guard
/**
 * tests/books-change-reason.test.cjs — ACC-210: A REOPEN OR A CHANGE KEEPS ITS WHY AS ITS OWN FIELD (books_change_log.reason, one nullable column, one migration).
 *
 * OWNS      the offline proof of logChange(change.reason) in lib/books-store.js, the three reopen writers in lib/books-year-reopen.js / lib/books.js setPeriod, and lockTrailOf (lib/books-month-advice.js).
 * CALLED BY the test library (api T1). Design: docs/critique/L1-ACC-210.md. No database: a recording handle stands for it; schema.hasColumn is the one "columns ready" reader and is replaced here.
 * RED FIRST: written on the laptop before any product code and NOT RUN there (server run). Every case below fails on origin/develop 28ac16176 until the plan's points 2 to 5 are built.
 * Hand case: reopening 2026-27 with the reason "  Auditor found a missing bill  " keeps the text "open — Auditor found a missing bill" in `new` (as today) and, when the column exists, the trimmed reason in the column.
 * CARD      14-accounting/README
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const schema = require(path.join(API, 'lib', 'schema'));
const store = require(path.join(API, 'lib', 'books-store'));
const hasReal = schema.hasColumn;
const withColumn = (present) => { schema.hasColumn = async (table, column) => (table === 'books_change_log' && column === 'reason' ? present : hasReal(table, column)); };

/** a handle that records every INSERT into books_change_log: { sql, params } */
const recorder = () => { const seen = []; return { seen, query: async (sql, params) => { seen.push({ sql: String(sql), params }); return { rows: [], rowCount: 0 }; } }; };
const insertOf = (handle) => handle.seen.find((item) => /INSERT INTO books_change_log/.test(item.sql));
const E = '11111111-1111-4111-8111-111111111111';
const change = (extra) => Object.assign({ by: E, table_name: 'fiscal_period', row_id: '2026-27', field: 'year_reopened', old: 'closed', new: 'open — Auditor found a missing bill' }, extra);

(async () => {
  console.log('\n══ ACC-210 — the reason as its own field, before and after the migration ══');

  console.log('\n── R1 · column present: the trimmed reason goes in the column; `new` keeps today\'s text ──');
  withColumn(true);
  let handle = recorder();
  await store.logChange(handle, E, change({ reason: '  Auditor found a missing bill  ' }));
  let sent = insertOf(handle);
  ok('the INSERT names the reason column', !!sent && /\breason\b/.test(sent.sql), sent && sent.sql);
  ok('the value is trimmed', !!sent && sent.params.indexOf('Auditor found a missing bill') >= 0, sent && JSON.stringify(sent.params));
  ok('`new` is exactly the text it is today (old readers unchanged)', !!sent && sent.params.indexOf('open — Auditor found a missing bill') >= 0);

  console.log('\n── R2 · column missing: no reason column in the SQL (no 42703), the text in `new` is the same, nothing thrown ──');
  withColumn(false);
  handle = recorder();
  let threw = null;
  try { await store.logChange(handle, E, change({ reason: 'Auditor found a missing bill' })); } catch (e) { threw = e; }
  sent = insertOf(handle);
  ok('no throw', !threw, threw && threw.message);
  ok('the INSERT does not name the reason column', !!sent && !/\breason\b/.test(sent.sql), sent && sent.sql);
  ok('the why is still kept, in `new`', !!sent && sent.params.indexOf('open — Auditor found a missing bill') >= 0);

  console.log('\n── R3 · blank and spaces-only = no reason, in both states ──');
  for (const present of [true, false]) {
    withColumn(present);
    for (const blank of ['', '   ', '\n\t ', null, undefined]) {
      handle = recorder();
      await store.logChange(handle, E, change({ reason: blank, new: 'open' }));
      sent = insertOf(handle);
      ok('column ' + (present ? 'present' : 'missing') + ', ' + JSON.stringify(blank) + ' → no reason stored', !!sent && sent.params.every((value) => value !== '' && !(typeof value === 'string' && /^\s+$/.test(value))), sent && JSON.stringify(sent.params));
    }
  }

  console.log('\n── R4 · one length limit: 500, the existing MAX_REASON of bank-rec-reopen ──');
  withColumn(true);
  handle = recorder();
  await store.logChange(handle, E, change({ reason: 'x'.repeat(900) }));
  sent = insertOf(handle);
  ok('a 900-character reason is cut to 500 in the column', !!sent && sent.params.some((value) => typeof value === 'string' && value === 'x'.repeat(500)), sent && sent.params.map((value) => String(value).length).join(','));
  ok('the limit is the existing constant (exported by bank-rec-reopen, not a second 500)', require(path.join(API, 'lib', 'bank-rec-reopen')).MAX_REASON === 500);

  console.log('\n── R5 · the reopen writers hand the trimmed reason to logChange (year and month) ──');
  const reopen = require(path.join(API, 'lib', 'books-year-reopen'));
  const logged = [];
  const fakeStore = (rows) => ({ periods: async () => rows, setPeriodStatus: async () => ({}), logChange: async (h, e, c) => { logged.push(c); } });
  const refuse = (message, code) => Object.assign(new Error(message), { code });
  const yearRows = [1, 2, 3].map((n) => ({ fiscal_year: '2026-27', period: n, status: 'hard_locked', reason: 'Year closed 2026-27' }));
  await reopen.reopenYear({}, E, '2026-27', E, '  Auditor found a missing bill  ', fakeStore(yearRows), refuse).catch((e) => logged.push({ threw: e.message }));
  const yearLog = logged.find((c) => c.field === 'year_reopened');
  ok('reopenYear passes reason (trimmed) beside the text', !!yearLog && yearLog.reason === 'Auditor found a missing bill' && /^open — /.test(yearLog.new), JSON.stringify(logged));
  const monthRows = [{ fiscal_year: '2026-27', period: 4, status: 'hard_locked' }];
  await reopen.reopenMonth({}, E, '2026-27', 4, E, '  wrong month  ', fakeStore(monthRows), refuse).catch((e) => logged.push({ threw: e.message }));
  const monthLog = logged.find((c) => c.field === 'status' && c.row_id === '2026-27/4');
  ok('reopenMonth passes reason (trimmed) beside the text', !!monthLog && monthLog.reason === 'wrong month' && monthLog.new === 'open — wrong month', JSON.stringify(logged));

  console.log('\n── R6 · KEPT GUARD: a blank reason still refuses in words, before anything is written ──');
  for (const blank of ['', '   ', undefined]) {
    const before = logged.length;
    const err = await reopen.reopenYear({}, E, '2026-27', E, blank, fakeStore(yearRows), refuse).then(() => null, (e) => e);
    ok('year reopen with ' + JSON.stringify(blank) + ' → BOOKS_BAD_REQUEST, nothing logged', !!err && err.code === 'BOOKS_BAD_REQUEST' && /needs a reason/.test(err.message) && logged.length === before, err && err.message);
  }

  console.log('\n── R7 · the trail reads the field when the row has it, the " — " text when it has not ──');
  const trailOf = require(path.join(API, 'lib', 'books-month-advice')).lockTrailOf;
  const month = { fiscal_year: '2026-27', period: 4 };
  const withField = trailOf([{ row_id: '2026-27/4', at: 'a', by: E, new: 'open — text version', reason: 'field version', old: 'hard_locked' }], month)[0];
  const textOnly = trailOf([{ row_id: '2026-27/4', at: 'a', by: E, new: 'open — text version', old: 'hard_locked' }], month)[0];
  ok('field wins when present', withField && withField.reason === 'field version' && withField.to === 'open', JSON.stringify(withField));
  ok('text split when the row has no field (rows before the migration)', textOnly && textOnly.reason === 'text version', JSON.stringify(textOnly));

  console.log('\n── R8 · the new close version carries the reopen\'s reason (D8); a first close carries none (static) ──');
  const books = fs.readFileSync(path.join(API, 'lib', 'books.js'), 'utf8');
  const closeLine = (books.split('\n').find((line) => /field: 'year_closed'/.test(line)) || '');
  ok('the year_closed log call passes a reason and says "closed again" for a re-close', /reason/.test(closeLine) && /closed again/.test(books), closeLine.slice(0, 220));

  console.log('\n── R9 · the readers use to_jsonb(l)->>\'reason\', never the bare column (one statement before and after the migration) ──');
  const storeSrc = fs.readFileSync(path.join(API, 'lib', 'books-store.js'), 'utf8');
  for (const fn of ['lockTrail', 'yearLastEvent', 'yearCloseEvent', 'changes']) {
    const at = storeSrc.indexOf('async function ' + fn);
    const body = at < 0 ? '' : storeSrc.slice(at, at + 900);
    ok(fn + ' reads the reason through to_jsonb', /to_jsonb\(\w+\)->>'reason'/.test(body) && !/\bl\.reason\b|\breason\s*,/.test(body.replace(/to_jsonb\(\w+\)->>'reason'/g, '')), body.slice(0, 160));
  }

  schema.hasColumn = hasReal;
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
