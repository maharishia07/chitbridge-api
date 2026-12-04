// @guard
/**
 * due-one-reader-no-null.test.cjs - ONE due-date reader, never fed NO credit days (finance, 4 Dec 2026; critic: CHANGE on the overdue plan).
 * The cash position (books-cashflow.datedSide) called dueOf(bill, null) while Dues dated the same bill with the party's credit days, so one bill was overdue on one screen and not on the other.
 * Enforcer: lib/books-due.js dueOf, fed by finance-terms.creditDaysResolver / daysReaderOf; datedSide REFUSES a call with no reader (tests/overdue-one-figure-identity.test.cjs).
 * This guard: no `dueOf(<doc>, null)` call anywhere in lib/ or routes/ outside lib/books-due.js (where the argument is the reader's own default). It must FAIL when one is planted (checked below on planted text).
 * Offline, no engines. Run: node tests/due-one-reader-no-null.test.cjs
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const API = path.join(__dirname, '..');

/** the line numbers of dueOf( calls whose SECOND argument is the literal null: the argument list is split on its top-level commas (parentheses, brackets and braces balanced) */
function nullCalls(text) {
  const hits = [];
  const re = /\bdueOf\(/g;
  let found;
  while ((found = re.exec(text))) {
    let depth = 1, arg = '';
    const args = [];
    for (let i = re.lastIndex; i < text.length; i++) {
      const c = text[i];
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { depth--; if (depth === 0) break; }
      if (c === ',' && depth === 1) { args.push(arg); arg = ''; } else arg += c;
    }
    args.push(arg);
    if (args.length === 2 && args[1].trim() === 'null') hits.push(text.slice(0, found.index).split('\n').length);
  }
  return hits;
}
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.js$/.test(e.name) ? [path.join(dir, e.name)] : []));
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' ')).replace(/(^|[^:])\/\/.*$/gm, '$1'); /* comments may SAY dueOf(bill, null); code may not (line numbers kept) */

ok('self-check: the guard sees a planted dueOf(bill, null) and a planted object form', nullCalls('const d = engines.dueOf(bill, null).due_date;').length === 1 && nullCalls('dueOf({ date: x.d, due_date: x.u }, null)').length === 1);
ok('self-check: the guard leaves a fed call alone', nullCalls('engines.dueOf(bill, x.creditDaysOf(bill.party))').length === 0 && nullCalls('dueOf(doc, creditDays, dueDate)').length === 0 && nullCalls('dueOf(bill)').length === 0);

const offenders = [];
for (const dir of ['lib', 'routes']) {
  for (const file of files(path.join(API, dir))) {
    if (/[\\/]lib[\\/]books-due\.js$/.test(file)) continue;
    nullCalls(strip(fs.readFileSync(file, 'utf8'))).forEach((line) => offenders.push(path.relative(API, file).split(path.sep).join('/') + ':' + line));
  }
}
ok('no dueOf(<doc>, null) in lib/ or routes/ (the reader is always fed the party credit days)', offenders.length === 0, offenders.join(' · '));
const cashflow = fs.readFileSync(path.join(API, 'lib', 'books-cashflow.js'), 'utf8');
ok('datedSide refuses a call with no creditDaysOf (the silent fallback to no days is how the readers drifted)', /typeof x\.creditDaysOf !== 'function'\) throw/.test(cashflow));

console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
