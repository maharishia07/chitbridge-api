// Stored test (platform4, 30 Nov 2026): sit-probe-one-reader.sh names the lock holder when it refuses. Undo test: with the old one-line STOP the output has no "holder:" text.
const assert = require('assert'), { spawnSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-')); fs.mkdirSync(path.join(dev, 'PM')); fs.mkdirSync(path.join(dev, 'toolset'));
fs.writeFileSync(path.join(dev, 'PM', 'BOX-BOOKINGS.md'), '| sit-au | bankfix2 | gate | 2026-11-30 |\n');
fs.writeFileSync(path.join(dev, 'toolset', 'sit-servers.cjs'), "process.stdout.write('1.2.3.4')");
const stub = path.join(dev, 'ssh.sh').split(path.sep).join('/'); fs.writeFileSync(stub, '#!/bin/sh\ncase "$*" in *"test -d"*) exit 0;; *holder*) echo "batch=B7 box=sit-au from=bankfix2";; esac\n');
const r = spawnSync('sh', [path.join(__dirname, '..', 'scripts', 'sit-probe-one-reader.sh')], { env: Object.assign({}, process.env, { DEV: dev.split(path.sep).join('/'), PROBE_SSH: 'sh ' + stub }), encoding: 'utf8', windowsHide: true });
assert.strictEqual(r.status, 2, r.stdout + r.stderr);
assert.ok(/holder: batch=B7 box=sit-au from=bankfix2/.test(r.stdout), r.stdout);
assert.ok(/booking row: .*bankfix2/.test(r.stdout), r.stdout);
console.log('sit-probe-names-holder: ok');
console.log('3 passed, 0 failed');
