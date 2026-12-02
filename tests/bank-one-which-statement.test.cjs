// @type: unit
// @guard
/**
 * tests/bank-one-which-statement.test.cjs - bank 1201 (2026-11-30, M): "WHICH STATEMENT" has ONE query, and a figure the row does not carry is null, never 0.
 * OWNS      GUARD: the only `DISTINCT ON (<alias>.account_id)` read of bank_rec_log in lib/ and routes/ sits in lib/bank-rec-log.js, twice (the run rule and the any-run mode), both reached through
 *           newestSignedSql; LATEST_SQL and NEWEST_ANY_SQL are one-line names of it. A second "which statement" query anywhere is red (root of FABLE-1130C-01).
 *           G-6: statementMinor / booksSignedMinor / apart_minor read a missing closing as null. Hand figures (cafe, AUD, account 1500): bank 2149100 vs books 2141600 = apart 7500; 2121250 vs 2121250 = 0;
 *           a projected row with the books figure 2121250 and NO bank closing = statement null, apart null (before: statement 0, apart 2121250).
 * CI runs it (never on the laptop).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const BL = require(API + '/lib/bank-rec-log');
const BST = require(API + '/lib/bank-status');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const sources = [];
for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(API, dir))) if (f.endsWith('.js')) sources.push({ file: dir + '/' + f, text: fs.readFileSync(path.join(API, dir, f), 'utf8') });
/* every "newest per account" read over the sign-off table: DISTINCT ON (x.account_id) with bank_rec_log in its own SELECT (the next 700 characters) and the statement kind (the next 1500) */
const picks = [];
for (const { file, text } of sources) {
  const re = /DISTINCT\s+ON\s*\(\s*\w*\.?account_id\s*\)/g;
  let m;
  while ((m = re.exec(text))) if (/bank_rec_log/.test(text.slice(m.index, m.index + 700)) && /kind\s*=\s*'statement'/.test(text.slice(m.index, m.index + 1500))) picks.push(file);
}
const stray = [...new Set(picks)].filter((f) => f !== 'lib/bank-rec-log.js');
ok('GUARD: no file outside lib/bank-rec-log.js picks the newest sign-off per account', stray.length === 0, 'second "which statement" query in: ' + stray.join(', '));
ok('GUARD: lib/bank-rec-log.js has exactly the two modes of the one picker (run rule, any run)', picks.filter((f) => f === 'lib/bank-rec-log.js').length === 2, 'found ' + picks.length);
const own = sources.find((s) => s.file === 'lib/bank-rec-log.js').text;
ok('GUARD: LATEST_SQL and NEWEST_ANY_SQL only name the picker', /const LATEST_SQL = \([^)]*\) => newestSignedSql\(/.test(own) && /const NEWEST_ANY_SQL = \([^)]*\) => newestSignedSql\(/.test(own));

/* the two modes keep their meaning */
const run = BL.LATEST_SQL('$1'), any = BL.NEWEST_ANY_SQL('$1');
ok('run mode keeps the unbroken-run rule', /first_gap/.test(run) && /ORDER BY c\.account_id, c\.period_to DESC, c\.seq DESC/.test(run));
ok('any mode ignores the run, same order and same LIVE filter', !/first_gap/.test(any) && /ORDER BY b\.account_id, b\.period_to DESC, b\.seq DESC/.test(any) && /kind = 'statement'/.test(any) && any === BL.newestSignedSql('$1', { run: false }));
ok('run mode through the picker is LATEST_SQL, with the day bound and the end column', BL.newestSignedSql('$1', { asOfParam: '$2', withEnd: true }) === BL.LATEST_SQL('$1', '$2', true) && /period_to <= \$2::date/.test(BL.LATEST_SQL('$1', '$2')));
ok('any mode takes no day bound (it never had one)', !/::date/.test(any));

/* G-6 */
ok('statementMinor / booksSignedMinor: missing is null, a real 0 stays 0', BST.statementMinor({}) === null && BST.booksSignedMinor({ closing_books_minor: null }) === null && BST.statementMinor({ closing_bank_minor: 0 }) === 0 && BST.booksSignedMinor({ closing_books_minor: '2121250' }) === 2121250);
const row = (o) => Object.assign({ account_id: 'A', currency: 'AUD', period_to: '2026-10-31', difference_minor: 0, seq: 1 }, o);
const line = (o) => BL.asAtOf([row(o)], '2026-10-31').accounts[0];
const full = line({ closing_bank_minor: 2149100, closing_books_minor: 2141600 });
ok('2149100 vs 2141600: statement 2149100, books 2141600, apart 7500', full.statement_minor === 2149100 && full.books_signed_minor === 2141600 && full.apart_minor === 7500, JSON.stringify(full));
ok('2121250 vs 2121250: apart 0 (a real zero is still a zero)', line({ closing_bank_minor: 2121250, closing_books_minor: 2121250 }).apart_minor === 0);
const half = line({ closing_books_minor: 2121250 });
ok('projected row with no bank closing: statement null and apart null, never 0 / 2121250', half.statement_minor === null && half.apart_minor === null, JSON.stringify(half));
const noBooks = line({ closing_bank_minor: 2121250 });
ok('projected row with no books figure: books_signed null, books_now null, apart null', noBooks.books_signed_minor === null && noBooks.books_now_minor === null && noBooks.apart_minor === null, JSON.stringify(noBooks));

/* B-1 (critic 30 Nov, finding 5): "work waiting after the last signed statement" counts LIVE statements only, so an undone sign-off cannot hide the marks made before it */
ok('B-1: unsigned() takes MAX(seq) over LIVE statements only', /MAX\(seq\) FROM bank_rec_log WHERE entity_id = \$1 AND kind = 'statement' AND \$\{Reopen\.LIVE\('bank_rec_log'\)\}/.test(own));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
