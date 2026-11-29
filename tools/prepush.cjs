#!/usr/bin/env node
/**
 * tools/prepush.cjs — THE CHEAP CI GATES BEFORE A PUSH: delegates to the ONE implementation in the web checkout (chitbridge-web/tools/prepush.cjs).
 * OWNS      nothing but the hand-off: the api runs the web's readers from the sibling checkout in CI too (seams, file-size, readability, pr-checklist), so there is one copy of the logic.
 * CALLED BY lanes before every push: node tools/prepush.cjs [--pr N] [--fix] (toolset/briefs/_STD-PREPUSH.md)
 * FLOW      argv ──▶ ../chitbridge-web/tools/prepush.cjs --repo api --root <this repo> ──▶ its exit code
 * OWNER     cb-platform
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const shared = path.join(root, '..', 'chitbridge-web', 'tools', 'prepush.cjs');
if (!fs.existsSync(shared)) {
  console.error('prepush: ' + shared + ' is missing: check out chitbridge-web (develop) beside this repo');
  process.exit(2);
}
const handedOver = spawnSync(process.execPath, [shared, '--repo', 'api', '--root', root].concat(process.argv.slice(2)), { stdio: 'inherit', windowsHide: true });
process.exit(handedOver.status === null ? 1 : handedOver.status);
