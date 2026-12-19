// @type: unit
// @guard
/**
 * tests/sample-no-real-ids.test.cjs — NO REAL IDENTITY IN SAMPLE, FIXTURE OR DEMO DATA (the owner rule "no real brands/identities in samples"; 5 Dec 2026).
 * OWNS      the list of KNOWN-REAL registration numbers (the ATO's own ABN, and the buyer number the gallery once carried) and the scan that
 *           fails when any appears — spaced, dashed or bare — in ANY tracked file of this repo (samples, goldens, gallery pages, tests, tools).
 *           The one sample identity lives in tests/helpers/sample-identity.js; a test that needs "a valid ABN" reads it from there.
 * TWIN     of chitbridge-engines tests/sample-no-real-ids.test.js (the engines copy owns the one sample identity helper); keep KNOWN_REAL in step.
 * CALLED BY node tests/run.cjs (every *.test.js) · no network. This file is the only place a known-real number is written (it is skipped by the scan).
 * ADD       a real number you find to KNOWN_REAL (with who it belongs to, when known); never delete one.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const KNOWN_REAL = [
  { kind: 'ABN', digits: '51824753556', whose: "the ATO's own ABN" },
  { kind: 'ABN', digits: '53004085616', whose: 'a real-looking ABN the engines gallery buyer once carried' },
  { kind: 'ACN', digits: '824753556', whose: "the ATO's own ACN (the tail of its ABN)" },
  { kind: 'ACN', digits: '004085616', whose: 'the ACN inside the buyer ABN above' }
];
const sep = '[ \\-]?';
const patternOf = (digits) => new RegExp('(?<!\\d)' + digits.split('').join(sep) + '(?!\\d)');
const hitsIn = (text) => KNOWN_REAL.filter((k) => patternOf(k.digits).test(text)).map((k) => k.kind + ' ' + k.digits + ' (' + k.whose + ')');
/* the matcher itself: it finds each known-real number in every written form (a guard that cannot fail is no guard) */
KNOWN_REAL.forEach((k) => {
  const d = k.digits;
  [d, d.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4'), d.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3-$4'), 'ABN ' + d + ',', '"' + d + '"'].forEach((form) => assert.ok(hitsIn('x ' + form + ' y').some((h) => h.includes(' ' + d + ' ')), 'the scan must see ' + form));
});
assert.deepStrictEqual(hitsIn('a longer number ' + KNOWN_REAL[0].digits + '7 and 9' + KNOWN_REAL[0].digits), [], 'a longer digit run is not the number');
/* the sample identity is made up: not on the list, and it passes the ABR modulus-89 check */
const abnOk = (s) => { const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19], d = s.split('').map(Number); d[0] -= 1; return d.reduce((a, x, i) => a + x * w[i], 0) % 89 === 0; };
['12345679016', '98765432122'].forEach((abn) => { assert.ok(abnOk(abn), abn + ' passes the ABN check digit'); assert.deepStrictEqual(hitsIn(abn), []); });
/* the scan: every tracked file of the repo */
const root = path.join(__dirname, '..');
const me = path.relative(root, __filename).split(path.sep).join('/');
const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.name === '.git' || e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.posix.join(dir, e.name)) : [path.posix.join(dir, e.name)]));
let files;
try { files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch (e) { files = []; }
if (files.length < 100) files = walk('.').map((f) => f.replace(/^\.\//, '')); /* a box image with no git: walk the folder instead */
assert.ok(files.length > 100, 'the repo files were listed');
const found = [];
files.filter((f) => f !== me && !/\.(png|jpe?g|gif|ico|woff2?|pdf|zip|gz)$/i.test(f)).forEach((f) => {
  let text;
  try { if (fs.statSync(path.join(root, f)).size > 8 * 1024 * 1024) return; text = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { return; }
  hitsIn(text).forEach((h) => found.push(f + ': ' + h));
});
assert.deepStrictEqual(found, [], 'a known-real registration number is in a sample/fixture/demo file: use tests/helpers/sample-identity.js and regenerate the goldens');
console.log('sample-no-real-ids: ok (' + files.length + ' files scanned) · ' + (files.length + KNOWN_REAL.length) + ' checks');
