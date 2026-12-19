'use strict';
/**
 * tests/patterns-guard.test.cjs — the four root-cause patterns of the AU R8 walk have ONE enforcer each (the owner 29 Nov 2026: the pattern, not the symptom).
 * OWNS      PA one fact written twice (an expression for one response key in two places) · PB a list cut narrower than its headline · PC one function reading two sides at two dates · PD an id spliced into words a person reads
 * CALLED BY npm run guards (enrolled in scripts/guards-list-4.cjs) · CI guards job
 * FLOW      tests/support/pattern-scan.cjs (the shapes) ──▶ every occurrence in lib/ and routes/ ──▶ compared with tests/patterns-known.json (a verdict each) ──▶ a NEW one, or a listed one that is gone, fails
 * CARD      capability/patterns · PM/sim-year/PATTERNS-2026-11-29.md
 * FAILS WHEN  you write the same key with the same expression in a second place · cut a list beside a money figure with no remainder · read two as-at days in one function · splice an id into a note, why or message.
 *             Fix the occurrence (one reader; the keeper is named in the list), or list it with a verdict and a reason. Never raise a count.
 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const scan = require('./support/pattern-scan.cjs');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };

/* 1 · hostile fixtures: each shape must catch its own pattern before the scan is trusted on the real tree */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pat-'));
fs.mkdirSync(path.join(tmp, 'lib')); fs.mkdirSync(path.join(tmp, 'routes'));
fs.writeFileSync(path.join(tmp, 'lib', 'a.js'), [
  "function one(row) { return { unexplained_minor: Math.abs(Number(row.difference_minor || 0)) }; }",
  "function two(row) { return { unexplained_minor: Math.abs(Number(row.difference_minor || 0)) }; }",
  "function cut(bills) { return { owed_minor: 5, bills: bills.slice(0, 20) }; }",
  "async function sides(db) { const a = await trialBalance(db, e, today); const b = await trialBalance(db, e, statement_end); return [a, b]; }",
  "function words(entry) { return { note: 'Left on account, not set against ' + entry.against_ref }; }"
].join('\n'));
t('PA catches one key, one expression, twice', () => assert.strictEqual(scan.scanPA(tmp).length, 2));
t('PB catches a list cut beside a money figure', () => assert.strictEqual(scan.scanPB(tmp).length, 1));
t('PC catches two as-at days in one function', () => assert.strictEqual(scan.scanPC(tmp).length, 1));
t('PD catches an id inside a note', () => assert.strictEqual(scan.scanPD(tmp).length, 1));
t('PB is quiet when the remainder is said', () => {
  fs.writeFileSync(path.join(tmp, 'lib', 'a.js'), "function cut(bills) { return { owed_minor: 5, bills: bills.slice(0, 20), more_minor: 3 }; }");
  assert.strictEqual(scan.scanPB(tmp).length, 0);
});
fs.rmSync(tmp, { recursive: true, force: true });

/* 2 · the real tree against the list */
const known = JSON.parse(fs.readFileSync(path.join(__dirname, 'patterns-known.json'), 'utf8')).entries;
const VERDICT = /^(SAME FAULT|FINE|COVERED BY PR #\d+)$/;
t('every listed occurrence has a verdict, a place (circle cell or OUTSIDE) and a reason', () => {
  const bad = known.filter((e) => !e.fp || !VERDICT.test(e.verdict) || !e.where || !e.why);
  assert.deepStrictEqual(bad.map((e) => e.fp), []);
});
const now = scan.scanAll(scan.ROOT).map(scan.fingerprint);
const listed = new Set(known.map((e) => e.fp));
t('no NEW occurrence of a pattern (fix it with one reader, or list it with a verdict and a reason)', () => {
  assert.deepStrictEqual(now.filter((fp) => !listed.has(fp)), []);
});
t('no listed occurrence is gone (it was fixed: delete its line so the list only shrinks)', () => {
  const seen = new Set(now);
  assert.deepStrictEqual(known.filter((e) => !seen.has(e.fp)).map((e) => e.fp), []);
});
const SAME_FAULT_MAX = 11; /* lower it when an occurrence is fixed; never raise it without a reason in the PR */
t('the SAME FAULT count is on record (a rise needs a reason in the PR)', () => {
  assert.ok(known.filter((e) => e.verdict === 'SAME FAULT').length <= SAME_FAULT_MAX);
});
console.log(process.exitCode ? 'patterns FAILED' : 'patterns ok (' + pass + ' checks; ' + known.length + ' listed, ' + known.filter((e) => e.verdict === 'SAME FAULT').length + ' still to fix)');
