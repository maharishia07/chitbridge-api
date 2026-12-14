'use strict';
// @guard
/**
 * tests/money-zero-test-ratchet.test.cjs — A BARE ZERO/SIGN TEST ON A RAW ROW MONEY FIELD GOES THROUGH THE HELPER (L1-ZG, rule of 13 Dec by cb-critic + cb-accounting).
 *
 * OWNS      the count of bare zero/sign tests on raw `*_minor` property reads (`x.foo_minor === 0`, `!== 0`, `> 0`, `< 0`, `>= 0`, `<= 0`, `== 0`, `!x.foo_minor`)
 *           in lib/, routes/ and middleware/ (ADOPTED engine copies and tests/ left out), per file, against tests/zero-test-baseline.json: the count may not go UP (FAIL); when it goes
 *           DOWN the guard only WARNS (a line is printed, the run passes) so stacked PRs that fix sites land in any order; whoever lands last lowers the baseline. ALSO every `{ blank: 'zero' }` call site: one that has no one-line reason comment (same line or the line above)
 *           is counted and may not grow (cb-accounting: only on a KNOWN line, never on a balance). The shapes live in ONE list, tests/lib/zero-test-scan.cjs.
 *           A test on a value that already came out of a money helper (sumMinor, diffMinor, sumWhole ...) is not a `.x_minor` read and may stay bare.
 * CALLED BY scripts/guards.cjs (enrolled by the @guard marker above). No site is fixed here: each owner moves its sites onto engines signMinor / isZeroMinor (the api gets them at the v1.146.x re-vendor).
 * FLOW      read each source file → comments and string text blanked → each shape per line → count per file → compare with the baseline → plant-and-bite checks
 * CARD      14-accounting/README
 *
 * ⚠️ Never raise a baseline number to make this green: the site is the second reader of a field's sign. To lower after a fix:  ZERO_TEST_WRITE=1 node tests/money-zero-test-ratchet.test.cjs
 * (it only lowers; a count above the baseline is refused).
 */
const fs = require('fs');
const path = require('path');
const scan = require('./lib/zero-test-scan.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('   ok   ' + name); }
  else { fail++; console.log('   FAIL ' + name + (detail ? '\n          ' + detail : '')); }
};

const BASELINE_FILE = path.join(__dirname, 'zero-test-baseline.json');
const BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
const sum = (counts) => Object.keys(counts).reduce((total, file) => total + counts[file], 0);

/** the lines that went up: [] when no file holds more than its baseline (a file not in the baseline holds none) */
const raised = (counts, baseline) => Object.keys(counts).filter((file) => counts[file] > (baseline[file] || 0)).map((file) => file + ' has ' + counts[file] + ' (baseline ' + (baseline[file] || 0) + ')');
/** the files that went down: a WARN line only, never a fail (Athi lane L1-ZG verdict, cb-api 13 Dec: PRs landing in another order must not redden) */
const lowered = (counts, baseline) => Object.keys(baseline).filter((file) => (counts[file] || 0) < baseline[file]).map((file) => file + ' is down to ' + (counts[file] || 0) + ' (baseline ' + baseline[file] + ')');

const unreasoned = (source) => scan.blankZeroSites(source).filter((site) => !site.reasoned);

const files = scan.sourceFiles();
const zeroCounts = scan.countsOver(files, scan.readDisk, scan.zeroTestHits);
const blankAll = scan.countsOver(files, scan.readDisk, scan.blankZeroSites);
const blankBare = scan.countsOver(files, scan.readDisk, unreasoned);

if (process.env.ZERO_TEST_WRITE) {
  const refused = raised(zeroCounts, BASELINE.zero_tests).concat(raised(blankBare, BASELINE.blank_zero_unreasoned));
  if (refused.length) { console.log('refused, a count is above its baseline (a ratchet only lowers):\n  ' + refused.join('\n  ')); process.exit(1); }
  fs.writeFileSync(BASELINE_FILE, JSON.stringify({ note: BASELINE.note, zero_tests: zeroCounts, blank_zero_unreasoned: blankBare }, null, 1) + '\n');
  console.log('baseline lowered: ' + sum(zeroCounts) + ' bare zero tests, ' + sum(blankBare) + ' unreasoned blank-zero sites');
  process.exit(0);
}

console.log('\n══ BARE ZERO/SIGN TESTS ON RAW *_minor FIELDS (L1-ZG) ══\n');

const up = raised(zeroCounts, BASELINE.zero_tests);
ok('no file gains a bare zero/sign test on a raw *_minor field (' + sum(zeroCounts) + ' now in ' + Object.keys(zeroCounts).length + ' of ' + files.length + ' files; baseline ' + sum(BASELINE.zero_tests) + ') — use signMinor / isZeroMinor, never raise the baseline', up.length === 0, up.join('\n          '));
const down = lowered(zeroCounts, BASELINE.zero_tests);
if (down.length) console.log('   WARN baseline is above the code (a fix landed): lower tests/zero-test-baseline.json with ZERO_TEST_WRITE=1\n          ' + down.join('\n          '));

