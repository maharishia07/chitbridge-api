'use strict';
// @type: unit
// @guard
/**
 * tests/bank-answers-history.test.cjs - bank guesses lane (17 Dec 2026): GET /bank/answers reads ALL entries of the account, each row saying its source.
 * HAND FIGURES (made up): "CITY FUEL 4411" posted from a statement line once (n 1, source bank_line) and "CITY FUEL 4411" moved in as history twice (n 2, source history), both ledger 6350 out:
 *   the two sources stay TWO rows (1 and 2), never merged into 3, so the device can say which part is history. The same words in the same source in two spellings still merge (1 + 1 = 2).
 * The SQL must not filter on postedFromBankLineSql (that was the narrow read) but must select it as `source`, and an entry with two expense/income lines must vote for none.
 */
const assert = require('assert');
const fs = require('fs'), path = require('path');
const A = require('../lib/bank-answers');
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok  ' + name); };
const row = (narration, source, n) => ({ narration, account_code: '6350', account_name: 'Fuel and oils', side: 'out', source, n, last_date: '2026-11-03' });
t('bank-line and history rows of the same words stay apart; the source rides each row', () => {
  const rows = A.rowsOf([row('CITY FUEL 4411', 'bank_line', 1), row('CITY FUEL 4411', 'history', 2)]);
  assert.deepStrictEqual(rows.map((r) => [r.source, r.n]).sort(), [['bank_line', 1], ['history', 2]]);
});
t('two spellings in one source merge (1 + 1 = 2); an unknown source reads as history', () => {
  const rows = A.rowsOf([row('Bank statement 3 Nov 2026: CITY FUEL', 'history', 1), row('CITY FUEL', 'history', 1), row('X', undefined, 1)]);
  assert.strictEqual(rows.find((r) => r.narration === 'CITY FUEL').n, 2);
  assert.strictEqual(rows.find((r) => r.narration === 'X').source, 'history');
});
t('the SQL reads every entry (no bank-line filter), selects the source, and counts only single-P&L-line entries', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-answers.js'), 'utf8');
  const sql = src.slice(src.indexOf('db.query('), src.indexOf('[entityId, account.account_id]'));
  assert.ok(/AS source/.test(sql), 'source selected');
  assert.ok(!/AND \$\{postedFromBankLineSql\('en'\)\} AND/.test(sql), 'no bank-line WHERE filter');
  assert.ok(/\) = 1/.test(sql) && /oa\.nature IN \('expense', 'income'\)/.test(sql), 'one P&L line only');
});
console.log(pass + ' passed');
