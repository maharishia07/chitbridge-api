'use strict';
// @guard
/**
 * tests/money-by-currency.test.cjs — 9zz25: A TOTAL OVER MORE THAN ONE CURRENCY IS SPLIT PER CURRENCY, NEVER SUMMED ACROSS THEM (the owner, 19 Dec 2026, ATHI-DECISIONS 16)
 *
 * OWNS      (1) the wrapper lib/books-money-ops.js totalsByCurrency, both ways (a mixed AUD + NZD split, a row with no currency listed apart, a figure not whole listed apart, the cap of 10 with the full count, one currency = the old sum,
 *           the invariant rows = Σ n + unpriced + not_comparable.count) · (2) the ratchet on bare `sumMinor` uses per lib/routes/middleware file against tests/summinor-baseline.json (each bare sumMinor REFUSES a second currency with a 409, so a new one is a
 *           new cross-currency sum that was not split): a count may only go DOWN; a file not in the baseline holds none; the books-money-ops definition is the one exempt file · (3) the NAMED EXCLUSIONS (returns, BAS/GST boxes, lodged, filed, sealed, signed-off)
 *           never call the wrapper (they stay on the books' own currency and a second currency stays a refusal).
 * CALLED BY scripts/guards.cjs (enrolled by the @guard marker above)
 * FLOW      read each source file → comments and string text blanked (tests/lib/zero-test-scan.cjs codeOnly) → count `sumMinor` words per file → compare with the baseline → plant-and-bite proof of the scan
 * CARD      14-accounting/README
 *
 * ⚠️ Never raise a baseline number to make this green. To lower after a migration:  SUMMINOR_WRITE=1 node tests/money-by-currency.test.cjs  (it only lowers; the first run with SUMMINOR_INIT=1 writes the file).
 */
const fs = require('fs');
const path = require('path');
const scan = require('./lib/zero-test-scan.cjs');
const Ops = require('../lib/books-money-ops');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('   ok   ' + name); }
  else { fail++; console.log('   FAIL ' + name + (detail ? '\n          ' + detail : '')); }
};

/* (1) the wrapper */
const row = (id, currency, value) => ({ id, currency, value });
const run = (rows) => Ops.totalsByCurrency(rows, (r) => r.value, (r) => r.currency, (r) => r.id);
const mixed = run([row('a', 'AUD', 10000), row('b', 'AUD', 5000), row('c', 'NZD', 8000), row('d', null, 700), row('e', 'AUD', null), row('f', 'NZD', 12.5)]);
ok('a mixed AUD + NZD list is split per currency, biggest first, never added across', JSON.stringify(mixed.by_currency) === JSON.stringify([{ currency: 'AUD', minor: 15000, n: 2 }, { currency: 'NZD', minor: 8000, n: 1 }]), JSON.stringify(mixed.by_currency));
ok('a row with no currency is listed apart (reason no_currency) and its money left out', mixed.no_currency === 1 && mixed.not_comparable.rows.some((r) => r.id === 'd' && r.reason === 'no_currency'));
ok('a figure that is not whole is listed apart (reason not_whole), never summed', mixed.not_comparable.rows.some((r) => r.id === 'f' && r.reason === 'not_whole') && mixed.not_comparable.count === 2);
ok('a priced row with no value is counted unpriced, adds nothing and is not listed', mixed.unpriced === 1 && !mixed.not_comparable.rows.some((r) => r.id === 'e'));
ok('the invariant: rows = Σ n + unpriced + not_comparable.count', 6 === mixed.by_currency.reduce((total, bucket) => total + bucket.n, 0) + mixed.unpriced + mixed.not_comparable.count); // sum-ok: a test count
const one = run([row('a', 'AUD', 100), row('b', 'AUD', 250)]);
ok('one currency is the old single sum', one.by_currency.length === 1 && one.by_currency[0].minor === 350 && one.by_currency[0].minor === Ops.sumMinor([100, 250], 'AUD') && one.not_comparable.count === 0);
const many = run(Array.from({ length: 25 }, (_, i) => row('x' + i, null, 1)));
ok('the not-comparable list is capped at 10 with the full count beside', many.not_comparable.rows.length === 10 && many.not_comparable.count === 25 && many.no_currency === 25 && many.by_currency.length === 0);
ok('no rows: nothing, no throw', run([]).by_currency.length === 0 && run(null).not_comparable.count === 0);
ok('a text figure is not whole (never read as a number)', run([row('t', 'AUD', '100')]).not_comparable.rows[0].reason === 'not_whole');

