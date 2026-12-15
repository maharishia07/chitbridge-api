'use strict';
// @guard
/**
 * tests/move-in-row-ceiling.test.cjs — MOVEIN-JOURNALS-SCREEN-1 (c): a year of journals (3,000-4,500 lines) is ONE file; every other kind keeps the 2,000-row ceiling.
 *   · general_ledger takes 4,500 rows, refuses 6,001 with its own ceiling named in the sentence
 *   · accounts still refuses 2,001 (the old ceiling, unchanged)
 *   · a file with the headings on row 3 is bounded by the same per-kind ceiling before it is parsed
 * Pure, no database. Run: node tests/move-in-row-ceiling.test.cjs
 */
const assert = require('assert');
const MI = require('../lib/move-in');
const HR = require('../lib/move-in-header-row');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok    ' + name); } catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + String(e.stack || e.message).split('\n').slice(0, 3).join('\n        ')); } };
const ledgerCsv = (n) => 'Date,Account,Debit,Credit\n' + Array.from({ length: n }, (_, i) => '2026-01-01,Sales,' + (i % 2 ? '' : '1.00') + ',' + (i % 2 ? '1.00' : '')).join('\n');
const cellsOf = (kind, csv) => { const parsed = MI.readFile({ csv, kind }); return MI.cells(kind, parsed, MI.guess(kind, parsed.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }))); };

t('the ceilings: 6,000 for the general ledger, 2,000 for every other kind', () => {
  assert.strictEqual(MI.maxRowsOf('general_ledger'), 6000);
  ['accounts', 'contacts', 'items', 'trial_balance', 'open_bills', 'proof_trial_balance'].forEach((kind) => assert.strictEqual(MI.maxRowsOf(kind), 2000, kind));
});
t('a year of journals (4,500 lines) is read whole', () => assert.strictEqual(cellsOf('general_ledger', ledgerCsv(4500)).length, 4500));
t('6,001 journal lines are refused with the journals ceiling in the sentence', () => {
  assert.throws(() => cellsOf('general_ledger', ledgerCsv(6001)), (e) => /6000/.test(e.message) && /split the file/.test(e.message));
});
t('the old ceiling still holds for another kind (2,001 trial balance rows)', () => {
  const csv = 'Account,Debit,Credit\n' + Array.from({ length: 2001 }, () => 'Sales,1.00,').join('\n');
  assert.throws(() => cellsOf('trial_balance', csv), (e) => /2000/.test(e.message));
});
t('headings on row 3: the pre-parse bound uses the kind\'s own ceiling (4,500 passes for journals, refused for accounts)', () => {
  const body = 'Shop,,,\n,,,\nDate,Account,Debit,Credit\n' + ledgerCsv(4500).split('\n').slice(1).join('\n');
  assert.ok(MI.readFile({ csv: body, kind: 'general_ledger', header_row: 3 }).rows.length >= 4500);
  assert.throws(() => MI.readFile({ csv: body, kind: 'accounts', header_row: 3 }), (e) => /2000/.test(e.message));
});
t('headingsOf: blank names are lettered, repeated names numbered, trailing blanks dropped', () => {
  assert.deepStrictEqual(HR.headingsOf(['Date', '', 'Date', 'Debit', '', '']), ['Date', 'Column B', 'Date (2)', 'Debit']);
  assert.deepStrictEqual(HR.headingsOf([]), []);
});
t('rowsUnder: rows keyed by heading, a missing cell is "", an all-blank row is dropped (nothing guessed)', () => {
  const rows = HR.rowsUnder([{ c0: '2026-01-01', c1: 'Sales' }, { c0: ' ', c1: '' }, { c0: '2026-01-02' }], ['Date', 'Account'], ['c0', 'c1']);
  assert.deepStrictEqual(rows, [{ Date: '2026-01-01', Account: 'Sales' }, { Date: '2026-01-02', Account: '' }]);
  assert.deepStrictEqual(HR.rowsUnder([], ['Date'], ['c0']), []);
});
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
