/**
// @type: unit
 * realstack-shop-day.test.cjs — A REALSTACK NEVER USES THE UTC DAY AS A SHOP'S BUSINESS DAY (tzsweep, 18 Nov 2026).
 * WHY: the IN test shop posts under its own Asia/Kolkata day; a test that reads the books "as at" `new Date().toISOString().slice(0, 10)` (the UTC day)
 * reads an empty day from 18:30 to 24:00 UTC (R1-03 went red that way on 17 Nov). The one source is tests/lib/shop-day.cjs (shopToday · shopDayAt, over
 * books-hooks.dayOf). This guard fails a clock-derived UTC day (`new Date()` / `Date.now()` then `.toISOString().slice(0, 10|7)` or `.split('T')`) in
 * tests/*.realstack.cjs and the harnesses under tests/lib. A line that is UTC on purpose (a fixed fixture calendar, never "today") says `utc-ok: <why>`.
 * Run: node tests/realstack-shop-day.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
const TESTS = __dirname;
const files = fs.readdirSync(TESTS).filter((f) => /\.realstack\.cjs$/.test(f)).map((f) => path.join(TESTS, f))
  .concat(['truth-harness.cjs', 'run-target.cjs', 'shop-day.cjs'].map((f) => path.join(TESTS, 'lib', f)));
/** the shape that reads the runner's UTC day as text: a clock read and a cut of its ISO string on one line */
const UTC_DAY = /(new Date\(\s*\)|new Date\(\s*Date\.now\(\)[^)]*\)|Date\.now\(\))[^;]*\.toISOString\(\)\s*\.(slice|substr|substring|split)\(\s*(0\s*,\s*(10|7)|'T')/;
/* the TWO-STEP forms the one-line shape missed (1 Dec 2026: four unit guards + reports-truth went red 18:30-24:00 UTC every day):
 *   const AT = new Date().toISOString();  …  const month = AT.slice(0, 7);      (a clock string, cut later)
 *   const now = new Date(), …  now.getUTCMonth() / getUTCFullYear()           (the runner's UTC calendar as "this month") */
const CLOCK_STRING_VAR = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:new Date\(\s*\)|new Date\(\s*Date\.now\(\)[^)]*\))\.toISOString\(\)\s*;/g;
const CLOCK_DATE_VAR = /\b(?:const|let|var)\s+(\w+)\s*=\s*new Date\(\s*\)\s*[,;]/g;
const hits = (text) => {
  const strVars = [...text.matchAll(CLOCK_STRING_VAR)].map((m) => m[1]), dateVars = [...text.matchAll(CLOCK_DATE_VAR)].map((m) => m[1]);
  const twoStep = (l) => strVars.some((v) => new RegExp('\\b' + v + '\\.(slice|substring|substr)\\(\\s*0\\s*,\\s*(7|10)\\s*\\)').test(l)) || dateVars.some((v) => new RegExp('\\b' + v + '\\.getUTC(Month|FullYear|Date|Day)\\(').test(l));
  return text.split('\n').map((l, i) => ({ l, n: i + 1 })).filter((x) => !/^\s*(\/\/|\*|\/\*)/.test(x.l) && !/utc-ok/.test(x.l) && (UTC_DAY.test(x.l) || twoStep(x.l)));
};
let fail = 0;
const ok = (name, cond, why) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : '\n          ' + why)); };

ok('the pattern catches the three forms that went red / were swept', [
  'const day = new Date().toISOString().slice(0, 10);',
  'const DAY = new Date(Date.now() - 864e5).toISOString().slice(0, 10);',
  "const d = new Date().toISOString().split('T')[0];"].every((s) => hits(s).length === 1), 'a form slipped the pattern');
ok('a deliberate UTC line with utc-ok, a comment, and a fixed fixture calendar pass', hits('x = new Date().toISOString().slice(0, 10); // utc-ok: a file name').length === 0
  && hits('// new Date().toISOString().slice(0, 10)').length === 0 && hits('const d = new Date(Date.UTC(2019, 6, 3)).toISOString().slice(0, 10);').length === 0, 'the allowances broke');
