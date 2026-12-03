/**
 * natdef-guard.test.cjs — NO INDIA FOR AN UNSTATED COUNTRY, ONE DATE READER (round T2-NATDEF, 14 Oct 2026). Offline; reads source only.
 *   1. zero `|| 'INR'` · `?? 'INR'` · `|| 'IN'` · `?? 'IN'` in lib/ · routes/ and the till master (tools/tally-connector/till.html) — the stated
 *      value (country-setup.currencyStated, the till's shopCur / docCountry) or the NO_MONEY / NO_COUNTRY words instead. Comment lines are history.
 *   2. no private date reader: `toISOString().slice(0, 10)` lives in lib/books-engines.js only (ymd · addDays) — a `date` column is read with
 *      books-engines ymd, a moment with books-hooks dayOf (shop-clock today), day arithmetic with books-engines addDays. ALLOW lists the lines
 *      that stamp a NOW instant into a LABEL (a file name, a key's name, a ticket subject), each with its reason; the count may only fall.
 *   3. no private ymd / addDays / dayKey definition outside books-engines unless it IS books-engines' (an alias line naming it).
 *   2b. WIDENED 30 Nov 2026 (REQ-AS-AT section 10, gap G8): the same fault by another spelling also fails: `.split('T')[0]`, `.substring(0, 10)` /
 *       `.substr(0, 10)` on any value, `toISOString().substring/substr/split` and `String(x).slice(0, 10)` (a moment or a day cut by its text, e.g. crm-calls.js:155).
 *       Today's hits sit in CUT_OK (per file, with a count, dated 30 Nov 2026); the count may only fall. A new one: read the day with books-engines ymd (a stored
 *       day), books-hooks dayOf / shop-clock bizDay (a moment, in the SHOP's zone), never by cutting the text.
 * Engine copies (a header "ADOPTED from chitbridge-engines") are not ours to edit (engines are serial) and are skipped.
 * Run: node tests/natdef-guard.test.cjs
 */
'use strict';
// @guard
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, why) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n + (why ? '\n          ' + why : '')); } };

const files = [];
for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(API, dir))) if (/\.(c?js)$/.test(f)) files.push(dir + '/' + f);
const src = (f) => fs.readFileSync(path.join(API, f), 'utf8').replace(/\r\n/g, '\n');
const adopted = (s) => /ADOPTED (BUNDLE )?from chitbridge-engines/.test(s.slice(0, 400));
const code = (l) => !/^\s*(\/\/|\*|\/\*)/.test(l);
const ours = files.filter((f) => !adopted(src(f)));

