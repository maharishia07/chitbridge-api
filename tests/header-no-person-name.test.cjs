'use strict';
// @guard
/**
 * header-no-person-name.test.cjs — MNT-94: no module header names a person (the repo is public; decisions are cited as "the owner" + a date or DEC id).
 *
 * OWNER     cb-maintainability
 * OWNS      the scan of each tracked .js/.cjs/.mjs file's leading comment block (first 60 lines) for the owner's first name.
 * CALLED BY scripts/guards.cjs (offline guard set, enrolled by the // @guard marker)
 * FLOW      git ls-files ──▶ leading comment block ──▶ any line naming the person ──▶ fail with file:line
 * CARD      maintainability/headers
 * Run: node tests/header-no-person-name.test.cjs · no DB, no network.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const FIRST_NAME = 'Ath' + 'i';
const NAME = new RegExp('\\b' + FIRST_NAME + '\\b');
const SKIP = /(^|\/)(node_modules|vendor|vendored)\//;

/** @returns {string[]} "file:line" of every header line naming the person */
function namedHeaders(files, read) {
  const hits = [];
  for (const f of files) {
    let inBlock = false;
    const lines = read(f).split('\n');
    for (let i = 0; i < Math.min(lines.length, 60); i++) {
      const s = lines[i].trim();
      if (inBlock) { if (s.includes('*/')) inBlock = false; }
      else if (s.startsWith('/*')) { if (!s.includes('*/')) inBlock = true; }
      else if (!(s === '' || s.startsWith('//') || s.startsWith('#!') || s.startsWith("'use strict'"))) break;
      if (NAME.test(lines[i])) hits.push(f + ':' + (i + 1));
    }
  }
  return hits;
}

const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, maxBuffer: 1e9, windowsHide: true }).toString()
  .split('\n').filter((f) => /\.(js|cjs|mjs)$/.test(f) && !SKIP.test(f));
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return ''; } };

let fail = 0, total = 0;
const check = (name, ok, why) => { total++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' :: ' + why)); if (!ok) fail++; };

const planted = namedHeaders(['planted.js'], () => '/**\n * ' + FIRST_NAME + ', 2026-01-01: "x"\n */\nmodule.exports = 1;\n');
check('the scan finds a planted header that names the person', planted.length === 1, JSON.stringify(planted));
const code = namedHeaders(['c.js'], () => 'const a = 1;\n// ' + FIRST_NAME + '\n');
check('a name after the first code line is not a header', code.length === 0, JSON.stringify(code));
const debt = new Set(require('./support/header-name-debt.json').files);
const hits = namedHeaders(tracked, read);
const named = new Set(hits.map((h) => h.split(':')[0]));
const fresh = [...named].filter((f) => !debt.has(f));
check('no header outside the debt list names a person (' + tracked.length + ' files, ' + debt.size + ' in debt)', fresh.length === 0, fresh.slice(0, 5).join(', '));
const paid = [...debt].filter((f) => !named.has(f));
check('a file that no longer names a person leaves the debt list (the list only shrinks)', paid.length === 0, paid.slice(0, 5).join(', '));
console.log("\n" + (total - fail) + " passed, " + fail + " failed");
process.exitCode = fail ? 1 : 0;
