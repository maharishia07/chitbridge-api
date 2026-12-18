// @guard
/**
 * books-class-one-reader.test.cjs — MOVEIN-RECLASS-1: ONE reader of "a ledger's class as at a date" (books-class-as-at), and a ratchet on the readers that still read the class columns off the live row.
 * (1) The engine path (lib/books.js) turns a stored row or journal line into the engine's shape ONLY through the ledger context's rowOf / lineOf (the reader): no direct E.balanceOf( / E.lineOf( call, and lineRows needs the context.
 * (2) RATCHET (slice B moves them): the lib/ and routes/ files that read nature / sch3_line / saft_grouping straight off a ledger row are listed in tests/fixtures/class-readers-slice-b.json with their counts; a NEW file or a higher count fails.
 *     Fails when the reader is removed: delete the remap in books.js and (1) fails; add a new direct reader and (2) fails.
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const books = fs.readFileSync(path.join(ROOT, 'lib', 'books.js'), 'utf8');
ok('books.js builds engine rows through the reader only (no direct engines.balanceOf( outside the context)', (books.match(/engines\.balanceOf\(/g) || []).length === 1 && /rowOf: \(item\) => classAt\.balanceRow\(links, engines\.balanceOf\(/.test(books));
ok('books.js builds engine lines through the reader only (no direct engines.lineOf( outside the context, none as a bare map callback)', (books.match(/engines\.lineOf\b/g) || []).length === 1 && /lineOf: \(row\) => classAt\.lineRow\(links, engines\.lineOf\(row\)\)/.test(books));
ok('lineRows takes its lines through the context (ctx.lineOf)', /const lineRows = async \([^)]*ctx\) => .*\.map\(ctx\.lineOf\)/.test(books));
ok('the carry key carries the link stamp', /classAt\.stamp\(ledgerContext\.links\)/.test(books));
ok('a real ledger is never given a reserved code (freeCodeUnder adds the reserved block)', /classAt\.reservedCodes\(pack\.country, key\.code\)/.test(books));
const found = {};
const scan = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).forEach((f) => {
  if (/^(tax-engine\.browser|reg-|books-class-as-at)/.test(f)) return;
  const n = (fs.readFileSync(path.join(ROOT, dir, f), 'utf8').match(/\b(la|a|a2|ab|oa|ta|sa|ca|m|p|ac|acc|account|ledger_account)\.(nature|sch3_line|saft_grouping)\b/g) || []).length;
  if (n) found[dir + '/' + f] = n;
});
scan('lib'); scan('routes');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'class-readers-slice-b.json'), 'utf8'));
for (const [file, n] of Object.entries(found)) ok('ratchet: ' + file + ' reads the class off the row ' + n + ' time(s), allowed ' + (base[file] || 0), n <= (base[file] || 0), 'a NEW direct reader of nature / sch3_line / saft_grouping: read it through books-class-as-at, or (slice B) list it');
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
