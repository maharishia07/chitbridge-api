'use strict';
// @type: unit
// @guard
/**
 * tests/bank-answers-tax-kind.test.cjs - bank P1 (17 Dec 2026): a guess carries the tax kind of the SAME past answer, so GET /bank/answers says the rate of the tax line of the entries it counts.
 * HAND FIGURES  made-up: "CITY FUEL 4411" bought twice from the bank with GST (A$55.00 gross: net 5000 + tax 500) = 2 entries at rate 10; "CITY FUEL 4411" once with no GST line = 1 entry, rate null. Same words, same ledger 6350, same source:
 *               they stay TWO rows (10 x2, null x1), never merged to 3, so the device can judge the share of one rate (2 of 3 = 67% < 80%: no kind carried). The same rate in two spellings still merges (1 + 1 = 2).
 * The SQL reads the tax line ON the pack's tax ledger roles (bound $3), never by an account's name, and the route hands those roles in from the shop's pack (books-other-side.taxRolesOf).
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const fs = require('fs'), path = require('path');
const A = require('../lib/bank-answers');
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok  ' + name); };
const row = (narration, rate, n, last) => ({ narration, account_code: '6350', account_name: 'Fuel and oils', side: 'out', source: 'bank_line', tax_rate: rate, n, last_date: last || '2026-11-03' });
t('the same words and ledger at two tax rates (10 and none) stay two rows; the rate rides each row', () => {
  const rows = A.rowsOf([row('CITY FUEL 4411', '10', 2), row('CITY FUEL 4411', null, 1)]);
  assert.deepStrictEqual(rows.map((r) => [r.tax_rate, r.n]).sort((a, b) => b[1] - a[1]), [[10, 2], [null, 1]]);
});
t('two spellings at ONE rate merge (1 + 1 = 2); a numeric string rate reads as a number', () => {
  const rows = A.rowsOf([row('Bank statement 3 Nov 2026: CITY FUEL', '10', 1), row('CITY FUEL', 10, 1)]);
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual([rows[0].n, rows[0].tax_rate], [2, 10]);
});
t('the SQL reads the tax line on the bound pack roles, groups by the rate, and still counts only single P&L-line entries', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-answers.js'), 'utf8');
  const sql = src.slice(src.indexOf('db.query('), src.indexOf('[entityId, account.account_id')).replace(/\s+/g, ' ');
  assert.ok(/ta\.role = ANY\(\$3::text\[\]\)/.test(sql), 'tax line by role, bound');
  assert.ok(/GROUP BY q\.narration.*q\.tax_rate/.test(sql), 'grouped by the rate');
  assert.ok(!/ILIKE|LIKE '%(gst|tax|vat)/i.test(sql), 'never by an account name');
  assert.ok(/\) = 1/.test(sql) && /oa\.nature IN \('expense', 'income'\)/.test(sql));
});
t('the route hands the roles from the shop pack, and the books router passes packOf', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-answers-route.js'), 'utf8'), books = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
  assert.ok(/Answers\.answersRead\(handle, e, account, OtherSide\.taxRolesOf\(deps\.packOf\(req\)\)\)/.test(route));
  assert.ok(/bank-answers-route'\)\(router, \{[^}]*packOf: \(req\) => B\.packOf\(req\.books\)/.test(books));
});
t('Undo line then add again: the derived reference -1005 is the SAME line (place 5), and the feed names live entries only', () => {
  const R = require('../lib/bank-source-ref'), fp = '0123456789abcdef01234567';
  assert.deepStrictEqual(R.bankLineOf('ev:expense:bank:' + fp + '-5'), { fingerprint: fp, place: 5 });
  assert.deepStrictEqual(R.bankLineOf('ev:expense:bank:' + fp + '-1005'), { fingerprint: fp, place: 5, retry: 1 });
  assert.strictEqual(R.bankRefIn('ev:expense:bank:' + fp + '-2005'), 'bank:' + fp + '-5');
  assert.strictEqual(R.bankRefIn('ev:expense:bank:' + fp + '-5'), 'bank:' + fp + '-5');
  const log = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-rec-log.js'), 'utf8');
  assert.ok(/rv\.reverses_entry_id = en\.entry_id\) \/\* a REVERSED entry is no longer the line's entry/.test(log), 'postedBankRefs skips a reversed entry');
});
(async () => {
  let seen;
  await A.answersRead({ query: async (sql, params) => { seen = params; return { rows: [] }; } }, 'e1', { account_id: 'a1' }, new Set(['gst_paid', 'gst_collected']));
  assert.deepStrictEqual(seen, ['e1', 'a1', ['gst_paid', 'gst_collected']]);
  await A.answersRead({ query: async (sql, params) => { seen = params; return { rows: [] }; } }, 'e1', { account_id: 'a1' });
  assert.deepStrictEqual(seen[2], []);
  pass++; console.log('  ok  answersRead binds the entity, the account and the roles (an empty list when the pack has none)');
})().then(() => console.log(pass + ' passed'), (failure) => { console.error(failure); process.exit(1); });
