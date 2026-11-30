#!/usr/bin/env node
/**
 * tools/prepush.cjs — THE CHEAP CI GATES BEFORE A PUSH: delegates to the ONE implementation in the web checkout (chitbridge-web/tools/prepush.cjs).
 * OWNS      the hand-off, then the three enrolment guards (every-test-is-enrolled, no-bare-exit, enrol-discovery): the api runs the web's readers from the sibling checkout in CI too (seams, file-size, readability, pr-checklist), so there is one copy of the logic.
 * CALLED BY lanes before every push: node tools/prepush.cjs [--pr N] [--fix] (toolset/briefs/_STD-PREPUSH.md)
 * FLOW      argv ──▶ ../chitbridge-web/tools/prepush.cjs --repo api --root <this repo> ──▶ its exit code
 * OWNER     cb-platform
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const shared = path.join(root, '..', 'chitbridge-web', 'tools', 'prepush.cjs');
/* the enrolment guards that kept going red in CI (a test no list runs; a bare process.exit): run FIRST, a second or two each, so they run even where the web checkout is absent */
const ENROLMENT = ['every-test-is-enrolled.test.cjs', 'no-bare-exit.test.cjs', 'enrol-discovery.test.cjs'];
const failed = ENROLMENT.filter((name) => {
  const ran = spawnSync(process.execPath, [path.join(root, 'tests', name)], { cwd: root, encoding: 'utf8', windowsHide: true });
  const ok = ran.status === 0;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name.replace('.test.cjs', ''));
  if (!ok) console.log(String(ran.stdout || '').split(/\r?\n/).filter((l) => /FAIL|XX/.test(l)).slice(0, 12).join(String.fromCharCode(10)) + String(ran.stderr || '').slice(0, 600));
  return !ok;
});
if (!fs.existsSync(shared)) {
  console.error('prepush: ' + shared + ' is missing: check out chitbridge-web (develop) beside this repo');
  process.exit(2);
}
const handedOver = spawnSync(process.execPath, [shared, '--repo', 'api', '--root', root].concat(process.argv.slice(2)), { stdio: 'inherit', windowsHide: true });
process.exit(handedOver.status === null ? 1 : handedOver.status || (failed.length ? 1 : 0));
