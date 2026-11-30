// @guard
/**
 * contract-copy.test.cjs — ONE TRUTH, THE WEB↔API CONTRACT (1 Dec 2026): chitbridge-web's e2e/fixtures/web-api.contract.json is a GENERATED copy of docs/contracts/web-api.json
 * (scripts/vendor-till.cjs, first pair in COPIES), judged by web CI at the api sha pinned in vendor.lock.json (--web-only). This holds the generator both ways, on a scratch web dir:
 * a copy that differs (a hand edit, or a pin left behind) is named STALE; the exact copy (line endings aside) is not; --kit-only (this repo's CI) never reads it.
 *
 * OWNS      the stored test of the contract copy's direction and its check split.
 * CALLED BY the test library
 * CARD      09-counter/README
 */
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

const API = path.join(__dirname, '..');
const FIXTURE = path.join('e2e', 'fixtures', 'web-api.contract.json');
const master = fs.readFileSync(path.join(API, 'docs', 'contracts', 'web-api.json'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-contract-'));

/** run the vendoring check against the scratch web dir → { code, out } (a STALE answer exits 1 and prints its line) */
const vendor = (args) => {
  try { return { code: 0, out: execFileSync(process.execPath, [path.join(API, 'scripts', 'vendor-till.cjs')].concat(args), { encoding: 'utf8', env: Object.assign({}, process.env, { CB_WEB_DIR: dir }) }) }; }
  catch (e) { return { code: e.status, out: String(e.stdout || '') }; }
};

let failed = 0;
const it = (what, fn) => { try { fn(); console.log('  ok  ' + what); } catch (e) { failed++; console.log('  FAIL ' + what + '\n      ' + (e && e.message)); } };

try {
  fs.mkdirSync(path.join(dir, 'e2e', 'fixtures'), { recursive: true });
  it('a hand-edited fixture is named STALE by the web-only check', () => {
    fs.writeFileSync(path.join(dir, FIXTURE), master.replace('"routes"', '"routes_hand_edited"'));
    const bad = vendor(['--check', '--web-only']);
    assert.ok(bad.code === 1 && bad.out.indexOf('web-api.contract.json') >= 0, 'a hand-edited fixture was not named STALE: ' + bad.out);
  });
  it('the exact copy (CRLF aside) is never the stale one', () => {
    fs.writeFileSync(path.join(dir, FIXTURE), master.split('\n').join('\r\n'));
    const good = vendor(['--check', '--web-only']);
    assert.ok(good.out.indexOf('web-api.contract.json') < 0, 'the exact copy was named STALE: ' + good.out);
  });
  it('--kit-only (the api\'s own CI) never judges the web copy', () => {
    const kit = vendor(['--check', '--kit-only']);
    assert.ok(kit.out.indexOf('web-api.contract.json') < 0, '--kit-only judged the web copy: ' + kit.out);
  });
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? '\n  ' + failed + ' failed' : '\n  all passed');
process.exitCode = failed ? 1 : 0;
