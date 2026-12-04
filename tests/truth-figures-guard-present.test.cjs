// @guard
/**
 * tests/truth-figures-guard-present.test.cjs — THE ONE-READER-PER-FIGURE GUARD CANNOT BE REMOVED OR EMPTIED QUIETLY (REQ-TRUTH-CHIP step 2, item 7 of its Pass test; laneIntegrityAll 4 Dec 2026).
 * OWNS      "the guard of docs/truth-figures.json exists, is run, and checks something": it fails when the FIGURES section of tests/readers-one-rule.test.cjs is deleted, the guard is
 *           taken out of the offline list, the scanner or the register is gone, or a register row has no reader to guard with.
 * CALLED BY the offline guards (the // @guard line above; scripts/guards-discover.cjs)
 * FLOW      the guard text + the guards list + tools/truth-figures-scan.cjs + docs/truth-figures.json ──▶ presence, enrolment, non-vacuous rows, a signature that finds a planted reader
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const text = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

t('the FIGURES section is still in readers-one-rule.test.cjs and reads the register', () => {
  const guard = text('tests/readers-one-rule.test.cjs');
  for (const part of ['docs/truth-figures.json', 'REGISTER.figures', 'unregistered(', 'figures hostile', 'COPY_MAX', 'BODY_BANS', 'body ban hostile']) assert.ok(guard.includes(part), 'the guard no longer holds ' + part);
});
t('readers-one-rule.test.cjs is still in the offline guards list', () => {
  const lists = fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => /^guards-list.*\.cjs$/.test(f)).map((f) => text('scripts/' + f)).join('\n');
  assert.ok(lists.includes('readers-one-rule.test.cjs'), 'the guard is not run: add it back to scripts/guards-list-4.cjs');
});
t('the scanner finds a planted reader of a signature, and nothing where there is none', () => {
  const scan = require('../tools/truth-figures-scan.cjs'), files = { 'lib/x.js': 'function a() {\n  return agedTotals(1);\n}\n', 'lib/y.js': 'function b() {\n  return 2;\n}\n' };
  assert.deepStrictEqual([...scan.functionsMatching('agedTotals\\(', Object.keys(files), (f) => files[f]).keys()], ['lib/x.js:a']);
});
t('the register has rows, every row a reader to guard with, and some baseline or reader rows overall', () => {
  const register = JSON.parse(text('docs/truth-figures.json'));
  assert.ok(register.figures.length >= 13, 'only ' + register.figures.length + ' figures');
  assert.deepStrictEqual(register.figures.filter((f) => !(f.computes.length + f.reuses.length)).map((f) => f.key), []);
  assert.ok(register.figures.reduce((n, f) => n + f.computes.length + f.reuses.length + f.baseline.length + f.excluded.length, 0) >= 50, 'the register lists fewer than 50 readers in all: it looks emptied');
});
console.log(process.exitCode ? 'truth-figures-guard-present FAILED' : 'truth-figures-guard-present ok (' + pass + ' checks)');