const blankUp = raised(blankBare, BASELINE.blank_zero_unreasoned);
ok('every { blank: \'zero\' } site carries a one-line reason comment (' + sum(blankAll) + ' sites, ' + sum(blankBare) + ' without one; baseline ' + sum(BASELINE.blank_zero_unreasoned) + ') — only on a KNOWN line, never on a balance', blankUp.length === 0, blankUp.join('\n          '));
const blankDown = lowered(blankBare, BASELINE.blank_zero_unreasoned);
if (blankDown.length) console.log('   WARN blank-zero baseline is above the code: lower it with ZERO_TEST_WRITE=1\n          ' + blankDown.join('\n          '));

console.log('\n  per file (bare zero tests, today):');
Object.keys(zeroCounts).sort((a, b) => zeroCounts[b] - zeroCounts[a] || a.localeCompare(b)).forEach((file) => console.log('    ' + String(zeroCounts[file]).padStart(3) + '  ' + file));

/* down only warns: a file below its baseline is reported by lowered() yet is never "raised" */
ok('a count that goes DOWN is not a failure: lowered() reports it, raised() does not', lowered({ ...BASELINE.zero_tests, 'lib/books.js': 0 }, BASELINE.zero_tests).length === 1 && raised({ ...BASELINE.zero_tests, 'lib/books.js': 0 }, BASELINE.zero_tests).length === 0);

/* the scan bites: every shape, planted in a file that is not on disk, is found; a helper output and a string are not */
const planted = {
  'lib/zz-eq.js': 'if (row.paid_minor === 0) done();\n',
  'lib/zz-ne.js': 'const open = rows.filter((bill) => bill.owed_minor !== 0);\n',
  'lib/zz-gt.js': 'return held.owed_minor > 0;\n',
  'lib/zz-lt.js': 'const credit = x.balance_minor < 0;\n',
  'lib/zz-ge.js': 'ok = x.net_minor >= 0;\n',
  'lib/zz-le.js': 'ok = x.net_minor <= 0;\n',
  'lib/zz-loose.js': 'if (x.paid_minor == 0) skip();\n',
  'lib/zz-not.js': 'if (!x.due_minor) return;\n',
  'lib/zz-rev.js': 'if (0 < x.due_minor) pay();\n',
  'lib/zz-wrapped.js': 'if (Number(x.due_minor || 0) > 0) pay();\n'
};
const found = scan.countsOver(Object.keys(planted), (file) => planted[file], scan.zeroTestHits);
ok('the scan bites: each of ' + Object.keys(planted).length + ' planted shapes (===, !==, >, <, >=, <=, ==, !x, reversed 0 <, Number(x || 0) >) is found in a file not in the baseline', Object.keys(found).length === Object.keys(planted).length, 'found ' + Object.keys(found).join(', '));
ok('the ratchet bites: a planted bare test in a NEW file is "raised" against the real baseline', raised(found, BASELINE.zero_tests).length === Object.keys(planted).length);
ok('the ratchet bites: one more test in a baselined file is "raised", the same count is not', raised({ 'lib/books.js': (BASELINE.zero_tests['lib/books.js'] || 0) + 1 }, BASELINE.zero_tests).length === 1 && raised({ 'lib/books.js': BASELINE.zero_tests['lib/books.js'] }, BASELINE.zero_tests).length === 0);

const helperOutput = [
  'const left = diffMinor(a.total_minor, b.paid_minor, cur);\nif (left > 0) pay();\n',
  'const all = sumMinor(rows.map((r) => r.amount_minor), cur);\nif (all === 0) skip();\n',
  'if (signMinor(row.owed_minor, cur) > 0) pay();\n',
  'if (isZeroMinor(row.owed_minor, cur)) skip();\n',
  'const sql = "WHERE c.paid_minor > 0";\nconst q = `SELECT 1 WHERE o.owed_minor <> 0 AND o.due_minor > 0`;\n',
  '// row.owed_minor > 0 is the old way\nconst n = row.owed_minor + 1; const m = row.owed_minor.toFixed(0) > 0;\n'
];
ok('NOT flagged: a test on a value that came out of a helper, the helper calls themselves, SQL text in a string, a comment, arithmetic and a method call on a field', helperOutput.every((text) => scan.zeroTestHits(text).length === 0), helperOutput.map((text) => scan.zeroTestHits(text).length).join(','));
ok('a ${ } expression inside a template literal is still code: `${row.paid_minor > 0 ? 1 : 2}` is found', scan.zeroTestHits('const a = `n ${row.paid_minor > 0 ? 1 : 2} x`;\n').length === 1);

const blankPlanted = [
  "const a = fmt(n, { blank: 'zero' });\n",
  "// the known line: a nil GST row prints as a dash\nconst b = fmt(n, { blank: 'zero' });\n",
  "const c = fmt(n, { blank: 'zero' }); // a nil row of the GST summary, never a balance\n"
];
const bare = blankPlanted.map((text) => unreasoned(text).length);
ok('blank-zero bites: a bare site is counted, a site with a reason on the line above or on its own line is not (' + bare.join(',') + ')', bare[0] === 1 && bare[1] === 0 && bare[2] === 0 && blankPlanted.every((text) => scan.blankZeroSites(text).length === 1));
ok('blank-zero ratchet bites: a planted bare site in a new file is raised against the baseline', raised(scan.countsOver(['lib/zz-blank.js'], () => blankPlanted[0], unreasoned), BASELINE.blank_zero_unreasoned).length === 1);

console.log('\n  ' + pass + ' passed, ' + fail + ' failed · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
