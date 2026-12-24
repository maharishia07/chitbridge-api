'use strict';
/**
 * tools/fy-start-scan.cjs — ACC-468 guard scanner: which lib/ and routes/ files compute or read a financial-year start themselves instead of through lib/books-fy-month.js.
 * Code only (comments and line and block comments are stripped). A hit is: fiscalYear.startMonth · fy_start_month · a '-04-01' / '-07-01' / '-01-01' literal · `fyStartMonth || n` · `start_month || n`.
 * OWNER     cb-accounting
 * OWNS      scan() · ALLOW
 * CARD      14-accounting/README
 * FLOW      lib + routes files ──▶ comments stripped ──▶ hits per file ──▶ tests/acc468-fy-start-guard.test.cjs compares with the baseline
 * Used by tests/acc468-fy-start-guard.test.cjs; `node tools/fy-start-scan.cjs --write` rewrites tests/acc468-fy-start-baseline.json (ratchet: counts only go down).
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const ALLOW = ['lib/chart.js', 'lib/rollup.js', 'lib/accounts-packs.js', 'lib/books-engines.js', 'lib/books-pack-pin.js', 'lib/books-fy-month.js', 'lib/regulation.js', 'lib/tax-engine.browser.js', 'lib/reg-au-v1012.js', 'lib/reg-in-filing.js', 'lib/reg-au-v1013.js', 'lib/reg-au-v1014.js', 'lib/reg-au-v1015.js', 'lib/reg-au-v1017.js', 'lib/reg-au-v1019.js', 'lib/reg-au-v1022.js' /* FROM 2026-07-01 is the effective date of AU pack 1.0.22's PAYG row, not an assumed year start */];
const PATTERNS = [/fiscalYear\.startMonth/g, /fy_start_month/g, /['"`][^'"`\n]*-(?:04|07|01)-01/g, /fyStartMonth\s*\|\|\s*\d/g, /start_month\s*\|\|\s*\d/g, /fyMonth\s*\|\|\s*\d/g];
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
function filesOf(dir) { return fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).map((f) => dir + '/' + f); }
function scan() {
  const out = {};
  for (const file of [].concat(filesOf('lib'), filesOf('routes'))) {
    if (ALLOW.includes(file) || /^lib\/reg-[a-z]+\.js$/.test(file)) continue;
    const code = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    const n = PATTERNS.reduce((sum, re) => sum + (code.match(re) || []).length, 0);
    if (n) out[file] = n;
  }
  return out;
}
if (require.main === module && process.argv.includes('--write')) fs.writeFileSync(path.join(ROOT, 'tests/acc468-fy-start-baseline.json'), JSON.stringify(scan(), null, 1) + '\n');
module.exports = { scan, ALLOW };
