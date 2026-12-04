// @guard
/**
 * due-one-reader-no-null.test.cjs - ONE due-date reader, never fed NO credit days (finance, 4 Dec 2026; critic: CHANGE on the overdue plan).
 * The cash position (books-cashflow.datedSide) called dueOf(bill, null) while Dues dated the same bill with the party's credit days, so one bill was overdue on one screen and not on the other.
 * Enforcer: lib/books-due.js dueOf, fed by finance-terms.creditDaysResolver / daysReaderOf; datedSide REFUSES a call with no reader (tests/overdue-one-figure-identity.test.cjs).
 * This guard: no `dueOf(<doc>, null)` call anywhere in lib/ or routes/ outside lib/books-due.js (where the argument is the reader's own default). It must FAIL when one is planted (checked below on a planted line).
 * Offline, no engines. Run: node tests/due-one-reader-no-null.test.cjs
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const API = path.join(__dirname, '..');
/** a dueOf( call whose second argument is the literal null (one level of nested parentheses allowed in the first) */
const NULL_CALL = /\bdueOf\(\s*(?:[^(),]|\([^()]*\))+,\s*null\s*\)/;
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.js$/.test(e.name) ? [path.join(dir, e.name)] : []));
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'); /* comments may SAY dueOf(bill, null); code may not */

ok('self-check: the pattern sees a planted dueOf(bill, null)', NULL_CALL.test('const d = engines.dueOf(bill, null).due_date;') && NULL_CALL.test('dueOf({ date: x.d, due_date: x.u }, null)'));
ok('self-check: the pattern leaves a fed call alone', !NULL_CALL.test('engines.dueOf(bill, x.creditDaysOf(bill.party))') && !NULL_CALL.test('dueOf(doc, creditDays, dueDate)'));

const offenders = [];
for (const dir of ['lib', 'routes']) {
  for (const file of files(path.join(API, dir))) {
    if (/[\\/]lib[\\/]books-due\.js$/.test(file)) continue;
    const text = strip(fs.readFileSync(file, 'utf8'));
    text.split('\n').forEach((line, i) => { if (NULL_CALL.test(line)) offenders.push(path.relative(API, file) + ':' + (i + 1) + '  ' + line.trim().slice(0, 140)); });
  }
}
ok('no dueOf(<doc>, null) in lib/ or routes/ (the reader is always fed the party credit days)', offenders.length === 0, offenders.join('\n          '));
const cashflow = fs.readFileSync(path.join(API, 'lib', 'books-cashflow.js'), 'utf8');
ok('datedSide refuses a call with no creditDaysOf (the silent fallback to no days is how the readers drifted)', /typeof x\.creditDaysOf !== 'function'\) throw/.test(cashflow));

console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks\n');
process.exit(fail ? 1 : 0);
