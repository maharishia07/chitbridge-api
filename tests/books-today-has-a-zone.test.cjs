'use strict';
// @guard
/**
 * tests/books-today-has-a-zone.test.cjs - a day written or compared by the books is the SHOP's day: shop-clock today() with no argument is UTC's day (yesterday in Sydney until about 11 in the morning).
 *
 * OWNS      the scan of lib/books*.js and routes/books.js for a today() with nothing in it, and the debt list: the uses known on 1 Jan 2027, per file. A count may only go DOWN; a file not listed holds none.
 * CALLED BY scripts/guards.cjs (enrolled by the @guard marker above)
 * FLOW      read each source file (comments taken out) → count → compare with DEBT → a planted call bites
 * CARD      14-accounting/README
 *
 * Never raise a number: give the call its shop (CLOCK.today(setting | zone | country), or the day the caller already holds).
 */
const { code, treeFiles } = require('./lib/money-scan.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('   ok   ' + name); }
  else { fail++; console.log('   FAIL ' + name + (detail ? '\n          ' + detail : '')); }
};

const BARE = /(?:\b[Cc][Ll][Oo][Cc][Kk]|shop-clock'\))\.today\(\s*\)/g;
const DEBT = { 'lib/books.js': 2, 'lib/books-action-queue.js': 1, 'lib/books-pack-pin.js': 1 };
const inScope = (file) => /^lib\/books[^/]*\.js$/.test(file) || file === 'routes/books.js';
const countsOf = (files, read) => Object.fromEntries(files.map((file) => [file, (read(file).match(BARE) || []).length]).filter(([, n]) => n));
const raised = (now) => Object.keys(now).filter((file) => now[file] > (DEBT[file] || 0)).map((file) => file + ' has ' + now[file] + ' (known ' + (DEBT[file] || 0) + ')');

console.log('\n== the books never ask for today without the shop ==\n');
const files = treeFiles().filter(inScope), counts = countsOf(files, code);
ok('the scan reads the books files and the books routes', files.includes('lib/books.js') && files.includes('routes/books.js'), String(files.length));
ok('no books file asks for a today without a shop beyond the known ones (' + Object.values(counts).reduce((a, b) => a + b, 0) + ' now)', raised(counts).length === 0, raised(counts).join('\n          '));
ok('a known use that has been mended is taken off the list', Object.keys(DEBT).every((file) => (counts[file] || 0) === DEBT[file]), JSON.stringify(counts));
const planted = { 'lib/books-zz.js': 'const day = CLOCK.today();\n', 'lib/books-zy.js': "const day = require('./shop-clock').today( );\n", 'lib/books-zx.js': 'const day = CLOCK.today(setting);\n' };
const found = countsOf(Object.keys(planted), (file) => planted[file]);
ok('a planted bare call is found, one with a shop is not', raised(found).length === 2 && !found['lib/books-zx.js'], JSON.stringify(found));

console.log('\nbooks-today-has-a-zone: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
