// @guard
/**
 * tests/truth-harness-skip.test.cjs - A SKIP IS NOT AN OK (L1-SKIP-NOT-OK, 14 Dec 2026): a case that called skip() was printed `ok` and counted as a pass.
 *
 * OWNS      the proof of tests/lib/truth-harness.cjs kase / skip / finish / exitCodeOf: a case that skips for its own id prints `skip`, never `ok`, and is no pass; a passing case and a failing case beside it
 *           keep their lines; finish() names the skipped cases in its last line (a needed one with `!`); the exit code stays 0 for a skip and 1 for a FAIL, and is 1 when every case skipped or a needed one did.
 * CALLED BY the test library (api T1). No database, no network: the harness is required (its local-only guard passes on the default address) and a child process runs finish() on a scripted run.
 * RED MUTATIONS (a) kase pushing its pass after a skip -> `a skipping case is not also an ok` fails; (b) finish() counting skips as passes -> `the closing line names the skipped cases` fails;
 *           (c) exitCodeOf without the every-case rule -> `a run in which every case skipped is red` fails.
 */
'use strict';
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const H = require('./lib/truth-harness.cjs');

let n = 0;
const check = async (name, fn) => { try { await fn(); n++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; } };
/** run the scripted cases in a child and read what it printed and its exit code */
const runChild = (body) => {
  const code = "const H = require(" + JSON.stringify(path.join(__dirname, 'lib', 'truth-harness.cjs')) + "); const { kase, skip, expect, finish } = H; (async () => { " + body + " finish('t'); })();";
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: Object.assign({}, process.env, { API_BASE: 'http://127.0.0.1:3100' }) });
  return { out: r.stdout, code: r.status };
};
const SKIPPING = "await kase('K-1', 'skips', async () => skip('K-1', 'skips', 'nothing to page'));";
const PASSING = "await kase('K-2', 'passes', async () => 'fine');";
const FAILING = "await kase('K-3', 'fails', async () => expect(false, 'wrong figure'));";

(async () => {
  await check('a skipping case is not also an ok, and no pass', async () => {
    const r = runChild(SKIPPING + PASSING);
    assert(!/ok\s+K-1/.test(r.out), 'K-1 printed ok: ' + r.out);
    assert(/skip\s+K-1/.test(r.out) && /ok\s+K-2/.test(r.out), 'lines: ' + r.out);
    assert(/2 cases · 1 pass · 0 fail/.test(r.out), 'one pass only: ' + r.out);
  });
  await check('the closing line names the skipped cases', async () => {
    const r = runChild(SKIPPING + PASSING);
    const last = r.out.trim().split('\n').pop();
    assert(/1 skip \(K-1\)/.test(last), 'last line: ' + last);
  });
  await check('a passing, a skipping and a failing case keep their own lines; the FAIL still makes the exit 1', async () => {
    const r = runChild(PASSING + SKIPPING + FAILING);
    assert(/ok\s+K-2/.test(r.out) && /skip\s+K-1/.test(r.out) && /FAIL\s+K-3/.test(r.out), 'lines: ' + r.out);
    assert(r.code === 1, 'exit ' + r.code);
  });
  await check('a skip beside a pass keeps the exit 0 (as before)', async () => {
    assert(runChild(PASSING + SKIPPING).code === 0, 'exit not 0');
  });
  await check('a run in which every case skipped is red', async () => {
    assert(runChild(SKIPPING).code === 1, 'exit not 1');
    assert(H.exitCodeOf([{ skip: true, pass: true }, { skip: true, pass: true }]) === 1, 'exitCodeOf');
  });
  await check('a skip marked needed is red, and its name ends in !', async () => {
    const r = runChild(PASSING + "await kase('K-4', 'needed', async () => skip('K-4', 'needed', 'no data', { needed: true }));");
    assert(r.code === 1, 'exit ' + r.code);
    assert(/\(K-4!\)/.test(r.out.trim().split('\n').pop()), 'last line: ' + r.out);
  });
  await check('an empty run keeps the exit 0 and a skip of ANOTHER id does not hide the case', async () => {
    assert(H.exitCodeOf([]) === 0, 'empty run');
    const r = runChild("await kase('K-5', 'other', async () => { skip('K-9', 'elsewhere', 'x'); return 'done'; });");
    assert(/ok\s+K-5/.test(r.out), 'K-5 should still be ok: ' + r.out);
  });
  console.log(n === 7 ? 'truth-harness-skip: ' + n + ' checks ok' : 'truth-harness-skip: ' + n + ' of 7 ok');
})();
