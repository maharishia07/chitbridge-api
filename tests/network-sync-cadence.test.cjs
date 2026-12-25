// Stored test (platform4, 30 Nov 2026): install.sh pulls every minute on a 2 GB+ box and every 5 minutes under 2 GB. Undo: with the old fixed "* * * * *" line the 1 GB case fails.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const src = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'network', 'install.sh'), 'utf8');
const a = src.indexOf('SYNC_EVERY=1;'), b = src.indexOf('say "cron: network-sync'); assert.ok(a > 0 && b > a, 'cadence block present');
const block = src.slice(a, b);
function spec(kb, every) { const f = path.join(os.tmpdir(), 'meminfo-' + kb); fs.writeFileSync(f, 'MemTotal:       ' + kb + ' kB\n');
  const r = spawnSync('sh', ['-c', 'die() { echo DIE "$*"; exit 1; }; ' + block + '\necho "$SYNC_SPEC"'], { env: Object.assign({}, process.env, { MEMINFO: f.split(path.sep).join('/'), NET_SYNC_EVERY: every || '' }), encoding: 'utf8', windowsHide: true }); return r.stdout.trim(); }
assert.strictEqual(spec(975000), '*/5 * * * *', '952 MB box: every 5 min');
assert.strictEqual(spec(3900000), '* * * * *', '4 GB box: every minute');
assert.strictEqual(spec(3900000, '10'), '*/10 * * * *', 'override beats memory');
assert.strictEqual(spec(975000, '1'), '* * * * *', 'override 1 = every minute');
assert.ok(/^DIE/.test(spec(3900000, 'abc')) && /^DIE/.test(spec(3900000, '0')) && /^DIE/.test(spec(3900000, '60')), 'bad override refused');
assert.ok(/\$SYNC_SPEC cd \$SIT/.test(src), 'the cron line uses the spec');
/* PLT-115: without this job a change that failed once is never sent again (seen on sit-au, 25 Dec) */
const retry = src.split('\n').find((l) => l.startsWith('RETRY_LINE='));
assert.ok(retry && retry.includes('tools/ctp-return.cjs') && retry.includes('flock -n'), 'the retry job line is written, one run at a time');
assert.ok(src.includes("grep -v -e 'network-sync\\.cjs' -e 'ctp-return\\.cjs'"), 'a re-run replaces both lines and never doubles them');
assert.ok(/echo "\$LINE"; echo "\$RETRY_LINE"/.test(src), 'both lines go into the crontab');
console.log('network-sync-cadence: ok');
console.log('6 passed, 0 failed');
