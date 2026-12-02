/**
 * tests/guards-parallel.test.cjs — THE PARALLEL GUARD RUNNER KEEPS THE ORDER, THE LIMIT AND THE SERIAL LIST
 * OWNS      runPool (results printed in list order whatever finishes first, at most N at once) and isSerial (mutation files and the fixed-port files run alone).
 * CALLED BY scripts/guards.cjs (the offline list)
 * FLOW      a pool of 3 over 8 slow-then-fast jobs ──▶ order kept, never more than 3 running ──▶ every fixed-port test in tests/ is in SERIAL
 * OWNER     cb-qa
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path');
const { runPool, isSerial, SERIAL } = require('../scripts/guards-run.cjs');
let checks = 0, bad = 0;
const check = (name, ok) => { checks++; if (!ok) { bad++; console.log('FAIL ' + name); } };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** the highest number of jobs that were running together, and the order the results came out in */
async function pooled(items, jobs) {
  const seen = { now: 0, peak: 0 }, out = [];
  await runPool(items, jobs, async (n) => { seen.now++; seen.peak = Math.max(seen.peak, seen.now); await wait(n % 2 ? 5 : 40); seen.now--; return { n }; }, (r) => out.push(r.n)); /* odd ones finish first */
  return { peak: seen.peak, out };
}
(async () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  const three = await pooled(items, 3);
  check('results come out in list order', three.out.join() === items.join());
  check('never more than 3 at once, and 3 were used', three.peak === 3);
  check('jobs=1 is one at a time', (await pooled([1, 2, 3], 1)).peak === 1);
  check('a mutation file is serial, another is not', isSerial('x-mutation.test.cjs') && !isSerial('x-other.test.cjs'));
  /* 30 Nov: a test that prints 'XX name' for a failed check (api-tools) was read as no reason at all: the first five reason lines were 'error-code' prose. The XX line must come first. */
  check('a failed check printed as XX is the first reason line, before any line that merely says Error', require('../scripts/guards-run.cjs').failureLines('  ok  the error-code parser\n  XX  card: every route file has an agent\n  ok  x').indexOf('XX  card: every route file has an agent') === 0);
  const fixedPort = /(?:const|let)\s+PORT\s*=\s*[1-9][0-9]{3}|\.listen\([1-9][0-9]{3}/;
  const fixed = fs.readdirSync(__dirname).filter((f) => /\.test\.(js|cjs)$/.test(f) && fixedPort.test(fs.readFileSync(path.join(__dirname, f), 'utf8')));
  check('every test with a fixed port is in SERIAL (' + fixed.join(' ') + ')', fixed.every((f) => SERIAL.indexOf(f) >= 0));
  console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
  process.exit(bad ? 1 : 0);
})();