/* (2) the ratchet */
const BASELINE_FILE = path.join(__dirname, 'summinor-baseline.json');
const EXEMPT = new Set(['lib/books-money-ops.js']); /* the definition and the export */
const hitsOf = (source) => scan.codeOnly(source).match(/\bsumMinor\b/g) || [];
const files = scan.sourceFiles().filter((file) => !EXEMPT.has(file));
const counts = scan.countsOver(files, scan.readDisk, hitsOf);
const sum = (o) => Object.keys(o).reduce((total, file) => total + o[file], 0); // sum-ok: a tool total over guard counts
const raised = (now, base) => Object.keys(now).filter((file) => now[file] > (base[file] || 0)).map((file) => file + ' has ' + now[file] + ' (baseline ' + (base[file] || 0) + ')');
const lowered = (now, base) => Object.keys(base).filter((file) => (now[file] || 0) < base[file]).map((file) => file + ' is down to ' + (now[file] || 0) + ' (baseline ' + base[file] + ')');

if (process.env.SUMMINOR_INIT && !fs.existsSync(BASELINE_FILE)) fs.writeFileSync(BASELINE_FILE, JSON.stringify({ note: 'bare sumMinor uses per file (each refuses a second currency): may only fall; migrate a site to books-money-ops totalsByCurrency (9zz25), never raise', summinor_files: counts }, null, 1) + '\n');
const BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
if (process.env.SUMMINOR_WRITE) {
  const refused = raised(counts, BASELINE.summinor_files);
  if (refused.length) { console.log('refused, a count is above its baseline:\n  ' + refused.join('\n  ')); process.exit(1); }
  fs.writeFileSync(BASELINE_FILE, JSON.stringify({ note: BASELINE.note, summinor_files: counts }, null, 1) + '\n');
  console.log('baseline lowered: ' + sum(counts) + ' bare sumMinor uses');
  process.exit(0);
}
const up = raised(counts, BASELINE.summinor_files);
ok('no file gains a bare sumMinor (' + sum(counts) + ' now in ' + Object.keys(counts).length + ' files; baseline ' + sum(BASELINE.summinor_files) + '): a new total over rows is split with totalsByCurrency', up.length === 0, up.join('\n          '));
const down = lowered(counts, BASELINE.summinor_files);
if (down.length) console.log('   WARN baseline is above the code (a migration landed): lower tests/summinor-baseline.json with SUMMINOR_WRITE=1\n          ' + down.join('\n          '));

/* the scan bites: a plant is found; a comment, a string and a call to the wrapper are not */
const planted = {
  'lib/zz-call.js': 'const t = Ops.sumMinor(rows, cur);\n',
  'lib/zz-bare.js': 'const t = sumMinor(rows, cur);\n',
  'lib/zz-rename.js': 'const { sumMinor: add } = require("./books-money-ops");\n'
};
const clean = {
  'lib/zz-comment.js': '// sumMinor is how it used to add\n/* sumMinor */\n',
  'lib/zz-string.js': 'const word = "sumMinor";\n',
  'lib/zz-wrapper.js': 'const t = Ops.totalsByCurrency(rows, pick, cur, id);\n'
};
const read = (file) => planted[file] || clean[file];
const plantedCounts = scan.countsOver(Object.keys(planted), read, hitsOf), cleanCounts = scan.countsOver(Object.keys(clean), read, hitsOf);
ok('the scan finds a call, a bare call and a destructure rename', Object.keys(plantedCounts).length === 3, JSON.stringify(plantedCounts));
ok('the scan ignores a comment, a string and a totalsByCurrency call', Object.keys(cleanCounts).length === 0, JSON.stringify(cleanCounts));
ok('a planted extra call in a file at baseline FAILS the ratchet', raised({ ...counts, 'lib/zz-call.js': 1 }, BASELINE.summinor_files).length === 1);
ok('a count that goes DOWN is not a failure', raised({}, BASELINE.summinor_files).length === 0);

/* (3) the named exclusions never call the wrapper */
const EXCLUDED = /^(lib\/books-period[-a-z]*|lib\/books-return[-a-z]*|lib\/books-cashflow-return|lib\/bank-rec-signoff|lib\/tax-lines)\.js$/;
const callers = scan.sourceFiles().filter((file) => EXCLUDED.test(file) && /\btotalsByCurrency\b/.test(scan.codeOnly(scan.readDisk(file))));
ok('no tax return, BAS/GST box, lodged, sealed or signed-off file calls totalsByCurrency (a second currency stays a refusal there)', callers.length === 0, callers.join(', '));

console.log('\nmoney-by-currency: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
