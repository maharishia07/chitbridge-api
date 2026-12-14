// @guard
/**
 * tests/bank-signoff-figure-missing.test.cjs - lane signoff-missing (Athi 14 Dec 2026 14:31: "If not value, we should not treat it as zero, but have to ask and confirm the value."):
 * a bank sign-off is never made on a figure nobody gave. Pure: no database (lib/bank-rec-signoff.js readStatement and timingMustBeReal, the entries scripted).
 * MIN fail-closed: a missing outstanding figure, a line without an amount, a malformed list are all refused in words and nothing is read on; a given 0 is an answer and passes.
 * MIN unit-per-rule: one case per way the figure can be missing (absent, null as a lost NaN, a named line without an amount, a ledger entry without an amount).
 * Hand cases (INR, one account, October 2026):
 *   1 no exceptions_minor in the body              RED before: read as 0 and signed        -> 409 BANK_FIGURES_DONT_ADD saying how much is outstanding is missing and that nothing is sent as 0
 *   2 exceptions_minor null (the page's NaN)       RED before                              -> the same refusal
 *   3 exceptions_minor 0 given                     GREEN before and after                  -> signs as before
 *   4 exceptions_missing with one line             RED before: not looked at               -> 409 naming the date and the name of the line
 *   5 exceptions_missing with four lines           RED before                              -> names three and "1 more"
 *   6 exceptions_missing [] and absent             GREEN before and after                  -> reads
 *   7 exceptions_missing malformed (not a list, 51 lines, side "x", a name that is an object, a date that is not a day) -> refused in words, text only
 *   8 a name with line breaks and 300 characters   -> echoed as one short plain line
 *   9 a listed ledger entry whose amount is not a number (the verifier says net null) -> 409 BANK_FIGURES_DONT_ADD naming the entry, never read as 0   RED before
 * Run: node tests/bank-signoff-figure-missing.test.cjs
 */
'use strict';
const plain = require('assert');
let checks = 0;
const assert = new Proxy(plain, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { checks++; return target[key](...args); } : target[key]) });
const S = require('../lib/bank-rec-signoff');
const fileHash = (value) => (/^[0-9a-f]{64}$/.test(String(value || '')) ? String(value) : null);
const good = { currency: 'INR', period_from: '2026-10-01', period_to: '2026-10-31', opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, exceptions_minor: 0, difference_minor: 0, file_hash: 'a'.repeat(64) };
const without = (body, key) => { const copy = Object.assign({}, body); delete copy[key]; return copy; };
const refusedWith = (body, code) => {
  try { S.readStatement(body, 'INR', fileHash); } catch (error) { assert.strictEqual(error.code, code, JSON.stringify(error.message)); assert.ok(error.refused, 'a refusal in words'); return error; }
  return assert.fail('should have been refused: ' + code);
};
const line = (extra) => Object.assign({ side: 'bank', id: 'L1', date: '2026-10-12', name: 'Cheque 114' }, extra || {});
(async () => {
  const absent = refusedWith(without(good, 'exceptions_minor'), 'BANK_FIGURES_DONT_ADD');
  assert.ok(absent.status === 409 && /how much is outstanding/.test(absent.message) && /sent as 0/.test(absent.message) && /nothing was saved/.test(absent.message), 'case 1: ' + absent.message);
  assert.ok(absent.message.split(/[.;]\s/).every((sentence) => sentence.split(/\s+/).length <= 30), 'case 1: each sentence is at most 30 words');
  refusedWith(Object.assign({}, good, { exceptions_minor: null }), 'BANK_FIGURES_DONT_ADD');
  assert.ok(S.readStatement(good, 'INR', fileHash), 'case 3: a given 0 is an answer and signs');
  const one = refusedWith(Object.assign({}, good, { exceptions_missing: [line()] }), 'BANK_FIGURES_DONT_ADD');
  assert.ok(one.status === 409 && /One line has no amount: 2026-10-12 Cheque 114\./.test(one.message) && /nothing was saved/.test(one.message), 'case 4: ' + one.message);
  const four = refusedWith(Object.assign({}, good, { exceptions_missing: [line(), line({ id: 'L2', name: 'Fee' }), line({ side: 'books', id: 'E3', name: 'Rent', date: '2026-10-20' }), line({ id: 'L4', name: 'Fourth' })] }), 'BANK_FIGURES_DONT_ADD');
  assert.ok(/4 lines have no amount: 2026-10-12 Cheque 114, 2026-10-12 Fee, 2026-10-20 Rent and 1 more\./.test(four.message), 'case 5: ' + four.message);
  assert.ok(S.readStatement(Object.assign({}, good, { exceptions_missing: [] }), 'INR', fileHash), 'case 6: an empty list reads');
  assert.ok(S.readStatement(good, 'INR', fileHash), 'case 6: an absent list reads (an older page names none)');
  for (const bad of ['text', {}, new Array(51).fill(line()), [line({ side: 'x' })], [line({ name: { a: 1 } })], [line({ date: 'last week' })], ['a line'], [null]]) {
    const refusal = refusedWith(Object.assign({}, good, { exceptions_missing: bad }), 'BOOKS_REFUSED');
    assert.ok(/exceptions_missing/.test(refusal.message), 'case 7: names the field: ' + refusal.message);
  }
  const rude = refusedWith(Object.assign({}, good, { exceptions_missing: [line({ name: 'Rent\n\u0007<script>' + 'x'.repeat(300) })] }), 'BANK_FIGURES_DONT_ADD');
  assert.ok(!/[\n\u0007]/.test(rude.message) && rude.message.length < 400, 'case 8: one short plain line (' + rude.message.length + ' characters)');
  /* case 9: the proof reads the ledger itself; an entry whose amount is not a number is never read as 0 */
  const keep = [S.outstandingOf, S.previousOf];
  const ID = '11111111-1111-4111-8111-111111111111';
  S.outstandingOf = async () => [{ entry_id: ID, entry_no: 'JV-114', net_minor: null, posting_date: '2026-10-05', created_at: '2026-10-05T10:00:00Z', reversed: false, marked: false }];
  S.previousOf = async () => null;
  try {
    let said = null;
    try { await S.timingMustBeReal({}, 'e', { account_id: 'a' }, '2026-10-31', 'INR', Object.assign({}, good, { timing_items: [{ entry_id: ID }] })); } catch (error) { said = error; }
    assert.ok(said && said.code === 'BANK_FIGURES_DONT_ADD' && said.status === 409 && /JV-114/.test(said.message) && /no amount/.test(said.message), 'case 9: ' + (said && said.message));
  } finally { [S.outstandingOf, S.previousOf] = keep; }
  console.log('bank-signoff-figure-missing: ok · ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
