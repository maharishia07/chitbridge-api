/**
 * tests/guards-run-exit-status.test.cjs — A GUARD IS RED BY ITS EXIT STATUS, NOT BY THE WORD "FAIL" IN ITS OUTPUT
 * OWNS      scripts/guards-run.cjs runGuard(): a fixture guard that prints "Touch rule (FAIL mode)" and exits 0 is green (noted); one that exits 1 is red; one with no count is red.
 * CALLED BY scripts/guards.cjs (the offline list)
 * FLOW      three fixture guards written to a temp folder ──▶ runGuard() on each ──▶ broken or not
 * OWNER     cb-platform
 * CARD      qa/offline-guards
 */
// @guard
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { runGuard } = require('../scripts/guards-run.cjs');
let checks = 0, bad = 0;
const check = (name, ok) => { checks++; if (!ok) { bad++; console.log('FAIL ' + name); } };
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guards-exit-'));
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  write('mode.test.cjs', "console.log('Touch rule (FAIL mode)'); console.log('3 checks');");
  write('red.test.cjs', "console.log('  FAIL a check'); console.log('3 checks'); process.exitCode = 1;");
  write('silent.test.cjs', "console.log('  FAIL a check, then exits 0 with a count');console.log('2 checks');");
  write('nocount.test.cjs', "console.log('nothing counted');");
  const key = (text) => text;
  const mode = await runGuard(dir, 'mode.test.cjs', key);
  check('prints "FAIL mode" and exits 0 with a count: green', !mode.broken && mode.row.status === 'pass');
  check('... and the runner says so in a note line', mode.lines.join('\n').indexOf('note:') >= 0);
  const red = await runGuard(dir, 'red.test.cjs', key);
  check('exits 1: red, and shows its FAIL line', red.broken && red.row.status === 'fail' && red.lines.join('\n').indexOf('FAIL a check') >= 0);
  const silent = await runGuard(dir, 'silent.test.cjs', key);
  check('prints a FAIL line but exits 0: RED (it could never fail CI), with the reason named', silent.broken && silent.row.status === 'fail' && /exited 0/.test(silent.row.message));
  write('mid.test.cjs', "console.log('  ok  all FAIL cases are refused'); console.log('1 checks');");
  check('the word FAIL inside a passing line stays green', !(await runGuard(dir, 'mid.test.cjs', key)).broken);
  const nocount = await runGuard(dir, 'nocount.test.cjs', key);
  check('counts nothing: still red (proved nothing)', nocount.broken);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
  process.exitCode = bad ? 1 : 0;
})();
