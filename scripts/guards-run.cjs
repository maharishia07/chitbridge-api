/**
 * scripts/guards-run.cjs — THE RUNNER OF scripts/guards.cjs: spawn each listed test, read the number it proved, print one line per file and the total, write the JUnit report.
 * OWNS      countChecks (the last "<n> checks" a test printed), the per-file run (spawn · skip when the engines repo is absent · ok / FAIL line), the JUnit rows (named by the board's key) and the closing line + exit code.
 * CALLED BY scripts/guards.cjs (which keeps the declared list GUARDS and NEEDS_ENGINES; every test is still listed there and run in that order).
 * FLOW      runGuards({ files, all, TESTS, NEEDS_ENGINES, SKIP_ENGINES, JUNIT, KEY }) ──▶ spawn each tests/<file> ──▶ countChecks ──▶ ok / FAIL ──▶ --junit ──▶ exit 1 on any FAIL
 * OWNER     cb-qa
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'),
  path = require('path'),
  { spawn } = require('child_process'),
  os = require('os');

/** the number a guard proved: its last "<n> checks" or "<n> passed" (QA-79), else node:test's "pass <n>" line (spec reporter ℹ, TAP reporter #); 0 = it proved nothing */
function countChecks(out) {
  const countMatches = out.match(/(\d+)\s+(?:checks|passed)/g) || out.match(/(?:ℹ|#) pass (\d+)/g); /* node:test: "ℹ pass n" on a terminal, "# pass n" (TAP) in CI */
  if (countMatches) return Number(String(countMatches[countMatches.length - 1]).match(/\d+/)[0]);
  /* U1 (8 Nov): two more honest shapes the enrolled files print, tried ONLY when the shapes above found nothing (so no old guard's count moves):
     "<n> ok, <m> failed" and a file that prints one "ok …" / "✓ …" line per check and ends "all ok" with no number (a count of those lines; none = 0 = proved nothing) */
  const okFailed = out.match(/(\d+) ok, \d+ failed/g);
  if (okFailed) return Number(okFailed[okFailed.length - 1].match(/\d+/)[0]);
  return (out.match(/^\s*(?:ok|✓)\s/gm) || []).length;
}

const shortName = (text) => text.replace(/\.test\.(js|cjs)$/, '');

/** a guard that needs the private engines repo, with that repo absent: said as a skip (a CI warning), never a pass */
function skipRow(text, KEY) {
  console.log('  skip  ' + shortName(text).padEnd(22) + '   — needs chitbridge-engines (private; set ENGINES_READ_TOKEN)');
  console.log('::warning::' + text + ' skipped — chitbridge-engines is not checked out (add the ENGINES_READ_TOKEN secret)');
  return { name: KEY(text), status: 'skipped', message: 'needs chitbridge-engines (private), not checked out' };
}

/** spawn one guard (async, so several run at once): its output, its exit status and its time */
function spawnGuard(TESTS, text) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let out = '';
    /* timeout 180 s (was 120 s one at a time): N guards share the runner's CPUs, so one file can take longer than it did alone */
    const child = spawn(process.execPath, [path.join(TESTS, text)], { timeout: 180000, windowsHide: true, env: Object.assign({}, process.env, { OUTPUT_ALLOWLIST: 'enforce' }) /* S34: the gate runs the output allow-list for real; production defaults to report */ });
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('error', (err) => resolve({ out: out + String(err), status: 1, seconds: (Date.now() - startedAt) / 1000 }));
    child.on('close', (status) => resolve({ out, status: status === null ? 1 : status, seconds: (Date.now() - startedAt) / 1000 }));
  });
}

/** the first five lines of a broken guard's output that say why (FAIL · ✗ the failed check, with what it names · Error · expected), trimmed */
function failureLines(out) {
  const lines = out.split('\n');
  const hard = [];
  lines.forEach((item, at) => {
    if (/\bFAIL\b|^\s*XX\s|^\s*✗/.test(item)) hard.push(item, lines[at + 1] || ''); /* the FAIL line first, with the detail line under it: a selftest line that says "failure" never hides it */
  });
  const soft = lines.filter((item) => /Error|expected/i.test(item));
  return hard.concat(soft).filter(Boolean).slice(0, 5).map((item) => item.trim());
}

