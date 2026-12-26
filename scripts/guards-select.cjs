/**
 * scripts/guards-select.cjs — A PR RUNS THE GUARDS THE CHANGE CAN REACH, PLUS A FIXED INVARIANTS LIST (cispeed, 29 Nov 2026; the owner: "PR CI = changed area + invariants; full suite on develop + nightly").
 * OWNS      the choice of which listed guards a pull request runs: the tests the KG1 trace map says reach each changed module (the web's tools/graph/trace.cjs: no second map), the invariants, the SHARED guards (below), and the rule for when to give up and run all.
 * CALLED BY scripts/guards-run.cjs (runGuards) when `--select <trace.json> --base <ref>` is on the command line (ci.yml guards job, pull_request only); every other run keeps the full list.
 * FLOW      changed files (git diff base...HEAD) ──▶ core / unmapped / non-code? ──▶ full list; else tests reaching each module + the changed tests + INVARIANTS ──▶ intersect with the list ──▶ files to run
 * OWNER     cb-qa
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { defaultBase } = require('../tools/base-ref.cjs');

/** run whatever the change, in every PR: cross-cutting guards that no single module reaches (ratchets, enrolment, schema and RLS, hosting, the runner itself) */
const INVARIANTS = ['every-test-is-enrolled', 'filesize-ratchet', 'readability-guard', 'schema-lint', 'generated-files', 'hosting-neutral', 'api-tools', 'backup-guard', 'rls-read-wide-guard', 'text-of-ratchet', 'guards-parallel'].map((name) => name + '.test.cjs');

/** a change to any of these can break anything: the whole list runs (books*, the ledger, the server, middleware, the db layer, the guards themselves, the dependency and engine pins) */
const CORE = /^(lib\/books[^/]*\.js|lib\/ledger[^/]*\.js|server\.js|middleware\/|db\/|migrations\/|governance\/|scripts\/guards|tests\/(helpers|lib|fixtures?)\/|package(-lock)?\.json|engines\.lock\.json|\.github\/|data\/)/;

/**
 * QA-249: files under docs/ that are DATA, not prose: the error register every refusal takes its words from, and the recorded contracts. The trace map follows code, so it cannot
 * name the tests behind them: #2186 changed one hint in the register, ran 348 of 1956 guards green, and three recorded books answers went red on develop. A change here runs the full list.
 */
const DOCS_DATA = /^docs\/(error-codes\.json$|ERROR-CODES\.md$|contracts\/)/;

/** what kind of file makes the whole list run ('core file' · 'recorded words or contracts'), or null */
function fullListFor(file) {
  if (CORE.test(file)) return 'core file';
  return DOCS_DATA.test(file) ? 'recorded words or contracts' : null;
}

/** a change that no test can see: prose only (fullListFor is asked first) */
const PROSE = /^(docs\/|[^/]+\.md$)/;

/**
 * SHARED GUARDS (1 Dec 2026): a guard whose verdict depends on files the PR did not touch. Two kinds, found by reading each test's source, never by a hand list (a list rots):
 *   SCAN      lists a folder or git's files AND reads them (readdirSync / ls-files / glob / a walk): no-bare-exit passed a PR whose new test had a bare exit.
 *   RATCHET   holds a baseline, budget or ceiling (a const named BASELINE/BUDGET/CEILING/RATCHET/ALLOW*, or a *.baseline.json): realstack-shop-day went red on develop when another PR fixed a listed site.
 * The trace map cannot see either kind (the test does not require the module it watches), so they join the invariants: always run. Over-matching only costs seconds; under-matching is the bug.
 */
const SCAN_SOURCE = /readdirSync\(|ls-files|\bglobSync\(|function walk|const walk/;
const RATCHET_SOURCE = /\b(const|let|var)\s+[A-Z_]*(BASELINE|BUDGET|CEILING|RATCHET|ALLOW\w*|GRANDFATHER\w*|KNOWN\w*)\b|baseline\.json/;
/** the guard file names (under tests/) that are scans or ratchets; reads each listed file once */
function sharedGuards(listed, testsDir) {
  const dir = testsDir || path.join(__dirname, '..', 'tests');
  return (listed || require('./guards-list.cjs').GUARDS).filter((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return false; /* listed but absent (the list is filtered by existence elsewhere): not shared */
    const src = fs.readFileSync(file, 'utf8');
    return (SCAN_SOURCE.test(src) && /readFileSync/.test(src)) || RATCHET_SOURCE.test(src);
  });
}

const sourceDirs = /^(lib|routes|middleware|governance|tools|scripts)\//;

/** the tests (file names under tests/) that the trace map says reach this module; null when the module is not in the map */
function testsReaching(trace, file) {
  const row = trace.modules && trace.modules[file];
  if (!row) return null;
  return (row.tests || []).filter((hit) => hit.repo === 'api' && /^tests\//.test(hit.file)).map((hit) => hit.file.replace(/^tests\//, ''));
}

/** { files, why }: the guards to run for this change; files is the full list when anything is core, unmapped or not understood */
function pick({ listed, changed, trace, shared }) {
  if (!changed.length) return { files: listed, why: 'no changed file found: full list' };
  const wanted = new Set(INVARIANTS.concat(shared || sharedGuards(listed)));
  for (const file of changed) {
    const everything = fullListFor(file);
    if (everything) return { files: listed, why: everything + ' changed (' + file + '): full list' };
    if (PROSE.test(file)) continue;
    if (/^tests\/[^/]+\.test\.(js|cjs)$/.test(file)) { wanted.add(file.replace(/^tests\//, '')); continue; }
    if (!sourceDirs.test(file)) return { files: listed, why: 'unmapped file changed (' + file + '): full list' };
    const reach = testsReaching(trace, file);
    if (!reach) return { files: listed, why: 'file not in the trace map (' + file + '): full list' };
    reach.forEach((test) => wanted.add(test));
  }
  const files = listed.filter((test) => wanted.has(test));
  return { files, why: files.length + ' of ' + listed.length + ' guards: those reaching ' + changed.length + ' changed file(s) plus ' + INVARIANTS.length + ' invariants and ' + (wanted.size - INVARIANTS.length) + ' shared (scan / ratchet) guards' };
}

/** the list runGuards should run: the narrowed one with `--select <trace.json> --base <ref>`, else the list it was given */
function narrow(listed, argv) {
  const at = argv.indexOf('--select');
  if (at < 0) return listed;
  const baseAt = argv.indexOf('--base');
  const root = path.join(__dirname, '..');
  let trace = {};
  try { trace = JSON.parse(fs.readFileSync(path.resolve(argv[at + 1]), 'utf8')); } catch (err) { console.log('  select: no readable trace map (' + err.message + '): full list'); return listed; }
  const diff = spawnSync('git', ['diff', '--name-only', (baseAt >= 0 ? argv[baseAt + 1] : defaultBase()) + '...HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  const changed = diff.status === 0 ? diff.stdout.split('\n').filter(Boolean) : [];
  const chosen = pick({ listed, changed, trace });
  console.log('  select: ' + chosen.why);
  return chosen.files;
}
module.exports = { narrow, pick, INVARIANTS, sharedGuards };
