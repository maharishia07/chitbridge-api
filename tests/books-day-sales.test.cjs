// @guard
// @type: unit
/**
 * books-day-sales.test.cjs - UNIT 14-accounting/books-day-sales: the Day book's per-day Sales column (lib/books-day-sales.js), as units, no database.
 *  - rule: the column answers Cr less Dr on sales-role accounts per posting day, as text minor units; byDay reads it as numbers (hand case below).
 *  - rule: a day that nets to 0 is left out, so the key set is the days that sold.
 *  - refusal path: nothing from the request enters the SQL; the column text carries only $1 (entity), $2 and $3 (dates), and every join asks entity_id = $1 (RLS is not the only wall).
 *  - fail-closed: an answer that is missing, null or not a number reads as an empty map, never as a made-up figure and never throws.
 * Offline, no database.
 */
'use strict';
const path = require('path');
const { COLUMN, byDay } = require(path.join(__dirname, '..', 'lib', 'books-day-sales.js'));
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok('hand case: 10 Nov 300000 and 11 Nov 50000 minor read as numbers', same(byDay({ '2026-11-10': '300000', '2026-11-11': '50000' }), { '2026-11-10': 300000, '2026-11-11': 50000 }));
ok('a day that nets to 0 is left out', same(byDay({ '2026-11-10': '0', '2026-11-11': '50000' }), { '2026-11-11': 50000 }));
ok('a net refund day keeps its negative figure (Cr less Dr)', same(byDay({ '2026-11-12': '-4000' }), { '2026-11-12': -4000 }));
ok('refusal path: the column binds only $1 $2 $3 and never takes request text', same([...new Set(COLUMN.match(/\$\d+/g))].sort(), ['$1', '$2', '$3']) && !/\$\{|'\s*\+/.test(COLUMN));
ok('refusal path: every join and the entry filter ask entity_id = $1', (COLUMN.match(/entity_id = \$1/g) || []).length >= 3);
ok('fail-closed: null, undefined and an unavailable answer read as an empty map', same(byDay(null), {}) && same(byDay(undefined), {}) && same(byDay({}), {}));
ok('fail-closed: a value that is not a number is dropped, never made up', same(byDay({ '2026-11-10': 'abc', '2026-11-11': '700' }), { '2026-11-11': 700 }));
console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
