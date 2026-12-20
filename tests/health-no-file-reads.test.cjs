// @guard
'use strict';
/**
 * tests/health-no-file-reads.test.cjs: 21 Dec 2026 (lane engines-recv-quad-1220). GET /health used to call capabilities.counts() (twice), and every call opened every lib/*.js and app/*.js file
 * (engineDrift) plus a stat per manifest file: about 130 ms of synchronous reads per call, 26 s of a 200 s sit-grund profile, all of it on the event loop while the practice sweep ran.
 * Files and pins change only with a deploy, so counts() is read once when the module loads. This test counts the fs calls: ZERO after load, however often it is asked; the value is exactly what a fresh read gives.
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const caps = require('../lib/capabilities');
const calls = { n: 0 };
const names = ['readFileSync', 'readdirSync', 'existsSync', 'statSync', 'openSync', 'lstatSync'];
const real = {};
names.forEach((k) => { real[k] = fs[k]; fs[k] = function () { calls.n++; return real[k].apply(this, arguments); }; });
const restore = () => names.forEach((k) => { fs[k] = real[k]; });

it('counts() asked 200 times touches no file', () => {
  try { for (let i = 0; i < 200; i++) caps.counts(); } finally { restore(); }
  assert.strictEqual(calls.n, 0, calls.n + ' file calls for 200 /health reads');
});
it('what it reports is what a fresh read of the same folder gives (integers, same three keys)', () => {
  const shown = caps.counts(), fresh = caps.counts(ROOT + '/.');
  assert.deepStrictEqual(shown, fresh);
  assert.deepStrictEqual(Object.keys(shown), ['required', 'missing', 'engine_drift']);
  assert.ok(Object.values(shown).every(Number.isInteger));
});
it('a caller cannot change the cached answer, and another folder is read fresh (the scratch roots of tests/capabilities)', () => {
  const one = caps.counts(); one.missing = 99;
  assert.notStrictEqual(caps.counts().missing, 99);
  assert.strictEqual(caps.counts(path.join(ROOT, 'no-such-folder')).missing, caps.MANIFEST.files.length);
});
it('the /health route itself opens no file (a read of its source finds no fs call)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes', 'health.js'), 'utf8');
  assert.ok(!/\bfs\.(readFileSync|readdirSync|existsSync|statSync)\b|require\('fs'\)/.test(src), 'routes/health.js reads a file per call');
});
console.log(pass + ' checks');
