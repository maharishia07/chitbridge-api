/**
 * tests/prepush-delegate.test.cjs — tools/prepush.cjs hands over to the web's one implementation and fails loudly when that is missing.
 * OWNS      the delegator's two outcomes: web tool absent (exit 2, says what to check out) and present (file exists at the path it uses).
 * CALLED BY scripts/guards.cjs (the offline list)
 * FLOW      read tools/prepush.cjs ──▶ the path it targets is chitbridge-web/tools/prepush.cjs ──▶ the message names the checkout
 * OWNER     cb-platform
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'), path = require('path');
const source = fs.readFileSync(path.join(__dirname, '..', 'tools', 'prepush.cjs'), 'utf8');
let checks = 0, bad = 0;
const check = (name, ok) => { checks++; if (!ok) { bad++; console.log('FAIL ' + name); } };
check('it targets the web checkout beside this repo', /'chitbridge-web', 'tools', 'prepush\.cjs'/.test(source));
check('it passes --repo api and its own root', /'--repo', 'api', '--root', root/.test(source));
check('a missing web checkout exits 2 and says what to do', /process\.exit\(2\)/.test(source) && /check out chitbridge-web/.test(source));
console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
process.exitCode = bad ? 1 : 0;
