// @type: unit
// @guard
/**
 * realstack-enrolled.test.cjs — A REAL-STACK FILE NO CI STEP RUNS IS ON AN EXPLICIT, DATED, OWNED LIST OR THE BUILD FAILS (QA-RS1, 2 Dec 2026).
 * WHY: the auditor-circle files (acc-265, biz-*, h2-books-door, w4bank-1130 ...) ran in no CI step, so they rotted silently: a stale asOf, a moved wages account, a month-lock rule
 * (api #1622 fixed them by hand). The pattern, not the files: nothing forced a new tests/*.realstack.cjs to be run by anything.
 * RULE: every tests/*.realstack.cjs is (a) a *-truth file (the integration job's glob runs them all), or (b) named as tests/<file> on a non-comment line of .github/workflows/ci.yml, or
 * (c) in tests/realstack-exempt.json with a reason, a backlog row, an owner and a review_by date that has not passed. A file in (c) that CI now runs fails too (delete the line); an entry whose
 * file is gone fails; a review_by in the past fails (enrol the file, or renew the line with a new reason and a new date).
 * Offline: reads files only. Run: node tests/realstack-enrolled.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');

/** the CI text without comments (a whole-line # and a trailing " # ..."), so a file named only in a comment is not "run" */
const ciRunText = (yml) => yml.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s#\s.*$/, '')).join('\n');
const isTruth = (f) => /-truth\.realstack\.cjs$/.test(f);
const inCi = (f, text) => isTruth(f) || text.includes('tests/' + f);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));

/** every problem, as a sentence; [] = green. `today` is a YYYY-MM-DD string passed in (never read inside, so the self-check can fix it) */
function problems(files, ciText, exempt, today, sitOnly) {
  const out = [], byFile = new Map(), box = new Map();
  for (const e of sitOnly || []) {
    if (box.has(e.file)) out.push(e.file + ': listed twice in tests/sit-only.json');
    box.set(e.file, e);
    for (const k of ['reason', 'run', 'owner', 'row']) if (!String(e[k] || '').trim()) out.push(e.file + ': the sit-only line has no ' + k);
    if (!files.includes(e.file)) out.push(e.file + ': sit-only line for a file that is not in tests/ - delete it');
    else if (inCi(e.file, ciText)) out.push(e.file + ': CI now runs it - delete its sit-only line');
  }
  for (const e of exempt) {
    if (byFile.has(e.file)) out.push(e.file + ': listed twice in tests/realstack-exempt.json');
    byFile.set(e.file, e);
    for (const k of ['reason', 'row', 'owner']) if (!String(e[k] || '').trim()) out.push(e.file + ': the exempt line has no ' + k);
    if (!validDate(String(e.review_by || ''))) out.push(e.file + ': review_by must be a date YYYY-MM-DD');
    else if (e.review_by < today) out.push(e.file + ': review_by ' + e.review_by + ' has passed - enrol the file in ci.yml, or renew the line with a new reason and date');
    if (!files.includes(e.file)) out.push(e.file + ': exempt line for a file that is not in tests/ - delete it');
    else if (inCi(e.file, ciText)) out.push(e.file + ': CI now runs it - delete its exempt line');
  }
  for (const f of box.keys()) if (byFile.has(f)) out.push(f + ': in both tests/sit-only.json and tests/realstack-exempt.json');
  for (const f of files) if (!inCi(f, ciText) && !byFile.has(f) && !box.has(f)) out.push('tests/' + f + ': runs in no CI step and is not in tests/realstack-exempt.json - add it to the list in the integration job of .github/workflows/ci.yml, or exempt it with a reason, a backlog row, an owner and a date');
  return out;
}

let fail = 0;
const ok = (name, cond, why) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : '\n          ' + why)); };
const E = (file, extra) => Object.assign({ file, reason: 'r', row: 'ROW-1', owner: 'cb-qa', review_by: '2026-12-16' }, extra || {});
const T = '2026-12-02';

