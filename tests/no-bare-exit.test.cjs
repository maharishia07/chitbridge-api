#!/usr/bin/env node
// @type: unit
/**
 * no-bare-exit.test.cjs — A TEST MUST NOT END IN A BARE process.exit() (30 Nov 2026; greenkeeper's find, fixed for engine-boundary in d7adef3df).
 * A process.exit() right after a long printout cuts the output when stdout is a pipe: CI read "0 checks" with exit 0. The mend is process.exitCode = code.
 *
 * ⚠️ BASELINE IS A RATCHET, NOT A PARKING LOT: tests/no-bare-exit.baseline.json names the test files that still call an exit without setting process.exitCode.
 * It may only SHRINK: a test not on it that violates fails by name; a file on it that is now clean (or gone) fails until its row is deleted.
 * The codemod: node tools/bare-exit-scan.cjs --fix tests/<file>…  (converts a LAST-statement process.exit(code); prints the ones it leaves).
 *
 * OWNER     cb-qa
 * OWNS      the measure "tests ending in a bare exit" (printed) and the hostile fixture set for the detector.
 * CALLED BY scripts/guards.cjs (GUARDS) · CI guards job.
 * FLOW      tests/*.test.(js|cjs) ──▶ tools/bare-exit-scan.cjs violates() ──▶ minus the baseline ──▶ named failures · ratchet checks
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { violates, lastExitFix } = require('../tools/bare-exit-scan.cjs');

let checks = 0, fail = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fail++; console.log('FAIL ' + msg); } };

/* hostile fixtures: each must be CAUGHT (a bare exit, no exitCode) */
const HOSTILE = {
  'exit(0) after console.log': "console.log('x'.repeat(100000));\nprocess.exit(0);\n",
  'aliased exit': "const p = process;\nconsole.log('a');\np.exit(1);\n",
  'destructured exit': "const { exit } = process;\nconsole.log('a');\nexit(0);\n",
  'exit inside a callback': "run().then(() => { console.log('done'); process.exit(fail ? 1 : 0); });\n",
  'exit passed on bare': "setTimeout(process.exit, 10);\n",
  'bracket exit': "console.log('a');\nprocess['exit'](0);\n",
  'exit in the catch': "main().catch((e) => { console.error(e); process.exit(1); });\n",
  'exit behind a trailing comment': "console.log('a');\nprocess.exit(0); // done\n"
};
/* clean fixtures: each must be left alone */
const CLEAN = {
  'exitCode set': "console.log('a');\nprocess.exitCode = fail ? 1 : 0;\n",
  'exit only in a comment': "// process.exit(1) would cut the line\n/* process.exit(0) */\nconsole.log('a');\n",
  'no exit at all': "console.log('a');\n"
};
for (const [name, src] of Object.entries(HOSTILE)) ok(violates(src).length > 0, 'hostile fixture not caught: ' + name);
for (const [name, src] of Object.entries(CLEAN)) ok(violates(src).length === 0, 'clean fixture wrongly caught: ' + name);

/* the codemod: the last statement becomes exitCode; a mid-flow exit is left; the result passes its own detector */
const tail = lastExitFix("console.log('a');\nprocess.exit(fail ? 1 : 0);\n");
ok(tail.changed && tail.src === "console.log('a');\nprocess.exitCode = fail ? 1 : 0;\n", 'codemod: trailing process.exit(code) -> process.exitCode = code');
ok(violates(tail.src).length === 0, 'codemod output is clean');
ok(!lastExitFix("if (x) { process.exit(2); }\nconsole.log('a');\n").changed, 'codemod: a mid-flow exit is left alone');
ok(!lastExitFix("main().catch((e) => { process.exit(1); });\n").changed, 'codemod: an exit inside a callback is left alone');

/* the real tests against the baseline */
const BASE = path.join(__dirname, 'no-bare-exit.baseline.json');
const baseline = new Set(JSON.parse(fs.readFileSync(BASE, 'utf8')));
const files = fs.readdirSync(__dirname).filter((f) => /\.test\.(js|cjs)$/.test(f));
const bad = files.filter((f) => violates(fs.readFileSync(path.join(__dirname, f), 'utf8')).length);
for (const f of bad) ok(baseline.has(f), f + ' ends in a bare process.exit(): set process.exitCode = code instead (output cut on a pipe; see d7adef3df)');
for (const f of baseline) ok(bad.includes(f), f + ' is on no-bare-exit.baseline.json but is clean or gone: delete the row');
ok(JSON.stringify([...baseline]) === JSON.stringify([...baseline].sort()), 'baseline is sorted');
console.log('tests still ending in a bare exit (baseline): ' + baseline.size + ' of ' + files.length);
console.log(fail ? fail + ' FAILED' : 'no-bare-exit: ' + checks + ' checks pass');
process.exitCode = fail ? 1 : 0;
