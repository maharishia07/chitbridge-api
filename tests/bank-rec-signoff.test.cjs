/**
 * tests/bank-rec-signoff.test.cjs - the checks a bank sign-off passes before it is stored (lib/bank-rec-signoff.js, split out of bank-rec-log in develop clean-up 2).
 * Every refusal keeps its code, status and words; a valid body is read into figures. Pure: no database.
 * MIN fail-closed: a body that does not add up, names no hash or ends before it starts is refused and nothing is read on.
 * Run: node tests/bank-rec-signoff.test.cjs
 */
'use strict';
const plain = require('assert');
let checks = 0; /* the guard runner reads the last "<n> checks" */
const assert = new Proxy(plain, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { checks++; return target[key](...args); } : target[key]) });
const S = require('../lib/bank-rec-signoff');
const fileHash = (value) => (/^[0-9a-f]{64}$/.test(String(value || '')) ? String(value) : null);
const HASH = 'a'.repeat(64);
const good = { currency: 'INR', period_from: '2026-10-01', period_to: '2026-10-31', opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, exceptions_minor: 0, difference_minor: 0, file_hash: HASH };
const refused = (body, code) => {
  try { S.readStatement(body, 'INR', fileHash); } catch (error) { assert.strictEqual(error.code, code, JSON.stringify(error.message)); assert.ok(error.refused, 'a refusal in words'); return error; }
  assert.fail('should have been refused: ' + code);
};
const read = S.readStatement(good, 'INR', fileHash);
assert.deepStrictEqual([read.from, read.to, read.hash, read.figures, read.statementTo, read.openLines], ['2026-10-01', '2026-10-31', HASH, [100000, 150000, 150000, 0], null, null], 'a valid body is read as carried');
assert.strictEqual(refused(Object.assign({}, good, { currency: 'USD' }), 'CURRENCY_MISMATCH').status, 409, 'another currency is refused 409');
assert.strictEqual(refused(Object.assign({}, good, { period_from: 'x' }), 'DATE_INVALID').status, 400, 'a bad date is refused 400');
assert.strictEqual(refused(Object.assign({}, good, { period_to: '2026-09-01' }), 'BOOKS_REFUSED').status, undefined, 'a period that ends before it starts is refused');
assert.ok(/whole number/.test(refused(Object.assign({}, good, { opening_minor: 1.5 }), 'BOOKS_REFUSED').message), 'a fraction of a minor unit is refused');
assert.ok(/hash is needed/.test(refused(Object.assign({}, good, { file_hash: 'nope' }), 'BOOKS_REFUSED').message), 'no hash, refused');
assert.ok(/do not add up/.test(refused(Object.assign({}, good, { closing_bank_minor: 999 }), 'BANK_FIGURES_DONT_ADD').message), 'figures that do not add up are refused in words');
const diff = refused(Object.assign({}, good, { closing_bank_minor: 157500, difference_minor: 7500, unmatched_lines: 0 }), 'BANK_SIGNOFF_DIFFERENCE');
assert.ok(diff.status === 409 && /differ by .*75/.test(diff.message), 'RULEQ-4: a month with a bank/books difference is refused 409 BANK_SIGNOFF_DIFFERENCE naming the amount');
/* moneyfmt (29 Nov): the refusal writes the figure as the web does: the currency's symbol and its own digits (STEERING 3b: one reader per fact) */
for (const [cur, words] of [['AUD', 'A$75.00'], ['INR', '₹75.00'], ['AED', 'AED 75.00']]) {
  let said = '';
  try { S.readStatement(Object.assign({}, good, { currency: cur, closing_bank_minor: 157500, difference_minor: 7500, unmatched_lines: 0 }), cur, fileHash); } catch (error) { said = error.message; }
  assert.ok(said.includes('differ by ' + words + '.'), cur + ' refusal reads ' + words + ': ' + said);
}
assert.ok(S.readStatement(Object.assign({}, good, { closing_bank_minor: 157500, exceptions_minor: 7500 }), 'INR', fileHash), 'timing items that explain the whole gap still sign off');
assert.strictEqual(refused(Object.assign({}, good, { unmatched_lines: 2 }), 'BANK_LINES_UNMATCHED').status, 409, 'unmatched lines refuse the sign-off');
assert.strictEqual(refused(Object.assign({}, good, { statement_end: '2026-10-15' }), 'BANK_SIGNOFF_PAST_STATEMENT').status, 409, 'a day past the statement is refused');
assert.strictEqual(S.readStatement(Object.assign({}, good, { unmatched_lines: 0, statement_end: '2026-10-31' }), 'INR', fileHash).openLines, 0, 'zero open lines is kept as 0');
console.log('bank-rec-signoff: ok · ' + checks + ' checks');
