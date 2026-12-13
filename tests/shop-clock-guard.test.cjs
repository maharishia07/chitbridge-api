/**
 * shop-clock-guard.test.cjs — NO RAW CLOCK READ IN POSTING CODE (round Y1). Every posting path reads lib/shop-clock.js, so a
 * test (or tools/simulate-years.cjs) can set and advance the shop's time. A new `new Date()` / `Date.now()` in the ledger files
 * fails here; a deliberate one (a cache TTL) carries `clock-ok` on its line. Also proves the clock itself: set, advance, reset,
 * the production refusal, and that books dayOf follows it.
 * Widened 30 Nov 2026 (REQ-AS-AT section 10, gap G8): the CRM / dues / pack files join POSTING, and a ZONELESS `today()` (the shop clock's
 * `today()` with no zone or shop argument = the server's guessed zone, a day off for a Perth or Auckland shop) fails anywhere in lib/ and
 * routes/, against a ratchet allow-list (ZONELESS_OK, dated, may only shrink). Fix lanes remove entries; nothing adds one.
 * Run: node tests/shop-clock-guard.test.cjs
 */
'use strict';
// @guard
process.env.NODE_ENV = 'test';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, why) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n + (why ? '\n          ' + why : '')); } };

const POSTING = ['lib/books.js', 'lib/books-hooks.js', 'lib/books-period.js', 'lib/books-todo.js', 'lib/books-pack.js', 'lib/books-nightly.js',
  'lib/books-recurring.js', 'lib/books-store.js', 'lib/books-engines.js', 'lib/books-manual.js', 'lib/books-tally.js', 'routes/books.js',
  /* day drift (walk AU-R5, 28 Nov): the bank readers join the list; a UTC "today" in a sign-off is a day behind the shop */
  'lib/bank-rec-log.js', 'lib/bank-statement-file.js', 'lib/books-locked-wait.js', 'lib/home-facts-bank.js', 'lib/books-cashflow.js',
  /* AS-AT G8 (30 Nov 2026): the CRM, dues, pack-pin and receipt readers also cut a day from "now" */
  'lib/crm.js', 'lib/party-fields.js', 'lib/books-bill-bands.js', 'lib/books-dues.js', 'lib/books-dues-rows.js', 'lib/books-needs.js',
  'lib/books-practice.js', 'lib/books-pack-pin.js', 'lib/receipt-lines.js', 'lib/supplies-contract.js', 'lib/home-facts-finance.js'];
/* TASK-17: the CRM and party area is scanned by GLOB, so a new lib/crm*.js or lib/party*.js file cannot escape the hand list above */
fs.readdirSync(path.join(API, 'lib')).filter((n) => /^(crm|party)[\w-]*\.js$/.test(n)).forEach((n) => { if (!POSTING.includes('lib/' + n)) POSTING.push('lib/' + n); });
/* raw clock reads that exist today in the files added above (30 Nov 2026), each with its owner; the list may only shrink */
const RAW_OK = [
  ['lib/receipt-lines.js', 'Date.parse(value) > Date.now()', 'an instant compared with an instant, not a day cut'],
  ['lib/receipt-lines.js', 'shopDayAhead({ country }, given, Date.now(), country)', 'an instant handed to the shop-day reader'],
];
const rawOk = (f, l) => RAW_OK.some((r) => r[0] === f && l.includes(r[1]));
/* a UTC day cut from a clock read (new Date().toISOString().slice(0, 10)) is the same fault by another name */
const UTC_CUT = /new Date\(\s*\)[^;]*toISOString\(\)\s*\.(slice|substr|substring)\(\s*0\s*,\s*10/;
for (const f of POSTING) {
  const bad = [];
  fs.readFileSync(path.join(API, f), 'utf8').split('\n').forEach((l, i) => { if (!/^\s*(\/\/|\*|\/\*)/.test(l) && !/clock-ok|utc-ok/.test(l) && UTC_CUT.test(l)) bad.push(i + 1); });
  ok(f + ': no UTC day cut from new Date()', !bad.length, 'line ' + bad.join(', '));
}
ok('the hostile line is caught', UTC_CUT.test("const t = new Date().toISOString().slice(0, 10);"));
for (const f of POSTING) {
  const bad = [];
  fs.readFileSync(path.join(API, f), 'utf8').split('\n').forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l) || /clock-ok/.test(l)) return;
    if (/\bnew Date\(\s*\)|\bDate\.now\(\)/.test(l.replace(/\/\*.*?\*\//g, '')) && !rawOk(f, l)) bad.push(i + 1);
  });
  ok(f + ': no raw new Date() / Date.now() — use lib/shop-clock', !bad.length, 'line ' + bad.join(', '));
}

for (const r of RAW_OK) ok('raw-clock allow-list is not stale: ' + r[0] + ' still has "' + r[1].slice(0, 40) + '"', fs.readFileSync(path.join(API, r[0]), 'utf8').includes(r[1]), 'remove the entry (ratchet: it may only shrink)');

