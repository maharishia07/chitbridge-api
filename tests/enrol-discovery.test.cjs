#!/usr/bin/env node
// @type: unit
// @guard
/**
 * enrol-discovery.test.cjs — A NEW OFFLINE TEST ENROLS ITSELF BY A MARKER LINE; THE SHARED LISTS ARE FROZEN (30 Nov 2026).
 * Tonight every PR appended its tests to guards-list-4.cjs: each merge conflicted the next PR (#1555 rebased 3 times, ~15 min of CI each).
 * Now: put the line `// @guard` (a line comment alone on its line, in the first 3000 characters) in the header of the test. Nothing else to edit.
 *
 * OWNER     cb-qa
 * OWNS      the checks that the marker discovery works (hostile fixtures), that the four list parts do not grow, and that a test ADDED by the branch is discoverable, listed, or run by ci.yml / deploy/proof.sh.
 * CALLED BY scripts/guards.cjs (found by its own marker) · CI guards job · tools/prepush.cjs (runs every-test-is-enrolled and no-bare-exit; this one is quick too).
 * FLOW      scripts/guards-discover.cjs ──▶ fixtures in a temp dir ──▶ parts' entry count vs FROZEN_ENTRIES ──▶ git diff (added tests) vs marker / list / ci.yml / proof.sh
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { discoverGuards, hasMarker } = require('../scripts/guards-discover.cjs');
const { GUARDS, LISTED } = require('../scripts/guards-list.cjs');
const { guardsListText } = require('./support/guards-list-text.cjs');

const API = path.join(__dirname, '..');
let checks = 0, bad = 0;
const check = (name, ok, why) => { checks++; if (!ok) { bad++; console.log('FAIL ' + name + (why ? ' → ' + why : '')); } };

/* 1. hostile fixtures: only a marker line comment, in the head, on a file not already listed, is discovered */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enrol-'));
const put = (name, body) => fs.writeFileSync(path.join(dir, name), body);
put('a-marked.test.cjs', "'use strict';\n// @guard\nconsole.log('1 checks');\n");
put('b-indented.test.js', "'use strict';\n  //   @guard   \n");
put('c-unmarked.test.cjs', "'use strict';\nconsole.log('x');\n");
put('d-in-block-comment.test.cjs', "/**\n * mention of @guard in prose\n */\n");
put('e-trailing-text.test.cjs', "// @guard-not-really\n");
put('f-too-deep.test.cjs', 'x'.repeat(4000) + '\n// @guard\n');
put('g-listed.test.cjs', '// @guard\n');
put('h-not-a-test.cjs', '// @guard\n');
const found = discoverGuards(dir, ['g-listed.test.cjs']);
check('a marker line is found, an indented one too', found.includes('a-marked.test.cjs') && found.includes('b-indented.test.js'), found.join(','));
check('no marker, a mention in prose, a longer word, a marker past the head: not found', !['c-unmarked.test.cjs', 'd-in-block-comment.test.cjs', 'e-trailing-text.test.cjs', 'f-too-deep.test.cjs'].some((n) => found.includes(n)), found.join(','));
check('a name already in the frozen list is not run twice', !found.includes('g-listed.test.cjs'));
check('a file that is not *.test.(js|cjs) is not discovered', !found.includes('h-not-a-test.cjs'));
check('discovery is sorted', JSON.stringify(found) === JSON.stringify([...found].sort()));
check('hasMarker agrees on a file', hasMarker(path.join(dir, 'a-marked.test.cjs')) && !hasMarker(path.join(dir, 'c-unmarked.test.cjs')));
fs.rmSync(dir, { recursive: true, force: true });

/* 2. the joined list: the frozen parts first, in order, then the marked tests, each once; this file is one of them */
const marked = GUARDS.slice(LISTED.length);
check('this test enrols itself by its marker (it is in no list)', marked.includes('enrol-discovery.test.cjs') && !LISTED.includes('enrol-discovery.test.cjs'));
check('a marked test is never also in the frozen list', marked.every((n) => !LISTED.includes(n)));
const text = guardsListText();
check('the text the enrolment tests read names every marked test', marked.every((n) => text.includes("'" + n + "',")));

/* 3. the frozen parts do not grow: a new test takes the marker, not a line in a shared list (the conflict this removes) */
const FROZEN_ENTRIES = 1455;
check('guards-list-1..4 hold at most ' + FROZEN_ENTRIES + ' entries (put `// @guard` in the new test instead of a list line)', LISTED.length <= FROZEN_ENTRIES, 'now ' + LISTED.length);
check('the frozen list shrinks only by deleting a retired test (lower FROZEN_ENTRIES with it)', LISTED.length >= FROZEN_ENTRIES - 40, 'now ' + LISTED.length);

/* 4. a test ADDED by this branch is discoverable, listed, or run by ci.yml / deploy/proof.sh (skipped where git or the base is absent, e.g. a shallow CI clone) */
const base = 'origin/' + (process.env.CB_BASE_BRANCH || 'develop');
const git = (args) => spawnSync('git', args, { cwd: API, encoding: 'utf8', windowsHide: true, timeout: 30000, env: Object.assign({}, process.env, { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined }) });
const diff = git(['diff', '--name-only', '--diff-filter=A', base + '...HEAD', '--', 'tests']);
if (diff.status === 0) {
  const ci = fs.readFileSync(path.join(API, '.github', 'workflows', 'ci.yml'), 'utf8');
  const proofFile = path.join(API, 'deploy', 'proof.sh');
  const proof = fs.existsSync(proofFile) ? fs.readFileSync(proofFile, 'utf8') : '';
  const added = diff.stdout.split('\n').map((l) => l.trim()).filter((l) => /^tests\/[^/]+\.test\.(js|cjs)$/.test(l)).map((l) => l.slice(6));
  const lost = added.filter((n) => !GUARDS.includes(n) && !ci.includes(n) && !proof.includes(n));
  check('every test this branch adds is discoverable (// @guard), listed, or run by ci.yml / proof.sh (' + added.length + ' added)', lost.length === 0, lost.join(', ') + ' — add the line  // @guard  to its header');
} else {
  console.log('  (added-tests check skipped: ' + base + ' not reachable here)');
}

console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
process.exitCode = bad ? 1 : 0;