/** ⚠️ never an empty reason: a red row on the board with no words is a question nobody can answer */
function reasonOf(list, checkCount, status, seconds, out) {
  if (list.length) return list.join('\n');
  /* 29 Nov: engine-boundary read '0 checks' on CI with no line saying why: say how long it ran, how it ended and its last words */
  const last = String(out || '').trim().split('\n').pop().slice(0, 160);
  return checkCount === 0 ? 'counted no checks (ran ' + Math.round(seconds || 0) + ' s, status ' + status + (last ? ', last line: ' + last : ', no output at all') + ')' : 'exit ' + status;
}

/** near100-qa 18 Dec: a RESULT line that says it failed (a line that BEGINS with FAIL or XX; a matrix row that starts with a cross is a legitimate refusal cell) while the guard exits 0 is a guard that can never go red (one-figure-gross printed FAIL and exited 0 for weeks). The word mid-line ("Touch rule (FAIL mode)") stays green. */
function silentFailLine(out) {
  return /^[ \t]*(FAIL|XX)(?=[ \t:]|$)/m.test(String(out || ''));
}

/** red = a non-zero exit, no count, or a FAIL result line with a zero exit */
function isBroken(status, checkCount, out) {
  return status !== 0 || checkCount === 0 || (status === 0 && silentFailLine(out));
}

/** the reason a red row carries: the silent-FAIL reason first, else reasonOf */
function whyBroken(list, checkCount, status, seconds, out) {
  if (status === 0 && checkCount > 0 && silentFailLine(out)) return 'printed a FAIL line but exited 0: it can never go red; set process.exitCode = 1 on any failure';
  return reasonOf(list, checkCount, status, seconds, out);
}

/** a guard that printed the word FAIL yet exited 0 is green (its exit status is the verdict); say so in one line so such guards are listed in every log */
function failNote(broken, out) {
  return !broken && /\bFAIL\b/.test(out) ? ['          note: printed the word FAIL but exited 0 (judged by its exit status; a real failure must set process.exitCode = 1)'] : [];
}

/** run one guard; { text, lines, checkCount, broken, row } where lines is what to print for it (printed in list order by runGuards) and row is the JUnit entry */
async function runGuard(TESTS, text, KEY) {
  const { out, status, seconds } = await spawnGuard(TESTS, text);
  /* every guard ends with "<n> checks"; take the LAST one, because a stray warning can print after it */
  const checkCount = countChecks(out);
  /* ⚠️ A GUARD THAT COUNTED NOTHING PROVED NOTHING (2026-09-17: three guards ended without "<n> checks" and read "ok · 0") */
  /* 1 Dec: red = EXIT STATUS (or no count), never the word FAIL in the output: the web readability tool prints "Touch rule (FAIL mode)" and exits 0, and that line turned the api readability-guard red on every PR.
     A guard that finds a failure must exit non-zero (process.exitCode = 1); the word only picks which lines to show. */
  const broken = isBroken(status, checkCount, out);
  const lines = ['  ' + (broken ? 'FAIL' : ' ok ') + '  ' + shortName(text).padEnd(22) + String(checkCount).padStart(4) + ' checks'];
  const list = broken ? failureLines(out) : [];
  lines.push(...failNote(broken, out));
  if (broken) lines.push(list.length ? list.map((item) => '          ' + item).join('\n') : '          ' + whyBroken(list, checkCount, status, seconds, out));
  const row = {
    name: KEY(text),
    status: broken ? 'fail' : 'pass',
    time: seconds,
    message: broken ? whyBroken(list, checkCount, status, seconds, out) : '',
    output: broken ? out.split('\n').slice(-40).join('\n') : ''
  };
  return { text, lines, checkCount, broken, row };
}

