'use strict';
// @type: unit
// @guard
/**
 * tests/books-breaks-script.test.cjs - scripts/books-breaks.cjs run over a throw-away COPY of the sources, with a stand-in for each guard test.
 * HAND FIGURES  the script lists 56 breaks under 14 guard names, 10 of them under books-writer (counted in the file by eye and by count of its entries).
 *               Stand-ins that fail exactly when a source file differs from the copy as made: 56/56 caught, exit 0, every file back as it was.
 *               The same with the books-writer stand-in always green: 56 - 10 = 46/56 caught, those 10 named MISSED, exit 1.
 *               A break whose anchor is no longer in today's source exactly once reads "anchor not found", so a stale list fails here.
 * CARD      16-finance/books-store
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'books-breaks.cjs');
const COPIED = ['db', 'lib', 'middleware', 'migrations', 'routes', 'tools'];
const GUARDS = ['books-writer', 'books-store-sql', 'books-post', 'books-hooks', 'acc-223-238-cancel', 'books-routes', 'books-tally', 'migration-rerunnable', 'migration-lint', 'entity-cast-guard', 'books-fixes', 'books-dates-tz', 'books-counter-snapshot', 'key-scopes'];

const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
const hashesOf = (root) => Object.fromEntries(COPIED.flatMap((dir) => filesUnder(path.join(root, dir))).map((file) => [path.relative(root, file), crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')]).sort());

/** the stand-in: red when any copied file differs from the manifest, green when all are as copied */
const STAND_IN = `const fs=require('fs'),path=require('path'),crypto=require('crypto');const root=path.join(__dirname,'..');
const pristine=JSON.parse(fs.readFileSync(path.join(root,'pristine.json'),'utf8'));
process.exit(Object.entries(pristine).some(([file,sha])=>crypto.createHash('sha1').update(fs.readFileSync(path.join(root,file))).digest('hex')!==sha)?1:0);`;

/** every case runs and says if it failed */
const t = (name, work) => { try { work(); console.log('  ok  ' + name); } catch (error) { process.exitCode = 1; console.log('  FAIL ' + name + ': ' + String(error.message).split('\n')[0]); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-breaks-'));
try {
  for (const dir of COPIED) fs.cpSync(path.join(ROOT, dir), path.join(tmp, dir), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'tests'));
  const before = hashesOf(tmp);
  fs.writeFileSync(path.join(tmp, 'pristine.json'), JSON.stringify(before));
  for (const guard of GUARDS) {
    assert.ok(['.test.cjs', '.test.js'].some((end) => fs.existsSync(path.join(ROOT, 'tests', guard + end))), 'the script names a guard test that is not there: ' + guard);
    fs.writeFileSync(path.join(tmp, 'tests', guard + '.test.cjs'), STAND_IN);
  }
  const run = () => spawnSync(process.execPath, [SCRIPT, tmp], { encoding: 'utf8', timeout: 300000 });

  t('56 breaks, each changes a source file, each is restored from its copy', () => {
    const all = run();
    assert.ok(!/anchor not found/.test(all.stdout), 'every listed anchor is found once in today\'s source:\n' + all.stdout);
    assert.ok(/\n56\/56 caught\n/.test(all.stdout), all.stdout + all.stderr);
    assert.strictEqual(all.status, 0);
    assert.deepStrictEqual(hashesOf(tmp), before, 'every file is back as it was, and no .breakcopy is left');
  });
  t('a guard that stays green is named MISSED, 10 of them, and the script exits 1', () => {
    fs.writeFileSync(path.join(tmp, 'tests', 'books-writer.test.cjs'), 'process.exit(0);');
    const start = hashesOf(tmp);
    const blind = run();
    assert.strictEqual(blind.status, 1, 'a break no test catches fails the script');
    assert.ok(/\n46\/56 caught · MISSED: /.test(blind.stdout), blind.stdout);
    assert.strictEqual((blind.stdout.match(/^ {2}MISSED {2}books-writer /gm) || []).length, 10);
    assert.deepStrictEqual(hashesOf(tmp), start);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
