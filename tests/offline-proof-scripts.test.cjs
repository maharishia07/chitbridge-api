#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/offline-proof-scripts.test.cjs — THE THREE OFFLINE PROOF SCRIPTS STILL RUN AND PASS (coverage map: areas 21 · 27).
 * CARD      27-data-lifecycle-retention-storage-archive/retention-rules-and-floor
 * UNIT      27/Retention rules & floor
 * OWNS      one real run of each by-hand proof script that needs no database and no network: scripts/retention-logic-test.js (the retire_at FLOOR rule, 9 checks),
 *           scripts/prove-retention.js (the dry-run planner; with no DATABASE_URL it says SKIPPED and exits 0, having loaded lib/retention),
 *           scripts/powerplay-itr2.js (the ITR2 form-handshake probe, prints and exits 0).
 *           Until now nothing in CI ran them: the tests that named them only read their text, so a script could rot unseen.
 *           NOT here: scripts/prove-f5.js fails 2 of 10 today (it pins 24 skills, the seed has 31; it says an unlisted seed skill does not resolve, lib/ai.js line 523 says it does): cb-ai decides which side moves.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: DATABASE_URL is blanked for every child.
 * FLOW      spawnSync node scripts/<name> in the api root → exit code 0 and the "RESULT == PASS n · FAIL 0" line (or the probe's closing line) asserted
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
let n = 0;

/** one child run of scripts/<script>; env carries NODE_V8_COVERAGE/NODE_OPTIONS (the run recorder reads what the child loads) */
function run(script) {
  const r = spawnSync(process.execPath, [path.join('scripts', script)], { cwd: ROOT, encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, { DATABASE_URL: '' }) });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function t(what, fn) { try { fn(); n++; console.log('  ok   ' + what); } catch (e) { process.exitCode = 1; console.log('  FAIL ' + what + '\n       ' + e.message.split('\n')[0]); } }

const logic = run('retention-logic-test.js');
t('retention-logic-test.js exits 0 with 9 passes and 0 failures', () => { assert.strictEqual(logic.code, 0, logic.out.slice(-300)); assert.match(logic.out, /RESULT ==\s+PASS 9\s+·\s+FAIL 0/); });

const plan = run('prove-retention.js');
t('prove-retention.js exits 0 and reports FAIL 0 (a skipped dry-run with no database is allowed, a failed check is not)', () => { assert.strictEqual(plan.code, 0, plan.out.slice(-300)); assert.match(plan.out, /RESULT ==\s+PASS \d+\s+·\s+FAIL 0/); });

const itr2 = run('powerplay-itr2.js');
t('powerplay-itr2.js exits 0 and reaches its closing "SMALLEST HONEST NEXT STEP" verdict', () => { assert.strictEqual(itr2.code, 0, itr2.out.slice(-300)); assert.match(itr2.out, /SMALLEST HONEST NEXT STEP/); });

console.log(n + ' checks'); /* the guards runner reads the last "<n> checks" line */
