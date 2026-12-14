'use strict';
/**
 * tests/bank-rec-marks.test.cjs - lib/bank-rec-marks.js on its own (BNK-new-4, 14 Dec 2026): when is a mark "the same again", and which marks of a body are written.
 * // @guard
 * MIN unit-per-rule · MIN fail-closed · MIN refusal-path (the module refuses nothing itself: a mark it cannot prove equal is WRITTEN, and an empty list writes nothing, never a blank row)
 * Hand cases (one account, fake db: newestMarks' one read answers `rows`):
 *   1 sameMark: every field equal (an absent field equals null, an empty list equals none) -> true; any one field different -> false.
 *   2 marksToWrite: the newest row of the line equals the mark -> nothing to write, the answer is that row.
 *   3 marksToWrite: a different mark on the line -> written (newest wins).
 *   4 marksToWrite: the same mark twice in one body -> ONE write, both answers point at it.
 *   5 marksToWrite with no marks -> nothing to write, an empty plan (the INSERT itself is lib/bank-rec-log.js insertMarks, tested with appendMarks in bank-marks-repeat.test.cjs).
 * Run: node tests/bank-rec-marks.test.cjs
 */
const Marks = require('../lib/bank-rec-marks');
let pass = 0, fail = 0;
const eq = (name, ok, say) => { ok ? pass++ : fail++; console.log((ok ? '   ok   ' : '   FAIL ') + name + (ok ? '' : '  ' + say)); };
const account = { account_id: 'a1' };
const mark = (extra) => Object.assign({ key: 'K', act: 'accept', how: 'matched', entry_ids: ['J-12'], chit_ids: [] }, extra || {});
const dbWith = (rows) => ({ calls: 0, query(sql) { this.calls++; return Promise.resolve({ rows }); } });
const row = (extra) => Object.assign({ line_key: 'K', act: 'accept', how: 'matched', note: null, attach_ref: null, file_hash: 'h', entry_ids: ['J-12'], chit_ids: [], seq: 7 }, extra || {});

(async () => {
  eq('1 sameMark: equal fields, absent = null, empty list = none', Marks.sameMark(row({ how: undefined, entry_ids: undefined }), { act: 'accept', how: null, note: undefined, attach_ref: null, file_hash: 'h', entry_ids: [], chit_ids: undefined }), '');
  eq('1 sameMark: one field different (the entry) -> not the same', !Marks.sameMark(row(), Object.assign({}, mark(), { file_hash: 'h', entry_ids: ['J-13'] })), '');
  eq('1 sameMark: a note text different -> not the same', !Marks.sameMark(row({ note: 'a' }), Object.assign({}, mark(), { file_hash: 'h', note: 'b' })), '');
  const kept = row();
  const same = await Marks.marksToWrite(dbWith([kept]), 'e', account, [mark()], 'h', 'seq');
  eq('2 an equal repeat writes nothing and answers the kept row', same.fresh.length === 0 && same.plan[0].row === kept, JSON.stringify(same.plan));
  const other = await Marks.marksToWrite(dbWith([kept]), 'e', account, [mark({ entry_ids: ['J-13'] })], 'h', 'seq');
  eq('3 a different mark on the line is written', other.fresh.length === 1 && other.plan[0].at === 0, JSON.stringify(other));
  const twice = await Marks.marksToWrite(dbWith([]), 'e', account, [mark(), mark()], 'h', 'seq');
  eq('4 the same mark twice in one body is ONE write', twice.fresh.length === 1 && twice.plan[0].at === 0 && twice.plan[1].at === 0, JSON.stringify(twice));
  const unsure = await Marks.marksToWrite(dbWith([row({ file_hash: 'other' })]), 'e', account, [mark()], 'h', 'seq');
  eq('4b a mark that differs only in the file hash is written (when unsure, write)', unsure.fresh.length === 1, JSON.stringify(unsure));
  const none = await Marks.marksToWrite(dbWith([]), 'e', account, [], 'h', 'seq');
  eq('5 no marks: nothing to write, an empty plan', none.fresh.length === 0 && none.plan.length === 0, JSON.stringify(none));
  console.log(pass + fail + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
