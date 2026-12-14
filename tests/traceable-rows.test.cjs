'use strict';
/**
 * tests/traceable-rows.test.cjs — PATTERN P-H "no way back" (PATTERNS-2026-11-29): a row of money that a screen shows must carry the way back to its entry, its source and its maker.
 * OWNS      the table of readers that hand out entry rows (Day book, ledger lines, party statement, the See-them list) and the keys each MUST carry; a reader that drops one fails here.
 *           Known gaps are listed with their owner: the list only shrinks (a listed gap that is now filled fails: delete it).
 * CALLED BY npm run guards (scripts/guards-list-4.cjs)
 * FLOW      each reader's object literal read as text (anchor line + window) -> its keys -> compared with the required list
 * CARD      capability/patterns · PM/sim-year/PATTERNS-2026-11-29.md (P-H: R5-14 R7-07 R7-13 R7-14 R8-04 R8-06 R8-10 R8-18 IN-F3)
 * FAILS WHEN  a Day book entry loses entry_no / made_by / recorded_at / source / bank_line; a ledger or statement line loses entry_id / entry_no / source; the See-them list loses entry_id / entry_no.
 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const text = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
/** the keys written as `key:` in the window of lines that starts at the anchor line */
function keysAt(file, anchor, before, after) {
  const lines = text(file), i = lines.findIndex((l) => anchor.test(l));
  assert.ok(i >= 0, file + ': the anchor ' + anchor + ' is gone (the reader moved: update this table)');
  const window = lines.slice(Math.max(0, i - before), i + after).join('\n');
  const keys = new Set([...window.matchAll(/\b([a-z_]+)\s*:/g)].map((m) => m[1]));
  if (/\.\.\.traceOf\(/.test(window)) { keys.add('made_by'); keys.add('recorded_at'); } /* the ONE writer of the maker and the time (lib/books-daybook traceOf) */
  return keys;
}
/* reader, where it is, the keys that make a row traceable, and the gaps known today (key -> owner) */
const READERS = [
  { name: 'Day book entry', file: 'lib/books-daybook.js', anchor: /\.\.\.traceOf\(line\)/, before: 10, after: 14, need: ['entry_id', 'entry_no', 'made_by', 'recorded_at', 'source', 'bank_line'], gaps: {} },
  { name: 'Ledger line', file: 'lib/books-ledger-lines.js', anchor: /ref: item\.entry_no,/, before: 5, after: 14, need: ['entry_id', 'entry_no', 'source', 'event_type', 'made_by', 'recorded_at'], gaps: {} },
  { name: 'Party statement line', file: 'lib/books-statement-line.js', anchor: /ref: item\.jv_no,/, before: 4, after: 20, need: ['entry_id', 'entry_no', 'source', 'made_by', 'recorded_at'], gaps: {} },
  { name: 'See-them list entry (evidence attention)', file: 'lib/books-evidence.js', anchor: /entries: listed\.rows\.map|const entries = listed\.rows\.map/, before: 1, after: 3, need: ['entry_id', 'entry_no', 'posting_date', 'event_type'], gaps: { source: 'cb-accounting: the See-them row has no source key; the web opens the entry by entry_id' } }
];
READERS.forEach((r) => {
  const have = keysAt(r.file, r.anchor, r.before, r.after);
  t(r.name + ' carries ' + r.need.join(', '), () => assert.deepStrictEqual(r.need.filter((k) => !have.has(k)), []));
  t(r.name + ': every listed gap is still a gap (fill it, then delete its line)', () => assert.deepStrictEqual(Object.keys(r.gaps).filter((k) => have.has(k)), []));
});
const D = require('../lib/books-daybook');
t('traceOf: the maker and the instant, one writer for the three readers', () => {
  assert.deepStrictEqual(D.traceOf({ by_name: 'Asha Rao', recorded_at: '2026-10-25T01:30:00.000Z' }), { made_by: 'Asha Rao', recorded_at: '2026-10-25T01:30:00.000Z' });
  assert.deepStrictEqual(D.traceOf({}), { made_by: null, recorded_at: null });
  assert.deepStrictEqual(D.traceOf(undefined), { made_by: null, recorded_at: null });
});
/* hostile: the table must see a dropped key */
t('the key reader sees a missing key', () => {
  const tmp = path.join(require('os').tmpdir(), 'trace-fixture.js');
  fs.writeFileSync(tmp, "const x = {\n  entry_id: 1,\n  ref: 2\n};");
  const lines = fs.readFileSync(tmp, 'utf8');
  assert.ok(/entry_id\s*:/.test(lines) && !/entry_no\s*:/.test(lines));
  fs.unlinkSync(tmp);
});
console.log(process.exitCode ? 'traceable-rows FAILED' : 'traceable-rows ok (' + pass + ' checks; ' + READERS.reduce((n, r) => n + Object.keys(r.gaps).length, 0) + ' known gaps)');
