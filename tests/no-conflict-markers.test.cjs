// @guard
/**
 * no-conflict-markers.test.cjs - no tracked file under docs/ or lib/ carries a git conflict marker (a merge once left a `|||||||` line in docs/API-CHANGELOG.md and docs/FIELDS.md, both read as table text and shipped to develop, 3 Dec 2026).
 * A marker is a whole line: <<<<<<< or >>>>>>> or ||||||| followed by a space or the line end, or exactly =======.
 * Run: node tests/no-conflict-markers.test.cjs
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MARKER = /^(?:(?:<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|)(?: .*)?|=======)$/;
let pass = 0, fail = 0;
const t = (name, ok, why) => { if (ok) pass++; else { fail++; console.log('  XX  ' + name + (why ? '\n        ' + why : '')); } };

/** the lines of one text that are conflict markers → [line numbers] */
function markersIn(text) {
  return String(text).split(/\r?\n/).map((line, i) => (MARKER.test(line) ? i + 1 : 0)).filter(Boolean);
}

console.log('\nno conflict markers in docs/ and lib/');

/* hostile fixtures: the guard must see each marker, and must not see look-alikes */
t('sees <<<<<<< with a label', markersIn('a\n<<<<<<< HEAD\nb').join() === '2');
t('sees a bare =======', markersIn('a\n=======\nb').join() === '2');
t('sees >>>>>>> with a label', markersIn('>>>>>>> branch (msg)').join() === '1');
t('sees the diff3 ||||||| line with a long label', markersIn('x\n||||||| parent of 01c0a38d9 (a, b)\ny').join() === '2');
t('sees a marker in a CRLF file', markersIn('a\r\n=======\r\nb').join() === '2');
t('ignores a table row that starts with a pipe', markersIn('| a | b |\n|---|---|').length === 0);
t('ignores a comment rule and a longer run of equals', markersIn('// =======\n=========').length === 0);

const files = execFileSync('git', ['ls-files', '-z', '--', 'docs', 'lib'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
t('the file list is read', files.length > 100, files.length + ' files');
const found = [];
for (const file of files) {
  if (!fs.existsSync(path.join(ROOT, file))) continue;
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const line of markersIn(text)) found.push(file + ':' + line);
}
t('no tracked file under docs/ or lib/ holds a conflict marker', found.length === 0, found.slice(0, 10).join('\n        '));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
