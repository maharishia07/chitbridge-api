'use strict';
/**
 * tests/stored-fact-fresh.test.cjs — PATTERN P-G "a stored fact read as current" (PATTERNS-2026-11-29: R6-12, R8-02, R7-09 residual, FIN-14, ACC-325).
 * OWNS      the inventory of readers that hand out a figure a person SIGNED OFF (books_signed_minor, unexplained_minor of bank_rec_log) and whether each also says if the books moved since (stale, books_now_minor, moved_minor).
 *           A reader that carries the sign-off figure with no freshness is a known gap with its owner; the list only shrinks.
 * CALLED BY npm run guards (scripts/guards-list-4.cjs)
 * FLOW      lib/bank-rec-log.js text -> the functions that write a signed figure -> the freshness keys in the same reader chain -> compared with the table below
 * CARD      capability/patterns · PM/sim-year/PATTERNS-2026-11-29.md
 * FAILS WHEN  a new reader of a signed figure is added without a freshness key or a listed gap, or a listed gap gets fixed and stays listed.
 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const log = fs.readFileSync(path.join(ROOT, 'lib', 'bank-rec-log.js'), 'utf8');
/** the text of a top-level function or const arrow named `name` up to the next top-level declaration */
function bodyOf(src, name) {
  const re = new RegExp('^(?:async function ' + name + '\\b|function ' + name + '\\b|const ' + name + ' = )', 'm');
  const at = src.search(re);
  assert.ok(at >= 0, name + ' is gone from lib/bank-rec-log.js: the reader moved, update this table');
  const rest = src.slice(at + 10), next = rest.search(/^(?:async function |function |const [a-zA-Z]+ = |\/\*\*)/m);
  return src.slice(at, next < 0 ? undefined : at + 10 + next);
}
const FRESH = /\bstale\b|books_now_minor|moved_minor|\bmovedSince(Signed)?\(/; /* the key itself, or a call to the two functions that write it (movedSinceSigned: the Bank page; movedSince: the trial balance) */
/* reader -> does it carry the freshness today? (true = must; false = known gap with its owner) */
const READERS = [
  { name: 'tbBankLine', fresh: true },
  { name: 'movedSinceSigned', fresh: true },
  { name: 'movedSince', fresh: true },
  { name: 'signedAsAt', fresh: true },
  { name: 'unexplainedOf', fresh: false, gap: 'cb-finance: the Home / To do line "Oct: A$75.00 unexplained" is the signed remainder with no word that the books moved since (R7-09 residual); needs one books read per signed account' },
  { name: 'asAtOf', fresh: false, gap: 'cb-finance: the as-at lines carry the signed figures; signedAsAt adds the freshness after them (fine as a chain, listed so a second caller of asAtOf cannot skip it)' }
];
READERS.forEach((r) => {
  let body;
  try { body = bodyOf(log, r.name); } catch (e) { if (r.optional) return; throw e; }
  const has = FRESH.test(body);
  if (r.fresh) t(r.name + ' says whether the books moved since the sign-off', () => assert.ok(has, r.name + ' carries a signed figure with no stale / books_now_minor / moved_minor'));
  else t(r.name + ' is a listed gap (' + r.gap.slice(0, 40) + '...): fix it, then delete the row', () => assert.ok(!has, r.name + ' now carries freshness: remove its gap row'));
});
/* every function that writes books_signed_minor must be in the table (a new reader cannot slip in) */
t('every function writing books_signed_minor is in the table', () => {
  const known = new Set(READERS.map((r) => r.name));
  const names = [];
  log.split('\n').forEach((line, i, all) => {
    if (!/books_signed_minor\s*:/.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (let j = i; j >= 0; j--) { const m = /^(?:async function |function |const )([a-zA-Z]+)/.exec(all[j]); if (m) { names.push(m[1]); break; } }
  });
  const unknown = [...new Set(names)].filter((n) => !known.has(n) && !['emptyBankLine', 'signedFigures'].includes(n));
  assert.deepStrictEqual(unknown, []);
});
console.log(process.exitCode ? 'stored-fact-fresh FAILED' : 'stored-fact-fresh ok (' + pass + ' checks; ' + READERS.filter((r) => !r.fresh).length + ' known gaps)');
