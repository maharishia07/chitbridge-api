// @guard
/**
 * tests/money-std-report.test.cjs — tools/money-std-report.cjs: what the report-only money-standard scan counts, and what it leaves alone
 * OWNS      the hand cases: a bare reduce / += / + on *_minor is one STD-FIX hit; the same site through figure() or the engines money operators is STD-OK; a sort comparator, a string join,
 *           two literals, a scale by 100 and a presence check are no hit; a `sum-ok:` line is exempt; a site inside an fmt* helper is skipped; a page's script and inline handler are read;
 *           two dates are DATEWIN; the baseline compare says which file went above and which fell
 * CALLED BY scripts/guards.cjs · CI. No database, no network: a temp folder and strings.
 * FLOW      (script text) → scanJs → hits and skipped counts · (folder) → scanAll → hits per file · (counts, baseline) → compare → fresh / gone
 * CARD      qa/guards
 * MIN unit-per-rule · MIN two-direction
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scanJs, scanAll, compare, isCopyFile } = require('../tools/money-std-report.cjs');

let checked = 0;
function check(label, run) {
  try { run(); checked++; } catch (failure) { console.error('FAIL ' + label + ': ' + failure.message); process.exitCode = 1; }
}
const kinds = (code) => scanJs(code).hits.map((hit) => hit.kind + ' ' + hit.std);

check('a bare reduce on _minor is one STD-FIX', () => assert.deepStrictEqual(kinds('const total = rows.reduce((sum, row) => sum + row.amount_minor, 0);'), ['REDUCE STD-FIX', 'ARITH STD-FIX']));
check('a += on money is one STD-FIX', () => assert.deepStrictEqual(kinds('let total = 0; for (const row of rows) { total += row.amount_minor; }'), ['ARITH STD-FIX']));
check('a plain minor plus minor is ARITH', () => assert.deepStrictEqual(kinds('const both = left.total_minor + right.tax_minor;'), ['ARITH STD-FIX']));
check('the same site through figure() is STD-OK', () => assert.deepStrictEqual(kinds('const gap = figure(left.total_minor - right.total_minor);'), ['ARITH STD-OK']));
check('the same site through Money.add is STD-OK', () => assert.deepStrictEqual(kinds('const sum = Money.add(left.total_minor, right.tax_minor + 1, cur);'), ['ARITH STD-OK']));

check('two directions: undoing a rewrite raises the count by one', () => {
  const rewritten = scanJs('let total = 0; total = Money.add(total, row.amount_minor, currency);').hits.length;
  const undone = scanJs('let total = 0; total += row.amount_minor;').hits.length;
  assert.strictEqual(undone - rewritten, 1);
});

check('a sort comparator is not a figure', () => {
  const result = scanJs('rows.sort((first, second) => second.save_minor - first.save_minor);');
  assert.strictEqual(result.hits.length, 0);
  assert.strictEqual(result.skipped.sort, 1);
});
check('a string join is not arithmetic', () => assert.deepStrictEqual(kinds("const label = 'Due ' + row.due_minor;"), []));
check('two literals are not arithmetic', () => assert.deepStrictEqual(kinds('const fixed = 100 + 5;'), []));
check('a scale by 100 is not a hit', () => assert.deepStrictEqual(kinds('const major = row.amount_minor / 100;'), []));
check('a presence check is not a money compare', () => assert.deepStrictEqual(kinds("if (row.amount_minor !== undefined || typeof row.total_minor === 'number') {}"), []));
check('a money compare of two reads is CMPMONEY', () => assert.deepStrictEqual(kinds('const same = left.total_minor === right.total_minor;'), ['CMPMONEY STD-FIX']));
check('two dates in a window are DATEWIN', () => assert.deepStrictEqual(kinds('const inside = row.from <= row.to;'), ['DATEWIN NOT-MONEY']));
check('a .filter(...).length is a COUNT', () => assert.deepStrictEqual(kinds('const open = rows.filter((row) => row.open).length;'), ['COUNT NOT-MONEY']));
check('a reduce with no strict money name (qty only, or none) is NOT-MONEY, with a money name it stays STD-FIX', () => {
  assert.deepStrictEqual(kinds('const units = rows.reduce((sum, row) => sum + row.qty, 0);'), ['REDUCE NOT-MONEY', 'ARITH NOT-MONEY']);
  assert.deepStrictEqual(kinds('const owed = rows.reduce((sum, row) => sum + row.due_minor, 0);'), ['REDUCE STD-FIX', 'ARITH STD-FIX']);
});
check('a file headed ADOPTED or vendored is a COPY and lands in perCopy, never in own money', () => {
  assert.ok(isCopyFile('/* ADOPTED from chitbridge-engines v1 */\nvar a = 1;') && isCopyFile('// vendored from the till') && !isCopyFile('var own = 1;'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'money-std-'));
  try {
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lib', 'cp.js'), '/* ADOPTED from chitbridge-engines */\nlet total = 0; total += row.amount_minor;\n');
    const result = scanAll(root, ['lib']);
    assert.deepStrictEqual({ ...result.perCopy }, { 'lib/cp.js': 1 });
    assert.deepStrictEqual({ ...result.perFile }, {});
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
check('a sign or zero test of a figure (> 0, === 0) is NOT-MONEY, a compare of two figures stays STD-FIX', () => {
  assert.deepStrictEqual(kinds('if (row.owed_minor > 0 && row.paid_minor === 0) {}'), ['CMPMONEY NOT-MONEY', 'CMPMONEY NOT-MONEY']);
  assert.deepStrictEqual(kinds('const same = left.total_minor === right.total_minor;'), ['CMPMONEY STD-FIX']);
});
check('toFixed on money is ROUND', () => assert.deepStrictEqual(kinds('const text = row.amount_minor.toFixed(2);'), ['ROUND STD-FIX']));

check('a sum-ok line is exempt and counted', () => {
  const result = scanJs('let total = 0;\n// sum-ok: a tool total\ntotal += row.amount_minor;');
  assert.strictEqual(result.hits.length, 0);
  assert.strictEqual(result.skipped.exempt, 1);
});
check('a site inside an fmt* helper is skipped and counted', () => {
  const result = scanJs('function fmtMoney(row) { return row.amount_minor + row.tax_minor; }');
  assert.strictEqual(result.hits.length, 0);
  assert.strictEqual(result.skipped.helper, 1);
});
check('a script that does not parse says so', () => assert.strictEqual(scanJs('const = ;').hits, null));

check('a public folder: .js hits are counted per file, a page script and its handler are read, vendor is left out', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'money-std-'));
  try {
    fs.mkdirSync(path.join(root, 'public', 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(root, 'public', 'one.js'), 'let total = 0; total += row.amount_minor;\n');
    fs.writeFileSync(path.join(root, 'public', 'vendor', 'skip.js'), 'let total = 0; total += row.amount_minor;\n');
    fs.writeFileSync(path.join(root, 'public', 'page.html'), '<script>let t = a.amount_minor + b.tax_minor;</script><button onclick="x = a.amount_minor + b.tax_minor">go</button>');
    const result = scanAll(root, ['public']);
    assert.deepStrictEqual({ ...result.perFile }, { 'public/one.js': 1, 'public/page.html': 2 });
    assert.strictEqual(result.errors, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

check('the baseline compare: a file above it and a new file are fresh, a file below it is gone', () => {
  const verdict = compare({ 'lib/a.js': 3, 'lib/b.js': 1, 'lib/c.js': 2 }, { 'lib/a.js': 2, 'lib/b.js': 2, 'lib/gone.js': 1 });
  assert.deepStrictEqual(verdict.fresh, ['lib/a.js  (count 2 -> 3)', 'lib/c.js  (new file, 2 hit(s))']);
  assert.deepStrictEqual(verdict.gone, ['lib/b.js', 'lib/gone.js']);
});

console.log('money-std-report: ' + checked + ' checks passed' + (process.exitCode ? ', some FAILED' : ''));