for (const f of files) {
  const bad = hits(fs.readFileSync(f, 'utf8'));
  ok(path.relative(TESTS, f) + ': no UTC day as the shop day (use tests/lib/shop-day.cjs)', !bad.length, bad.map((x) => 'line ' + x.n + ': ' + x.l.trim().slice(0, 100)).join('\n          '));
}
ok('the two-step forms are caught too (a clock string cut later; the runner\'s UTC month as "now")', hits("const AT = new Date().toISOString();\nconst month = AT.slice(0, 7);").length === 1
  && hits("const now = new Date(), sent = {};\nconst d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));").length === 1
  && hits("const AT = new Date().toISOString();\nconst month = dayOf(AT, zone).slice(0, 7);").length === 0, 'a two-step form slipped, or the shop-zone reader was refused');
/* UNIT tests (tests/*.test.cjs, tests/support): the same rule, as a RATCHET. These files hold a UTC day from the clock today and pass because their stub shop has no
 * zone; each is listed with its file, the list may only SHRINK (fix the file, then delete its line). A new file with the shape fails here. The month a shop's
 * server reports is cut in the shop's zone (books-hooks.dayOf via tests/lib/shop-day.cjs), so the expected month comes from the same reader. */
const UNIT_UTC_OK = ['acc192-debit-note.test.cjs', 'entities-header.test.cjs', 'in-v-f07-offrail-itc-3b.test.cjs', 'set87-registered-on.test.cjs', 'walkac-pay-order.test.cjs', 'support/books-capture.cjs'];
const unitFiles = fs.readdirSync(TESTS).filter((f) => /\.test\.cjs$/.test(f) && f !== path.basename(__filename) && f !== 'shop-clock-guard.test.cjs')
  .concat(fs.existsSync(path.join(TESTS, 'support')) ? fs.readdirSync(path.join(TESTS, 'support')).filter((f) => /\.cjs$/.test(f)).map((f) => 'support/' + f) : []);
const newOffenders = unitFiles.filter((f) => UNIT_UTC_OK.indexOf(f) < 0 && hits(fs.readFileSync(path.join(TESTS, f), 'utf8')).length);
ok('unit tests: no NEW file takes the shop day/month from the runner\'s UTC clock (' + unitFiles.length + ' files, ' + UNIT_UTC_OK.length + ' listed, shrink only)', !newOffenders.length,
  newOffenders.join(', ') + ' — derive the expected day/month with books-hooks.dayOf(moment, the shop\'s zone) (tests/lib/shop-day.cjs), or say `utc-ok: why` on the line');
const fixedOnes = UNIT_UTC_OK.filter((f) => !hits(fs.readFileSync(path.join(TESTS, f), 'utf8')).length);
ok('the ratchet list holds no file that is already clean (delete its line)', !fixedOnes.length, fixedOnes.join(', '));
/* PRODUCT code (lib/, routes/): the same shape as a shop-day DEFAULT is a defect (1 Dec 2026 sweep: lib/tax-slab.js `asOf` default and lib/forms.js `today` read the UTC day;
 * for Asia/Kolkata, Australia and UAE shops it is YESTERDAY between local and UTC midnight). The ONE reader is books-hooks.dayOf / shop-clock.today(zone).
 * Hits today are listed per file with their kind, the list may only SHRINK (fix the line, lower or delete its number). A new product hit fails.
 * lib/tax-engine.browser.js is an adopted bundle (fixed in chitbridge-engines, not here). */
