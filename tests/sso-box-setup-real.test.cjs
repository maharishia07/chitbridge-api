#!/usr/bin/env node
// @type: unit
// @guard
// tests/sso-box-setup-real.test.cjs - SEC-112: a SSO_REAL=1 run on a sealed/UAT box must not start Keycloak, write SIGNIN_STANDIN*, append secrets, or pass a secret in argv.
const fs = require('fs'); const assert = require('assert');
const s = fs.readFileSync(__dirname + '/../deploy/sso/sso-box-setup.sh', 'utf8');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
ok(/\[ "\$REAL" != 1 \] && PROFILE="--profile test"/.test(s), 'Keycloak profile must be off when REAL=1');
ok(/\[ "\$REAL" = 1 \] \|\| \$SSH "grep -q 'import sso\//.test(s), 'the Caddy /kc gate applies to the stand-in only');
const real = s.slice(s.indexOf('if [ "$REAL" = 1 ]; then\n'), s.indexOf('\nelse\n  echo "   stand-in only'));
ok(real.length > 100 && !/STANDIN/.test(real), 'the real branch writes no SIGNIN_STANDIN*');
ok(/cat > \$ENVFILE; chmod 600 \$ENVFILE/.test(s) && !/cat >> \$ENVFILE/.test(s), 'env file is replaced (not appended) and chmod 600');
ok(/IFS= read -r CSEC/.test(s) && !/\$SSH[^\n]*\$\{?C(ID|SEC)/.test(s), 'secret read into a variable, never in an ssh argument');
ok(/DISCO=https:\/\/accounts\.google\.com/.test(s), 'real run checks Google discovery, not the Keycloak one');
console.log(n + ' checks pass');