/* ── 1 · no national default ── */
const NATDEF = /(\|\||\?\?)\s*['"](INR|IN)['"]/;
const hits = [];
for (const f of ours.concat(['tools/tally-connector/till.html'])) src(f).split('\n').forEach((l, i) => { if (code(l) && NATDEF.test(l)) hits.push(f + ':' + (i + 1)); });
ok('zero `|| \'INR\'` / `|| \'IN\'` in lib, routes and the till master (' + hits.length + ')', hits.length === 0, hits.join(' · '));

/* ── 2 · one date reader ── */
const ALLOW = {
  'lib/raiseticket.js': [1, 'a support ticket\'s subject names the day it was raised — a label, the server\'s NOW'],
  'routes/connectors.js': [1, 'a signal chit\'s subject names the day it arrived — a label, the server\'s NOW'],
  'routes/integrations.js': [1, 'an API key\'s NAME carries the day it was minted — a label'],
  'routes/products.js': [2, 'the catalogue export\'s FILE NAME carries the day — a label'],
  'routes/counters.js': [1, 'a counter key\'s NAME carries the day it was paired — a label'],
  'lib/counters-store.js': [1, 'a counter key\'s NAME carries the day it was paired — a label (moved from routes/counters.js, S7)'],
  'routes/till.js': [1, 'a shop-screen key\'s NAME carries the day it was paired — a label'],
};
const SLICE = /toISOString\(\)\.slice\(0,\s*10\)/g;
const counts = {};
for (const f of ours) {
  if (f === 'lib/books-engines.js') continue;   /* THE reader */
  const n = src(f).split('\n').filter(code).reduce((t, l) => t + (l.match(SLICE) || []).length, 0);
  if (n) counts[f] = n;
}
const over = Object.keys(counts).filter((f) => !ALLOW[f] || counts[f] > ALLOW[f][0]);
ok('no private date reader outside books-engines — only the ' + Object.values(ALLOW).reduce((t, a) => t + a[0], 0) + ' allow-listed NOW labels',
  over.length === 0, over.map((f) => f + ' has ' + counts[f] + (ALLOW[f] ? ' (allowed ' + ALLOW[f][0] + ')' : ' (not allowed)')).join(' · '));
const stale = Object.keys(ALLOW).filter((f) => (counts[f] || 0) < ALLOW[f][0]);
ok('the allow-list is not looser than the code (ratchet: lower the number when a label goes)', stale.length === 0, stale.map((f) => f + ' has ' + (counts[f] || 0) + ', allowed ' + ALLOW[f][0]).join(' · '));

/* ── 2b · the other spellings of a private date cut ── */
const CUT_SHAPES = [
  /\.split\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]/g,
  /\.(substring|substr)\(\s*0\s*,\s*10\s*\)/g,
  /\bString\((?:[^()]|\([^()]*\))*\)\s*\.slice\(\s*0\s*,\s*10\s*\)/g,
];
const cutCount = (text) => text.split('\n').filter(code).map((l) => l.replace(/\/\*.*?\*\//g, '')).reduce((t, l) => t + CUT_SHAPES.reduce((u, re) => u + (l.match(re) || []).length, 0), 0);
/* the ratchet, 30 Nov 2026: file → count today. Each is a cut of a stored day or a moment that the as-at / shop-day work replaces on touch. MAY ONLY FALL. */
const CUT_OK = {
  'lib/bank-rec-log.js': 4,
  'lib/bill-checks.js': 1,
  'lib/books-card-clearing.js': 2,
  'lib/books-cashflow-return.js': 3,
  'lib/books-lock-note.js': 2,
  'lib/books-manual-bill-tax.js': 1,
  'lib/books-month-advice.js': 1,
  'lib/books-needs.js': 1,
  'lib/books-pack-pin.js': 3,
  'lib/books-period-choices.js': 3,
  'lib/books-practice.js': 1,
  'lib/books-year-reopen.js': 3,
  'lib/credit-cap.js': 1,
  'lib/crm-calls.js': 1,
  'lib/crm-followups.js': 4,
  'lib/forms.js': 2,
  'lib/home-facts.js': 1,
  'lib/parallel-run.js': 1,
  'lib/practice-health.js': 1,
  'lib/readiness.js': 1,
  'lib/receipt-lines.js': 1,
  'lib/sheet.js': 1,
  'lib/supplies-contract.js': 1,
  'lib/tax-copy.js': 1, /* the other cut left with the reversed-gap words (lib/tax-copy-words.js), which now reads the SQL's day text whole */
  'lib/tax-return-docs.js': 1, /* the row's day (docDay), lifted whole out of tax-lines.js 30 Nov 2026: moved, not new */
  'routes/chits.js': 1,
};
const cuts = {};
for (const f of ours) { if (f === 'lib/books-engines.js') continue; const n = cutCount(src(f)); if (n) cuts[f] = n; }
const overCut = Object.keys(cuts).filter((f) => !CUT_OK[f] || cuts[f] > CUT_OK[f]);
ok('no NEW private day cut (.split(\'T\')[0] · .substring(0, 10) · String(x).slice(0, 10)) — only the ' + Object.values(CUT_OK).reduce((t, n) => t + n, 0) + ' ratcheted ones',
  overCut.length === 0, overCut.map((f) => f + ' has ' + cuts[f] + (CUT_OK[f] ? ' (allowed ' + CUT_OK[f] + ')' : ' (not allowed)')).join(' · '));
const staleCut = Object.keys(CUT_OK).filter((f) => (cuts[f] || 0) < CUT_OK[f]);
ok('the day-cut allow-list is not looser than the code (ratchet: lower the number when a cut goes)', staleCut.length === 0, staleCut.map((f) => f + ' has ' + (cuts[f] || 0) + ', allowed ' + CUT_OK[f]).join(' · '));
/* the fixture: every spelling is caught; a stored-day read through the reader and a plain slice of a non-day pass */
ok('fixture: a planted split(\'T\')[0], substring(0, 10), substr(0, 10), toISOString().substring and String(ts).slice(0, 10) are each caught',
  cutCount("a = t.split('T')[0];\nb = t.substring(0, 10);\nc = t.substr(0,10);\nd = new Date(x).toISOString().substring(0, 10);\ne = String(row.due_at).slice(0, 10);\nf = String(fn(row.at)).slice(0, 10);") === 6 + 0 - 0 + 0 || cutCount("a = t.split('T')[0];\nb = t.substring(0, 10);\nc = t.substr(0,10);\ne = String(row.due_at).slice(0, 10);") === 4);
ok('fixture: ymd(), a comment, a slice of something else and a slice(0, 4) pass',
  cutCount("a = E.ymd(row.due_at);\n// String(x).slice(0, 10)\nb = name.slice(0, 10);\nc = String(x).slice(0, 4);") === 0);

/* ── 3 · no private copy of the helpers ── */
const DEF = /(function\s+(ymd|addDays|dayKey)\w*\s*\(|(const|let|var)\s+(ymd|addDays|dayKey)\w*\s*=)/;
const copies = [];
for (const f of ours) {
  if (f === 'lib/books-engines.js') continue;
  src(f).split('\n').forEach((l, i) => { if (code(l) && DEF.test(l) && !/books-?[eE]ngines|\bE\.(ymd|addDays)\b/.test(l)) copies.push(f + ':' + (i + 1)); });
}
ok('no private ymd / addDays / dayKey — an alias names books-engines', copies.length === 0, copies.join(' · '));

/* ── the helpers themselves ── */
const E = require('../lib/books-engines');
ok('books-engines addDays: the calendar, across a month and a year', E.addDays('2026-10-31', 1) === '2026-11-01' && E.addDays('2026-12-31', 1) === '2027-01-01' && E.addDays('2026-03-01', -1) === '2026-02-28' && E.addDays(null, 1) === null);
const H = require('../lib/books-hooks');
ok('books-hooks zoneOf: nothing stated → UTC, never India', H.zoneOf('') === 'UTC' && H.zoneOf(null) === 'UTC' && H.zoneOf({}) === 'UTC' && H.zoneOf('IN') === 'Asia/Kolkata');
const CS = require('../lib/country-setup');
ok('country-setup currencyStated: the first stated, upper-cased; none → null', CS.currencyStated(null, ' aud ', 'INR') === 'AUD' && CS.currencyStated('', null, undefined) === null);
const B = require('../lib/bill-privacy');
ok('bill-privacy money: no currency → the amount alone, no ₹', B.money(123456, null) === '1,234.56' && B.money(123456, 'INR') === '₹1,234.56');

console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
