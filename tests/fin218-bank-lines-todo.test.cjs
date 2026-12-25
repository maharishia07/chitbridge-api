/* tests/fin218-bank-lines-todo.test.cjs — FIN-218: the open bank lines are one To do row, counted from the kept files.
 * HAND: account A keeps July (signed), August 4 open, September never counted; account B keeps August 3 open (signed only to 15 Aug, so still open) and July 0.
 *       open = 4 + 3 = 7, one file not counted. */
// @guard
'use strict';
const assert = require('assert');
const { openOf, addBankLines, lineCounts } = require('../lib/books-todo-bank-lines');
const file = (account_id, month, open_lines) => ({ account_id, from: '2026-' + month + '-01', to: '2026-' + month + '-28', open_lines });
const files = [file('A', '07', 9), file('A', '08', 4), file('A', '09', null), file('B', '07', 0), file('B', '08', 3)];
const signed = [{ account_id: 'A', from: '2026-07-01', to: '2026-07-14' }, { account_id: 'A', from: '2026-07-15', to: '2026-07-31' }, { account_id: 'B', from: '2026-08-01', to: '2026-08-15' }];

const counts = openOf(files, signed);
assert.deepStrictEqual(counts, { open: 7, uncounted: 1, accounts: [{ account_id: 'A', open_lines: 4, uncounted: 1 }, { account_id: 'B', open_lines: 3, uncounted: 0 }] });
console.log('ok  the unsigned files are added over the accounts: 7 open, 1 not counted; July of A is signed in two parts');

const rows = [];
const add = (kind, count, words) => rows.push([kind, count, words]);
addBankLines(add, counts);
addBankLines(add, openOf([file('A', '08', null)], []));
addBankLines(add, openOf([file('A', '08', 0)], []));
addBankLines(add, null);
assert.deepStrictEqual(rows, [
  ['bank_lines', 7, '7 bank lines are still to answer. 1 statement has lines not counted yet. Open Bank and answer them.'],
  ['bank_lines', 1, '1 statement has lines not counted yet. Open Bank and read it.']
]);
console.log('ok  a file never counted is said, never 0; nothing open and all counted gives no row');

(async () => {
  const schema = require('../lib/schema'), asked = [];
  schema.hasColumn = async () => true; schema.hasTable = async () => true;
  const got = await lineCounts({ query: async (sql, args) => { asked.push([sql, args]); return { rows: [{ files: [file('A', '08', 2)], signed: null }] }; } }, 'e-1');
  assert.deepStrictEqual([got.open, asked.length, asked[0][1]], [2, 1, ['e-1']]);
  assert.ok(/f\.entity_id = \$1/.test(asked[0][0]) && /b\.entity_id = \$1/.test(asked[0][0]), 'both reads are of this shop only');
  console.log('ok  one read, both halves bound to the shop');
  const File = require('../lib/bank-statement-file'), listTerm = await File.openLinesTerm();
  assert.ok(File.NEWEST_OPEN_LINES.includes("event IN ('counted', 'undone')"), 'an undo ends the count before it');
  assert.ok(listTerm.includes(File.NEWEST_OPEN_LINES) && asked[0][0].includes(File.NEWEST_OPEN_LINES), 'the Bank list and the To do read the count by the one piece of SQL');
  assert.ok(/ORDER BY f\.period_from DESC, f\.seq DESC LIMIT 500/.test(asked[0][0]), 'over 500 files the newest are kept');
  console.log('ok  counted 0 then undone reads as not counted, in the To do and in the Bank list alike');
  await assert.rejects(lineCounts({ query: async () => { throw new Error('no read'); } }, 'e-1'), /no read/);
  console.log('ok  fail-closed: a read that fails is an error, never a count of 0');
  assert.ok(require('../lib/books-todo').KINDS.includes('bank_lines'));
  console.log('ok  the kind is listed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
