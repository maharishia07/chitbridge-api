/**
 * pr-scope-guard — THE PR SCOPE CANNOT SILENTLY DROP A GUARD (Athi 29 Nov 2026).
 * A PR runs the invariants plus the area tests its changed files reach (scripts/pr-scope.cjs). That is safe only while every guard file is either an invariant, a wide test (always runs) or reachable
 * from something a change can touch. A new guard that is none of those would run only on develop and at night; this fails the PR that adds it, and says what to do.
 * Also the self-tests: a planted change no test reaches runs the FULL guards (named loudly), shared core runs FULL, a changed test selects itself, the job name the merge watcher reads is unchanged.
 * OWNS      the classification check over every enrolled guard, the planted-unmapped self-test, the job-name check.
 * CALLED BY scripts/guards.cjs (an invariant: runs on every PR).
 * OWNER     cb-platform
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'),
  path = require('path');
const scope = require('../scripts/pr-scope.cjs');
let checks = 0,
  failed = 0;
const check = (ok, text) => { checks++; if (!ok) { failed++; console.log('  FAIL ' + text); } };

const ctx = scope.loadContext();
const { names, graph, packs } = ctx;
const inPacks = new Set(Object.values(packs.areas).flatMap((area) => area.white));
const reached = new Set();
for (const set of graph.reverse.values()) for (const up of set) if (scope.isTestFile(up)) reached.add(up.slice('tests/'.length));

/* 1 · every enrolled guard is classified: invariant, wide, in the library's map, or reached from a file */
const stray = names.all.filter((name) => fs.existsSync(path.join(__dirname, name)) && !scope.INVARIANTS.includes(name) && !graph.wide.has(name) && !inPacks.has(name) && !reached.has(name));
check(stray.length === 0, 'guard files neither invariant, wide, in toolset/packs.json nor reaching any file (they would never run on a PR). Add each to INVARIANTS in scripts/pr-scope.cjs, or make it name the file it guards: ' + stray.join(', '));
check(names.all.length >= 1400, 'the universe is the whole enrolled list (' + names.all.length + ')');

/* 2 · the planted unmapped change runs FULL and is named */
const planted = scope.plan(['lib/zz-planted-unmapped-change.js'], ctx);
check(planted.mode === 'full', 'a planted change that reaches no test runs the FULL guards');
check(planted.unmapped.includes('lib/zz-planted-unmapped-change.js') && /UNMAPPED/.test(planted.why), 'the planted file is named as unmapped in the reason');
check(planted.tests.length === names.all.length, 'FULL means every enrolled guard (' + planted.tests.length + ' of ' + names.all.length + ')');
const mixed = scope.plan(['tests/pr-scope-guard.test.cjs', 'lib/zz-planted-unmapped-change.js'], ctx);
check(mixed.mode === 'full', 'one unmapped file among mapped ones still runs FULL');

/* 3 · shared core runs FULL, a notes-only change stays scoped with the invariants, a changed test selects itself */
for (const core of ['migrations/b999_x.sql', '.github/workflows/ci.yml', 'scripts/guards-list-3.cjs', 'tools/api-ratchet.cjs', 'lib/books.js', 'lib/units.js', 'package.json']) check(scope.plan([core], ctx).mode === 'full', 'shared core ' + core + ' runs FULL');
const notes = scope.plan(['README.md'], ctx);
check(notes.mode === 'scoped' && scope.INVARIANTS.filter((name) => names.all.includes(name)).every((name) => notes.tests.includes(name)), 'a notes-only change runs the invariants and nothing it cannot affect');
check(notes.tests.length < names.all.length, 'a notes-only change is smaller than the full list (' + notes.tests.length + ')');
const self = scope.plan(['tests/' + names.guards[5]], ctx);
check(self.mode === 'scoped' && self.tests.includes(names.guards[5]), 'a changed test selects itself');

/* 4 · the invariants all exist, so none silently disappeared */
const missing = scope.INVARIANTS.filter((name) => name !== 'twin-ref-guard.test.cjs' && !fs.existsSync(path.join(__dirname, name)));
check(missing.length === 0, 'every invariant file exists: ' + missing.join(', '));

/* 5 · the workflow: the job name the merge watcher reads is unchanged, and develop / nightly stay FULL */
const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
check(yml.includes('name: guards (offline — no DB, no network)'), 'the guards job keeps its name (the merge watcher reads develop\'s check-run by it)');
check(/push\) case "\$HEAD_REF" in main\|develop\|batch\/\*\) ;; \*\) full=0/.test(yml), 'a push to main, develop or batch/* runs the FULL guards');
check(/pull_request\)/.test(yml) && yml.includes('guard scope'), 'a pull request runs the scoped step; schedule and dispatch fall through to FULL');
check(/pr-scope failed — running the FULL guards/.test(yml), 'a failure of the scope tool runs FULL, never a silent skip');

/* 6 · the library slice says it is derived */
const sliceText = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'pr-scope-packs.json'), 'utf8');
check(/DERIVED from C:\/dev\/toolset\/packs\.json/.test(sliceText), 'scripts/pr-scope-packs.json says it is derived from the one library map');

console.log(checks + ' checks' + (failed ? ' · ' + failed + ' FAILED' : ' · all passed'));
process.exit(failed ? 1 : 0);