/** the JUnit file (named by the board's key) when --junit was given */
function writeJunit(JUNIT, report) {
  if (!JUNIT) return;
  fs.mkdirSync(path.dirname(JUNIT), { recursive: true });
  fs.writeFileSync(JUNIT, require('../lib/junitresults').write('guards', report));
  console.log('  JUnit → ' + path.relative(process.cwd(), JUNIT) + ' (' + report.length + ' files)');
}

/** the guards that must NOT overlap another (cispeed, 29 Nov): they bind a FIXED port (every other test listens on port 0) or write into the shared repo tree; they run first, one at a time, then the pool.
    Every `*-mutation.test.*` is serial by its name (it writes a broken copy of a source file beside the real one). ⚠️ A new test with a fixed port or a repo-tree write goes here; temp files made with mkdtemp or a pid need nothing. */
const SERIAL = [
  'round-trips.test.cjs' /* port 45871 */,
  'round-trips-chit.test.cjs' /* port 45873 */,
  'me-include.test.cjs' /* port 45873 */,
  'me-ledger-on.test.cjs' /* fixed port */,
  'pulse.test.cjs' /* port 45879 */,
  'round-trips-all.test.cjs' /* writes the volume file in the repo */,
  'rail-actions.test.cjs' /* writes then requires a temp copy of a router */,
  'sec-75-actor-settings-entity.test.cjs' /* writes a temp source file */,
  'shop-name-breaks.test.js' /* writes copies of source files */,
  'junit-board.test.js' /* writes the shared JUnit file */
];
const isSerial = (text) => text.indexOf('-mutation.test.') >= 0 || SERIAL.indexOf(text) >= 0;

/** run a list of guards with up to `jobs` at once; each result is printed the moment every file before it in the list has printed, so the output order is the list order */
async function runPool(items, jobs, work, onResult) {
  const results = new Array(items.length);
  let next = 0, printed = 0;
  const flush = () => {
    while (printed < items.length && results[printed]) onResult(results[printed++]);
  };
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      results[at] = await work(items[at]);
      flush();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
}

/** how many guards at once: GUARDS_JOBS, else one per CPU */
const jobsOf = () => Math.max(1, Number(process.env.GUARDS_JOBS) || (os.cpus() || []).length || 1);

/** run the listed tests, print what the gate prints, write the JUnit file when asked; exits the process with 1 on any red file */
async function runGuards({ files: listed, all, TESTS, NEEDS_ENGINES, SKIP_ENGINES, JUNIT, KEY }) {
  const files = all ? listed : require('./guards-select.cjs').narrow(listed, process.argv); /* PR runs: only the guards the change reaches (--select <trace.json> --base <ref>); no flag = the whole list */
  const rowOf = {};
  let total = 0,
    failed = [],
    started = Date.now();
  console.log(all ? '— every test file (some need a server) —' : '— the guards —');
  const work = async (text) => {
    if (SKIP_ENGINES && NEEDS_ENGINES.indexOf(text) >= 0) return { text, skip: true };
    return runGuard(TESTS, text, KEY);
  };
  const show = (result) => {
    if (result.skip) {
      rowOf[result.text] = skipRow(result.text, KEY);
      return;
    }
    console.log(result.lines.join(String.fromCharCode(10)));
    total += result.checkCount;
    if (result.broken) failed.push(result.text);
    rowOf[result.text] = result.row;
  };
  /* the serial ones first and alone, then the rest in parallel; the printed order is each group's list order (the JUnit rows stay in the declared list order) */
  const serial = files.filter(isSerial);
  await runPool(serial, 1, work, show);
  await runPool(files.filter((text) => !isSerial(text)), jobsOf(), work, show);
  const report = files.map((text) => rowOf[text]);
  writeJunit(JUNIT, report);
  console.log('  ' + '─'.repeat(40));
  console.log(
    '  ' +
      total +
      ' checks · ' +
      files.length +
      ' files · ' +
      Math.round((Date.now() - started) / 100) / 10 +
      's · ' +
      (failed.length ? failed.length + ' FAILED: ' + failed.join(', ') : 'all passed')
  );
  process.exit(failed.length ? 1 : 0);
}
module.exports = { silentFailLine, runGuard, failNote, runGuards, countChecks, failureLines, runPool, isSerial, SERIAL };
