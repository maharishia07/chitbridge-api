'use strict';
// @guard
/**
 * tests/bank-signoff-other-kept.test.cjs - a sign-off and the other kept statements of the same months (lib/bank-rec-signoff.otherStatementsAnswered). No database: the one read is stood in.
 * OWNER     cb-accounting
 * RISK      money
 * HAND: the statement signed runs 16 to 30 Sep 2026; an earlier one of the same account, 1 to 15 Sep, has 3 lines to answer.
 */
const assert = require('assert');
const path = require('path');
const stand = (file, exports) => { const at = require.resolve(path.join(__dirname, '..', 'lib', file)); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
let migrated = true;
stand('schema.js', { hasColumn: async () => migrated, hasTable: async () => migrated });
const Signoff = require('../lib/bank-rec-signoff');

const ACCOUNT = { account_id: 'bank-1' };
const MINE = 'a'.repeat(64),
  OTHER = 'b'.repeat(64);
const file = (from, to, open, more) => Object.assign({ account_id: 'bank-1', from, to, open_lines: open, sha256: OTHER }, more || {});
const signing = { from: '2026-09-16', to: '2026-09-30', keptLookup: MINE };
let ran = 0,
  reads = 0;

async function answer(files, signed, over) {
  const db = { query: async () => (reads++, { rows: [{ files, signed: signed || [] }] }) };
  try {
    await Signoff.otherStatementsAnswered(db, 'shop', ACCOUNT, Object.assign({}, signing, over || {}));
    return null;
  } catch (refusal) {
    return { code: refusal.code, status: refusal.status, words: refusal.message };
  }
}
const same = (got, want, why) => { ran += 1; assert.deepStrictEqual(got, want, why); };
const held = async (files, signed, over) => !!(await answer(files, signed, over));

(async () => {
  const early = file('2026-09-01', '2026-09-15', 3);
  same(await answer([early]), { code: 'BANK_LINES_UNMATCHED', status: 409, words: 'The statement of 1 Sep 2026 to 15 Sep 2026 still has 3 lines to answer, so this month cannot be signed off. Open that statement on the Bank page and answer them under Needs you, then sign off.' }, 'three lines open earlier in the month');
  same(reads, 1, 'one read');
  same(await held([early], [{ account_id: 'bank-1', from: '2026-09-01', to: '2026-09-15' }]), false, 'the earlier one is signed');
  same(await held([early], [{ account_id: 'bank-2', from: '2026-09-01', to: '2026-09-15' }]), true, 'a sign-off of another account does not count');
  same(await held([file('2026-09-01', '2026-09-15', 0)]), false, 'earlier, nothing open');
  same(await held([file('2026-09-20', '2026-09-30', 3)]), false, 'a later statement never holds an earlier one');
  same(await held([file('2026-09-01', '2026-09-15', 3, { account_id: 'bank-2' })]), false, 'another account');
  same(await held([file('2026-08-25', '2026-09-24', 2)], [], { from: '2026-09-25', to: '2026-10-24' }), true, '25th to 24th: the one before shares September');
  same(await held([file('2026-07-25', '2026-08-24', 2)], [], { from: '2026-09-25', to: '2026-10-24' }), true, 'an earlier statement with lines open holds, shared month or not');
  same(await held([file('2026-09-16', '2026-09-30', 2)]), true, 'twin dates, another file: it holds');
  same(await held([file('2026-09-16', '2026-09-30', 2, { sha256: MINE })]), false, 'the statement being signed never holds');
  same(await held([file('2026-09-16', '2026-09-30', 2)], [], { keptLookup: '9f3c' }), false, 'no full fingerprint: known by equal dates');
  same(await held([file('2026-09-01', '2026-09-15', null)]), false, 'never counted: not refused here');
  migrated = false;
  same(await held([early]), false, 'before the columns: as before');
  console.log(ran + ' checks passed (other kept statements)');
})().catch((failure) => { console.log('FAIL ' + failure.message); process.exitCode = 1; });