/* ── a ZONELESS today(): the shop clock's today() with no zone / shop argument, anywhere in lib/ and routes/ ── */
const ZONELESS = /(\bshop-?[cC]lock|\bshopClock|\bCLOCK|\bclock|require\(\s*['"]\.\/shop-clock['"]\s*\))\s*\.today\(\s*\)/;
const stripC = (l) => l.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/.*$/, '');
const zonelessIn = (text) => text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/clock-ok/.test(l) && ZONELESS.test(stripC(l)));
/* the ratchet, dated 30 Nov 2026: [file, the line's own text (a shifted line number does not matter), line at that date, owner]. MAY ONLY SHRINK. */
const ZONELESS_OK = [
  ['lib/books.js', 'date: CLOCK.today(), amount: given.amount', 759, 'AS-AT G9: the posting preview; as-at build (same line, moved into suggestionFor by FIN-173)'],
  ['lib/books.js', 'confirmItems(items, confirmed, isoDay(entryEvent.date) || CLOCK.today())', 1067, 'AS-AT G1: books confirm day; as-at build'],
  ['lib/books.js', '    isoDay(entryEvent.date) || CLOCK.today()', 1101, 'AS-AT G1: books confirm day; as-at build'],
  ['lib/books.js', 'const today = options.today || CLOCK.today(),', 1561, 'AS-AT G4: the dues / ageing default day; as-at build'],
  ['lib/books-action-queue.js', "require('./shop-clock').today(), -14)", 77, 'AS-AT G10: the action queue window; as-at build'],
  ['lib/books-pack-pin.js', "if (!day) day = require('./shop-clock').today();", 28, 'AS-AT G6: the pack in force today; as-at build'],
  ['lib/receipt-lines.js', "(opts && opts.today) || require('./shop-clock').today()", 82, 'AS-AT: a receipt line default day; as-at build'],
  ['lib/supplies-contract.js', 'addDays(shopClock.today(), 1)', 66, 'AS-AT: tomorrow for a supply contract; as-at build'],
  ['lib/work-rows.js', 'clients.facts.get(link.entity_id), clock.today())', 253, 'AS-AT: a work row client shape; as-at build'],
];
const zoneFiles = [];
for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(API, dir))) if (/\.c?js$/.test(f) && f !== 'shop-clock.js') zoneFiles.push(dir + '/' + f);
const zoneHits = [];
for (const f of zoneFiles) for (const [n, l] of zonelessIn(fs.readFileSync(path.join(API, f), 'utf8').replace(/\r\n/g, '\n'))) zoneHits.push([f, n, l]);
const newZone = zoneHits.filter(([f, , l]) => !ZONELESS_OK.some((z) => z[0] === f && l.includes(z[1])));
ok('no NEW zoneless today() in lib/ or routes/ (pass the shop zone: today(zone))', !newZone.length, newZone.map(([f, n, l]) => f + ':' + n + '  ' + l.trim().slice(0, 100)).join('\n          '));
const staleZone = ZONELESS_OK.filter((z) => !zoneHits.some(([f, , l]) => f === z[0] && l.includes(z[1])));
ok('the zoneless allow-list is not looser than the code (' + ZONELESS_OK.length + ' entries; ratchet: delete an entry when its line is fixed)', !staleZone.length, staleZone.map((z) => z[0] + ' ' + z[1]).join(' · '));
/* the fixture: a new offender fails; the correct shapes pass */
ok('fixture: a planted zoneless CLOCK.today() / shopClock.today() / require().today() / clock.today() is caught',
  zonelessIn("const a = CLOCK.today();\nconst b = shopClock.today();\nconst c = require('./shop-clock').today( );\nconst d = clock.today() ;").length === 4);
ok('fixture: today(zone), today(country), a comment, a clock-ok line and a trailing comment pass',
  zonelessIn("const a = CLOCK.today(zone);\nconst b = clock.today(country);\n// CLOCK.today()\n/* clock.today() */\nconst c = clock.today(); /* clock-ok: test */\nconst e = x.today;\nconst f = g(); // CLOCK.today()").length === 0);

const C = require('../lib/shop-clock');
const real = Date.now();
ok('running: the system clock', Math.abs(C.nowMs() - real) < 2000 && !C.isSimulated());
C.set('2026-04-01T00:05:00+05:30');
ok('set: freezes at that moment', C.now().toISOString() === '2026-03-31T18:35:00.000Z' && C.isSimulated());
ok('today follows the shop zone (IST, not UTC)', C.today('IN') === '2026-04-01');
C.advance(24 * 3600000);
ok('advance: one day on', C.today('IN') === '2026-04-02');
C.advanceDays(364);
ok('advanceDays: a year on', C.today('IN') === '2027-04-01');
ok('bizDay of a given moment', C.bizDay('2026-10-10T18:29:00Z', 'IN') === '2026-10-10' && C.bizDay('2026-10-10T18:31:00Z', 'IN') === '2026-10-11');
let threw = false; process.env.NODE_ENV = 'production'; try { C.set('2030-01-01'); } catch (_) { threw = true; } process.env.NODE_ENV = 'test';
ok('production refuses to move the clock', threw);
C.reset();
ok('reset: back to the system clock', !C.isSimulated() && Math.abs(C.nowMs() - Date.now()) < 2000);
console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
