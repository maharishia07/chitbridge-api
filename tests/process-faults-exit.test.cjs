#!/usr/bin/env node
// @type: contract
// @guard
/**
 * tests/process-faults-exit.test.cjs — after an uncaught fault the process really exits non-zero, with its coded log line (no fake process).
 *
 * OWNS      the proof, in a child node process, that lib/process-faults.js (a) logs UNCAUGHT_EXCEPTION / UNHANDLED_REJECTION and (b) exits with code 1, as Node's own default does.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      child: install(log) ──▶ throw later / reject a promise ──▶ log line with the code ──▶ exit 1 ──▶ the parent reads status and output
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const API = path.join(__dirname, '..');
const CASES = [
  ['uncaught exception', "setTimeout(() => { throw new Error('boom-a'); }, 10)", 'UNCAUGHT_EXCEPTION'],
  ['unhandled rejection', "Promise.reject(new Error('boom-b'))", 'UNHANDLED_REJECTION']
];

for (const [label, trigger, code] of CASES) {
  const script = "require(" + JSON.stringify(path.join(API, 'lib', 'process-faults.js')) + ").install(require(" + JSON.stringify(path.join(API, 'lib', 'logger.js')) + ")); " + trigger + "; setTimeout(() => { process.exitCode = 0; }, 5000);";
  const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.strictEqual(run.status, 1, label + ' exits 1, got ' + run.status + ' ' + String(run.stderr).slice(0, 200));
  assert.ok((run.stdout + run.stderr).includes(code), label + ' logs ' + code);
}
console.log('process-faults-exit: ok · ' + CASES.length * 2 + ' checks (' + CASES.length + ' child processes exited 1 with their code)');
