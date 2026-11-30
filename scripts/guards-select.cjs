/**
 * scripts/guards-select.cjs — A PR RUNS THE GUARDS THE CHANGE CAN REACH, PLUS A FIXED INVARIANTS LIST (cispeed, 29 Nov 2026; Athi: "PR CI = changed area + invariants; full suite on develop + nightly").
 * OWNS      the choice of which listed guards a pull request runs: the tests the KG1 trace map says reach each changed module (the web's tools/graph/trace.cjs: no second map), the invariants, and the rule for when to give up and run all.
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

/** a change that no test can see: prose only */
const PROSE = /^(docs\/|[^/]+\.md$)/;

const sourceDirs = /^(lib|routes|middleware|governance|tools|scripts)\//;

/** the tests (file names under tests/) that the trace map says reach this module; null when the module is not in the map */
function testsReaching(trace, file) {
  const row = trace.modules && trace.modules[file];
  if (!row) return null;
  return (row.tests || []).filter((hit) => hit.repo === 'api' && /^tests\//.test(hit.file)).map((hit) => hit.file.replace(/^tests\//, ''));
}

/** { files, why }: the guards to run for this change; files is the full list when anything is core, unmapped or not understood */
function pick({ listed, changed, trace }) {
  if (!changed.length) return { files: listed, why: 'no changed file found: full list' };
  const wanted = new Set(INVARIANTS);
  for (const file of changed) {
    if (CORE.test(file)) return { files: listed, why: 'core file changed (' + file + '): full list' };
    if (PROSE.test(file)) continue;
    if (/^tests\/[^/]+\.test\.(js|cjs)$/.test(file)) { wanted.add(file.replace(/^tests\//, '')); continue; }
    if (!sourceDirs.test(file)) return { files: listed, why: 'unmapped file changed (' + file + '): full list' };
    const reach = testsReaching(trace, file);
    if (!reach) return { files: listed, why: 'file not in the trace map (' + file + '): full list' };
    reach.forEach((test) => wanted.add(test));
  }
  const files = listed.filter((test) => wanted.has(test));
  return { files, why: files.length + ' of ' + listed.length + ' guards: those reaching ' + changed.length + ' changed file(s) plus ' + INVARIANTS.length + ' invariants' };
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
module.exports = { narrow, pick, INVARIANTS };
