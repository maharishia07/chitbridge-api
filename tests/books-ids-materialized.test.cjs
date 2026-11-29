/**
 * books-ids-materialized.test.cjs - SPD-60 (29 Nov 2026): the `ids` CTE of the books reads (the account ids of the tax / sold roles) is MATERIALIZED, so it is computed ONCE per statement.
 *  Why: left inlined, a table with no statistics yet (a new or just-imported shop, the CI rig) makes the planner guess ONE row for the window and re-run the ids aggregate over ledger_account for EVERY line
 *  (EXPLAIN ANALYZE on a 541-entry shop: 1,356 loops x 0.09 ms = 120 ms in ONE statement; the BOOKS-MIS overview ran p95 1.2 s against its 1 s budget).
 *  Same rows either way (a pure fence), so no figure moves. Offline, reads lib/books-store.js. MUTATION: the word taken off one statement fails the test.
 * Run: node tests/books-ids-materialized.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const WITHS = /WITH ids AS (MATERIALIZED )?\(SELECT/g;
/** every `WITH ids AS (SELECT` in the source: how many, and how many are not MATERIALIZED */
const idsOf = (source) => { const all = source.match(WITHS) || []; return { all: all.length, loose: all.filter((text) => !/MATERIALIZED/.test(text)).length }; };
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-store.js'), 'utf8');
const gst = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-store-gstclass.js'), 'utf8');
const found = idsOf(source), foundGst = idsOf(gst);
ok('the books store has the ids statements (four: the return lines, the two tax windows, the SOLD reads)', found.all >= 4, JSON.stringify(found));
ok('lib/books-store-gstclass.js has its two (taxOfEntriesWith, statedExportLines)', foundGst.all === 2, JSON.stringify(foundGst));
ok('every `ids` CTE in both files is MATERIALIZED (computed once, whatever the planner guesses for a table with no statistics)', found.loose + foundGst.loose === 0, found.loose + ' + ' + foundGst.loose + ' loose');
/* MUTATIONS edit the REAL source text: the word taken off one statement in each file is caught */
ok('MUTATION (real books-store.js text): one statement without the word is caught', idsOf(source.replace('WITH ids AS MATERIALIZED (SELECT', 'WITH ids AS (SELECT')).loose === 1);
ok('MUTATION (real gstclass text): one statement without the word is caught', idsOf(gst.replace('WITH ids AS MATERIALIZED (SELECT', 'WITH ids AS (SELECT')).loose === 1);
/* the two reads that used to be JOIN + EXISTS per entry are window-first too: the window's entries MATERIALIZED, their lines by one array read (a half-analysed book ran each for 0.9 s to over 29 min) */
const stated = gst.slice(gst.indexOf('async function statedExportLines'), gst.indexOf('module.exports'));
const taxOf = gst.slice(gst.indexOf('async function taxOfEntriesWith'), gst.indexOf('async function taxOfEvents'));
const windowFirst = (text) => /win AS MATERIALIZED/.test(text) && /entry_id = ANY\(ARRAY\(SELECT entry_id FROM/.test(text) && !/EXISTS \(SELECT 1 FROM journal_line/.test(text);
for (const [name, text] of [['statedExportLines', stated], ['taxOfEntriesWith', taxOf]]) {
  ok(name + ' reads the window first (no per-entry EXISTS over journal_line)', windowFirst(text), text.length + ' chars');
  ok('MUTATION (real ' + name + ' text): the window CTE loses MATERIALIZED, caught', !windowFirst(text.replace('win AS MATERIALIZED', 'win AS')));
  ok('MUTATION (real ' + name + ' text): the array read becomes a per-entry EXISTS, caught', !windowFirst(text.replace('l.entry_id = ANY(ARRAY(SELECT entry_id FROM', 'EXISTS (SELECT 1 FROM journal_line c WHERE c.entry_id = l.entry_id AND l.entry_id IN (SELECT entry_id FROM')));
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
