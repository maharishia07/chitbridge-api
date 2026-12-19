#!/usr/bin/env node
// @guard
// @type: unit
/**
 * page-peek-1133.test.cjs — lib/page-limit.peek: the till's paging shape for every list (REQ-1133, the owner 3 Dec 2026: "use the till as the sample").
 * HAND CASES: limit 3 over 4 rows read -> the first 3, more true, next = the key of the third; over 3 rows -> all 3, more false, next null; over none -> empty, more false; no keyOf -> next null but more still true;
 *   following the cursor to the end gives every row once, in order (250 rows, pages of 100: 100 + 100 + 50, more true, true, false).
 * OWNS      the proof of the one helper a list route calls to say "there is more" without a count query.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW      the statement reads limit + 1 rows ──▶ peek(rows, limit, keyOf) ──▶ { rows, more, next }
 * CARD      28-platform-and-operations/page-limit
 */
'use strict';
const assert = require('assert');
const { peek } = require('../lib/page-limit');
let pass = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { process.exitCode = 1; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
const key = (row) => row.id;

check('one row past the limit: keep the limit, more is true, next is the last kept key', () => {
  assert.deepStrictEqual(peek(rows(4), 3, key), { rows: rows(3), more: true, next: 3 });
});
check('exactly the limit or fewer: all rows, no more, no cursor', () => {
  assert.deepStrictEqual(peek(rows(3), 3, key), { rows: rows(3), more: false, next: null });
  assert.deepStrictEqual(peek([], 3, key), { rows: [], more: false, next: null });
  assert.deepStrictEqual(peek(null, 3, key), { rows: [], more: false, next: null });
});
check('no keyOf: more is still said, the cursor is null (an offset list sends page + 1 itself)', () => {
  const out = peek(rows(4), 3);
  assert.strictEqual(out.more, true); assert.strictEqual(out.next, null);
});
check('following the cursor to the end gives every row once, in order (100 + 100 + 50)', () => {
  const all = rows(250), seen = [], flags = [];
  let from = 0;
  for (let guard = 0; guard < 5; guard++) {
    const page = peek(all.slice(from, from + 101), 100, key);
    seen.push(...page.rows); flags.push(page.more);
    if (!page.more) break;
    from = page.next; /* the cursor is the last id kept = the index of the next row */
  }
  assert.deepStrictEqual(seen.map(key), all.map(key)); assert.deepStrictEqual(flags, [true, true, false]);
});
console.log(process.exitCode ? '\nFAILED' : '\nall ok (' + pass + ')');
