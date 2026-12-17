'use strict';
// @type: unit
// @guard
/**
 * tests/bank-answers.test.cjs - bank flow row 41a (16 Dec 2026): the answers the books hold for a bank account, as the Bank page reads them.
 * HAND FIGURES  made-up: "Bank statement 3 Nov 2026: HARBOUR FUEL 4411" (stored by the Bank sheet) and a plain "HARBOUR FUEL 9021" read the SAME narration words once the lead is gone: two entries in 6350 (n 1 + n 1 = 2, last 2026-11-03).
 *               The read is parameterised on the entity and the bank account ($1, $2) and filters unreversed entries on active expense/income ledgers: read from the SQL text below.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const fs = require('fs'), path = require('path');
const A = require('../lib/bank-answers');
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok  ' + name); };
t('the Bank sheet lead is dropped and two spellings of one narration merge, counted together', () => {
  const rows = A.rowsOf([
    { narration: 'Bank statement 3 Nov 2026: HARBOUR FUEL 4411', account_code: '6350', account_name: 'Fuel and oils', side: 'out', n: 1, last_date: '2026-11-03' },
    { narration: 'HARBOUR FUEL 4411', account_code: '6350', account_name: 'Fuel and oils', side: 'out', n: 1, last_date: '2026-10-01' }
  ]);
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual([rows[0].narration, rows[0].n, rows[0].last_date], ['HARBOUR FUEL 4411', 2, '2026-11-03']);
});
t('the same words answered into two ledgers stay two rows (the device judges the share); the other side stays apart', () => {
  const rows = A.rowsOf([
    { narration: 'CAFE', account_code: '6100', account_name: 'Meals', side: 'out', n: 3, last_date: '2026-11-01' },
    { narration: 'CAFE', account_code: '6200', account_name: 'Staff', side: 'out', n: 1, last_date: '2026-10-01' },
    { narration: 'CAFE', account_code: '4100', account_name: 'Sales', side: 'in', n: 1, last_date: '2026-10-02' }
  ]);
  assert.strictEqual(rows.length, 3);
});
t('an empty narration gives no row, and a row with no tax line carries no rate (bank P1: the rate is the tax line of the same entries, never a kind guessed)', () => {
  const rows = A.rowsOf([{ narration: 'Bank statement 3 Nov 2026: ', account_code: '6350', side: 'out', n: 1 }]);
  assert.strictEqual(rows.length, 0);
  assert.strictEqual(A.rowsOf([{ narration: 'X', account_code: '6350', side: 'out', n: 1, last_date: '2026-11-01' }])[0].tax_rate, null);
});
t('the read is one shop and one bank account, unreversed, on active expense or income ledgers only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-answers.js'), 'utf8');
  for (const part of ['en.entity_id = $1', 'bl.account_id = $2', 'postedFromBankLineSql', 'reverses_entry_id IS NULL', "nature IN ('expense', 'income')", 'NOT pa.is_group', 'active IS NOT FALSE']) assert.ok(src.includes(part), part);
});
t('refusal path: a missing or non-bank account is refused (the books refusal answers), and the read fails closed with no rows', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-answers-route.js'), 'utf8');
  assert.ok(route.includes('bankAccountOf(handle, e, req.query.account, true)'), 'a bank ledger only');
  assert.ok(route.includes('deps.refusalOf(err, req)'), 'a refusal is the books problem answer, never an empty list');
  assert.deepStrictEqual(A.rowsOf(null), []);
});
console.log(pass + ' passed');
