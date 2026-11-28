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
const found = idsOf(source);
ok('the books store has the ids statements (four: the return lines, the two tax windows, the SOLD reads)', found.all >= 4, JSON.stringify(found));
ok('every `ids` CTE is MATERIALIZED (computed once, whatever the planner guesses for a table with no statistics)', found.loose === 0, found.loose + ' loose');
const loosened = source.replace('WITH ids AS MATERIALIZED (SELECT', 'WITH ids AS (SELECT');
ok('MUTATION: one statement without the word is caught', idsOf(loosened).loose === 1);
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