const PRODUCT_UTC_BASELINE = {
  'lib/counters-store.js': 1, // a LABEL ("counter … · date"), not a business day
  'routes/counters.js': 1,    // a LABEL
  'routes/integrations.js': 1,// a LABEL
  'routes/products.js': 2,    // two export FILE NAMES
  'routes/till.js': 1         // a LABEL
};
const API = path.join(TESTS, '..');
const productFiles = ['lib', 'routes'].flatMap((d) => fs.readdirSync(path.join(API, d)).filter((f) => /\.js$/.test(f) && f !== 'tax-engine.browser.js').map((f) => d + '/' + f));
const found = {};
for (const f of productFiles) { const n = hits(fs.readFileSync(path.join(API, f), 'utf8')).filter((x) => UTC_DAY.test(x.l)).length; if (n) found[f] = n; }
const grew = Object.keys(found).filter((f) => found[f] > (PRODUCT_UTC_BASELINE[f] || 0));
ok('product code: no NEW `new Date().toISOString().slice(0, 10)` (the UTC day) — use books-hooks.dayOf / shop-clock.today(zone) (' + Object.keys(found).length + ' files hold ' + Object.values(found).reduce((a, b) => a + b, 0) + ', shrink only)', !grew.length,
  grew.map((f) => f + ' has ' + found[f] + ', baseline ' + (PRODUCT_UTC_BASELINE[f] || 0)).join('; '));
const shrunk = Object.keys(PRODUCT_UTC_BASELINE).filter((f) => (found[f] || 0) < PRODUCT_UTC_BASELINE[f]);
ok('the product baseline holds no fixed line (lower or delete its number)', !shrunk.length, shrunk.join(', '));
/* ONE ZONE PER SHOP (15 Dec 2026, develop red 13:00Z-18:30Z): shopToday() with no zone is Asia/Kolkata's day, but the AU test shops are Australia/Sydney, whose day turns at 13:00Z. A realstack
 * whose shops are ALL Australia/Sydney (and no other country) may not ask for the shop's day without a zone. Files with several countries (onep6-g3-parity) must name the zone per shop and are
 * listed here, shrink only (fix the file, delete its line). */
const NO_ZONE = /\b(shopToday|shopDayAt)\(\s*(-?\d+\s*)?\)/;
const MULTI_ZONE_OK = ['onep6-g3-parity.realstack.cjs'];
const sydneyOnly = (text) => /timezone: 'Australia\/Sydney'/.test(text) && !/timezone: '(?!Australia\/Sydney)/.test(text) && !/(?<![_\w])country: '(?!AU')[A-Z]{2}'/.test(text);
const noZone = files.filter((f) => /\.realstack\.cjs$/.test(f) && MULTI_ZONE_OK.indexOf(path.basename(f)) < 0).filter((f) => { const text = fs.readFileSync(f, 'utf8'); return sydneyOnly(text) && text.split('\n').some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && NO_ZONE.test(l)); });
ok('realstack: an Australia/Sydney shop asks for its day WITH its zone (shopToday(\'Australia/Sydney\')), never the Kolkata default', !noZone.length, noZone.map((f) => path.basename(f)).join(', ') + ' — pass the shop\'s zone');
ok('the no-zone pattern bites: shopToday() and shopDayAt(-1) are caught, a zone argument is not', NO_ZONE.test('const day = shopToday();') && NO_ZONE.test('shopDayAt(-1)') && !NO_ZONE.test("shopToday('Australia/Sydney')") && !NO_ZONE.test("shopDayAt(-1, 'Australia/Sydney')"), 'the pattern is wrong');
ok('shop-day.cjs: shopToday follows the shop zone, not UTC (18:30Z is already the next day in Kolkata; Sydney too)', (() => {
  const S = require('./lib/shop-day.cjs'), real = Date.now;
  try {
    Date.now = () => Date.parse('2026-11-17T19:20:00Z');
    return S.shopToday() === '2026-11-18' && S.shopDayAt(-1) === '2026-11-17' && S.shopToday('UTC') === '2026-11-17' && S.shopToday('Australia/Sydney') === '2026-11-18';
  } finally { Date.now = real; }
})(), 'shopToday read the UTC day or the wrong zone');
console.log(fail ? '\n' + fail + ' failed' : '\nrealstack shop-day: ' + (files.length + 5) + ' checks, none failed');
process.exitCode = fail ? 1 : 0;
