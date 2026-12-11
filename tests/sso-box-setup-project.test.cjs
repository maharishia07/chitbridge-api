#!/usr/bin/env node
// @type: unit
// @guard
// tests/sso-box-setup-project.test.cjs - SEC-112: the box setup uses the registry's compose project (a wrong -p starts a SECOND stack), judges its checks only after the api is up and says the HTTP code,
// and every later deploy (deploy/sit/up.sh, which sit-level-box.sh runs) keeps the sign-in overlay, so a level change never switches Google off.
const fs = require('fs'); const assert = require('assert');
const setup = fs.readFileSync(__dirname + '/../deploy/sso/sso-box-setup.sh', 'utf8');
const up = fs.readFileSync(__dirname + '/../deploy/sit/up.sh', 'utf8');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(/b\.project\|\|"chitbridge"/.test(setup) && /PROJ=\$4/.test(setup), 'the project comes from the registry row (default chitbridge)');
const composeCalls = setup.split('\n').filter((l) => /docker compose /.test(l) && !/^\s*#/.test(l));
ok(composeCalls.length >= 3, 'the script runs compose (migrate, up, rollback)');
for (const l of composeCalls) ok(/docker compose -p \$PROJ /.test(l.replace(/.*?(docker compose)/, '$1')), 'every compose call uses -p $PROJ: ' + l.trim().slice(0, 60));
ok(!/docker compose -p chitbridge /.test(setup), 'no hard-coded -p chitbridge');

ok(/WAIT_S=\$\{WAIT_S:-90\}/.test(setup) && /wait_check\(\)/.test(setup), 'checks are retried for 90 s before they are judged');
ok(/http_code\(\)/.test(setup) && /HTTP now: \/health/.test(setup), 'a failing check prints the HTTP codes');
ok(!/sh -c "\$CHECK" >\/dev\/null/.test(setup), 'a check output is not swallowed');
ok(/health.*providers|\/api\/signin\/providers \| grep -q '\\"google\\"'/.test(setup), 'the providers listing must show google');

ok(/SSO_HOME=\$\{SSO_DIR:-\$HOME\/ssop0\}\/sso/.test(up), 'up.sh knows the overlay folder');
ok(/\[ -f "\$SSO_HOME\/\.sso\.env" \] && \[ -f "\$SSO_HOME\/docker-compose\.sso\.yml" \]/.test(up), 'the overlay is added only when BOTH files exist (a box that never ran the setup is unchanged)');
ok(/DC="\$DC -f \$SSO_HOME\/docker-compose\.sso\.yml --env-file \$SSO_HOME\/\.sso\.env"/.test(up), 'the overlay and its env file join the one DC line');
ok(up.indexOf('SSO_HOME=') > up.indexOf('DC="$DOCKER compose') && up.indexOf('SSO_HOME=') < up.indexOf('$DC up -d db'), 'the overlay is decided before the first compose use');
ok(!/--profile/.test(up), 'up.sh never starts the stand-in Keycloak profile');
console.log(n + ' checks pass');
