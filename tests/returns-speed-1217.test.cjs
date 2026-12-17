// @guard
/**
 * returns-speed-1217.test.cjs — GET /api/books/returns on a three-year book (xero3 verify, 17 Dec 2026: 500 after 56 s, one month 5 to 162 s, about 169,000 lines).
 * WHAT IT HOLDS (no database; the statements are inspected, as tests/books-store-sql.test.cjs does):
 *   1. the credit-waits read asks for the purchases and their returns ONLY (event types in the statement's 4th parameter) and never runs the full entryLines statement (bank_pay · chit_header · identities per line);
 *   2. while a read-only caller keeps its reads (taxReturn does), the lines are read ONCE however many times the position is asked (it was three times a request) and a narrower ask is cut from the wider one;
 *   3. the keeping ends with the work: a read after it asks the database again (a write must be seen), and periodFigures is asked once inside the keeping, every time outside it.
 * VOLUME BASELINE: docs/speed/returns-volume.json holds the measured seconds and statements at 25,000 and 175,000 lines; this test pins the statements per request (the number that does not move with the box's load).
 * Mutation: with linesUpTo back on Store.entryLines, check 1 fails; with taxReturn's withKeptReads removed, check 2's statement count in the wire (tests/books-credit-waits-wire.test.cjs) is unchanged but check 3's memo is unused.
 * OWNER cb-speed · CALLS lib/books-credit-waits.linesUpTo · lib/books-kept-reads · lib/books-start.startOf
 */
'use strict';
const path = require('path');
process.env.DATABASE_URL = '';
const S = require(path.join(__dirname, '..', 'lib', 'books-store.js'));
const Waits = require(path.join(__dirname, '..', 'lib', 'books-credit-waits.js'));
const Kept = require(path.join(__dirname, '..', 'lib', 'books-kept-reads.js'));
const fs = require('fs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const E = '11111111-1111-4111-8111-111111111111';
const seen = [];
const db = { query: async (text, params) => { seen.push({ text, params: params || [] }); return { rows: [] }; } };

(async () => {
  /* 1 · the narrow statement */
  seen.length = 0;
  await Waits.linesUpTo(db, E, '2023-07-01', '2026-06-30');
  const one = seen[0] || { text: '', params: [] };
  ok('credit waits: one statement for the lines', seen.length === 1, 'statements ' + seen.length);
  ok('credit waits: only the purchases that claim input tax and their returns are asked for', JSON.stringify(one.params[3]) === JSON.stringify(['expense', 'bank_expense_supplier', 'purchase_bill', 'purchase_return']), JSON.stringify(one.params[3]));
  ok('credit waits: not the full entryLines statement (no bank_pay, chit_header or identities per line)', !/bank_pay|chit_header|identities|chit_status/.test(one.text));
  ok('credit waits: the entry types filter is in the statement', /h\.event_type = ANY\(\$4::text\[\]\)/.test(one.text));

  /* 2 · kept reads: one read for any number of asks */
  seen.length = 0;
  await Kept.withKeptReads(db, async () => {
    await Waits.linesUpTo(db, E, '2023-07-01', '2026-06-30');
    await Waits.linesUpTo(db, E, '2023-07-01', '2026-05-31');
    await Waits.linesUpTo(db, E, '2023-07-01', '2026-06-30');
  });
  ok('kept reads: three asks of the position make ONE read of the lines', seen.length === 1, 'statements ' + seen.length);

  /* 3 · the keeping ends with the work */
  seen.length = 0;
  await Waits.linesUpTo(db, E, '2023-07-01', '2026-06-30');
  await Waits.linesUpTo(db, E, '2023-07-01', '2026-06-30');
  ok('outside the keeping every ask reads the database (a read after a write sees the write)', seen.length === 2, 'statements ' + seen.length);
  const Start = require(path.join(__dirname, '..', 'lib', 'books-start.js')), months = [{ fiscal_year: '2026-27', period: 1, start_date: '2026-07-01', end_date: '2026-07-31', status: 'open' }];
  seen.length = 0;
  await Kept.withKeptReads(db, async () => { await Start.startOf(db, E, {}, months); await Start.startOf(db, E, {}, months); await Start.startOf(db, E, {}, months); });
  ok('kept reads: the books start asks periodFigures once however many places ask', seen.filter((x) => /FROM journal_entry/.test(x.text)).length === 1, 'statements ' + seen.length);
  seen.length = 0;
  await Start.startOf(db, E, {}, months); await Start.startOf(db, E, {}, months);
  ok('outside the keeping the books start asks every time', seen.filter((x) => /FROM journal_entry/.test(x.text)).length === 2, 'statements ' + seen.length);
  ok('the keeping is gone after the work (no Map held for the handle)', Kept.of(db) === undefined);

  /* 4 · the taxReturn route keeps its reads, and the baseline file exists with the measured rows */
  const period = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-period.js'), 'utf8');
  ok('taxReturn (a read-only door) runs its read inside withKeptReads', /withEntity\(entity, \(handle\) => require\('\.\/books-kept-reads'\)\.withKeptReads\(handle, \(\) => readReturn\(handle\)\)\)/.test(period));
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'speed', 'returns-volume.json'), 'utf8'));
  ok('docs/speed/returns-volume.json names the route and both volumes', base.route === 'GET /api/books/returns' && base.levels.length === 2 && base.levels.every((l) => l.lines > 0 && l.after && l.before));
  ok('the baseline pins the lines statements per request at 1', base.statements_per_request.lines_read === 1);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