/* both directions of the rule, on made-up files, so the guard cannot go quiet */
ok('a file in no step and no exempt list is named', problems(['a.realstack.cjs'], 'run: node tests/b.realstack.cjs', [], T).length === 1, 'an unlisted file passed');
ok('a file named in a CI step passes', problems(['a.realstack.cjs'], 'for f in tests/a.realstack.cjs; do', [], T).length === 0, 'a run file failed');
ok('a file named only in a comment is not run', problems(['a.realstack.cjs'], ciRunText('# tests/a.realstack.cjs\n  X: 1   # tests/a.realstack.cjs\n'), [], T).length === 1, 'a comment counted as a run');
ok('a *-truth file is run by the glob', problems(['x-truth.realstack.cjs'], 'for f in tests/*-truth.realstack.cjs', [], T).length === 0, 'the truth glob was not honoured');
ok('an exempt file with all four fields and a future date passes', problems(['a.realstack.cjs'], '', [E('a.realstack.cjs')], T).length === 0, 'a good exempt line failed');
ok('an exempt line missing its owner, row or reason fails', ['owner', 'row', 'reason'].every((k) => problems(['a.realstack.cjs'], '', [E('a.realstack.cjs', { [k]: '' })], T).length >= 1), 'an incomplete exempt line passed');
ok('an exempt line with a past or malformed date fails', problems(['a.realstack.cjs'], '', [E('a.realstack.cjs', { review_by: '2026-12-01' })], T).length === 1
  && problems(['a.realstack.cjs'], '', [E('a.realstack.cjs', { review_by: 'soon' })], T).length === 1, 'an expired or undated line passed');
ok('an exempt line for a file CI now runs, or a file that is gone, fails', problems(['a.realstack.cjs'], 'tests/a.realstack.cjs', [E('a.realstack.cjs')], T).length === 1
  && problems([], '', [E('gone.realstack.cjs')], T).length === 1, 'a stale exempt line passed');

const SO = (file, extra) => Object.assign({ file, reason: 'r', run: 'by hand on a box', owner: 'cb-qa', row: 'ROW-1' }, extra || {});
ok('a file on the sit-only list with reason, run line, owner and row passes', problems(['a.realstack.cjs'], '', [], T, [SO('a.realstack.cjs')]).length === 0, 'a good sit-only line failed');
ok('a sit-only line missing a field, for a gone file, or for a file CI runs, fails', ['reason', 'run', 'owner', 'row'].every((k) => problems(['a.realstack.cjs'], '', [], T, [SO('a.realstack.cjs', { [k]: '' })]).length >= 1)
  && problems([], '', [], T, [SO('gone.realstack.cjs')]).length === 1 && problems(['a.realstack.cjs'], 'tests/a.realstack.cjs', [], T, [SO('a.realstack.cjs')]).length === 1, 'a bad sit-only line passed');
ok('a file on both lists fails', problems(['a.realstack.cjs'], '', [E('a.realstack.cjs')], T, [SO('a.realstack.cjs')]).length === 1, 'a double listing passed');

/* the repo itself */
const files = fs.readdirSync(__dirname).filter((f) => /\.realstack\.cjs$/.test(f)).sort();
const ci = ciRunText(fs.readFileSync(path.join(API, '.github', 'workflows', 'ci.yml'), 'utf8'));
const exempt = JSON.parse(fs.readFileSync(path.join(__dirname, 'realstack-exempt.json'), 'utf8')).exempt;
const sitOnly = JSON.parse(fs.readFileSync(path.join(__dirname, 'sit-only.json'), 'utf8')).sit_only;
const today = new Date().toISOString().slice(0, 10); // utc-ok: the exempt dates are calendar dates, not a shop's business day
const bad = problems(files, ci, exempt, today, sitOnly);
ok(files.length + ' real-stack files: each runs in CI or is on the dated, owned exempt list', bad.length === 0, bad.join('\n          '));

console.log(fail ? '\nFAIL' : '\nPASS');
process.exitCode = fail ? 1 : 0;
