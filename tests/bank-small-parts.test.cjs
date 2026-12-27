/**
 * bank-small-parts.test.cjs — the small parts of two bank files, without a database: what one near entry means for a statement line, and what the last-four-digits door refuses.
 * HAND  a line of 15.00 out on 30 Nov, days { typed: 3, line: 1 }: an entry typed by hand 2 days off is this payment (same_payment); one 4 days off is not; one already offered is not;
 *       an entry claimed by another line of this statement is not; claimed by an unknown line, one account: held_by_line; two accounts: same_payment.
 *       Digits: "1234567" and "12a4" are refused in words (LAST4_INVALID, 400) before anything is read.
 * Run: node tests/bank-small-parts.test.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
// @guard
'use strict';
const path = require('path');
const { nearAnswer, askOf } = require(path.join(__dirname, '..', 'lib', 'bank-line-in-books'));
const { setLast4 } = require(path.join(__dirname, '..', 'lib', 'bank-last4'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const line = { ref: 'bank:abc', account_id: 'a1', side: 'out', amount_minor: 1500, date: '2026-11-30', days: { typed: 3, line: 1 }, statement_refs: ['bank:other'], taken: ['used'] };
const near = (more) => Object.assign({ entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-11-28', kind: 'manual', source_ref: 'manual:typed', gap: 2, claimed_by: null, two_accounts: false }, more);
(async () => {
  const asked = askOf(line);
  ok('a typed entry inside its days is this payment', (nearAnswer(asked, near()) || {}).why === 'same_payment');
  ok('a typed entry outside its days is not', nearAnswer(asked, near({ gap: 4 })) === null);
  ok('an entry already offered in this run is not', nearAnswer(asked, near({ entry_id: 'used' })) === null);
  ok('another line of this statement has its own entry', nearAnswer(asked, near({ claimed_by: 'bank:other' })) === null);
  ok('claimed by a line not known here: held', (nearAnswer(asked, near({ claimed_by: 'bank:x', gap: 1 })) || {}).why === 'held_by_line');
  ok('claimed, but between two accounts: the other side', (nearAnswer(asked, near({ claimed_by: 'bank:x', gap: 1, two_accounts: true })) || {}).why === 'same_payment');
  let refused = null;
  try { askOf(Object.assign({}, line, { amount_minor: 0 })); } catch (failure) { refused = failure; }
  ok('a line without money is the caller\'s fault', !!refused);
  for (const digits of ['1234567', '12a4', 1234, '']) {
    const failure = await setLast4(() => { throw new Error('read'); }, 'e', { account_id: 'a1', last4: digits }).then(() => null, (err) => err);
    ok('refused before anything is read: ' + JSON.stringify(digits), !!failure && failure.code === 'LAST4_INVALID' && failure.status === 400, failure && failure.message);
  }
  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})();
