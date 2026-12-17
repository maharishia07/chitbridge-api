/**
 * hc-journal-lines-chunked.test.cjs — the hard-cases walk (docs #281, P2): a journal entry with more than 4,368 lines answered HTTP 500 in every country (sit-in: 4,368 → 200, 4,370 → 500).
 * CAUSE     lib/books-store.js insertLines built ONE INSERT with 15 bind values per line; Postgres takes at most 65,535 (4,369 × 15 = 65,535).
 * HAND      4,370 lines → 5 INSERTs (1,000 · 1,000 · 1,000 · 1,000 · 370), each ≤ 65,535 values, every line once and in line_no order, all on the caller's handle
 *           (the posting transaction; the b904 balance check is deferred to COMMIT). 1 line → 1 INSERT. Both shapes: 15 columns (after b392) and 12 (before).
 * GUARD     put the single INSERT back and the 4,370-line case sends 65,550 values in one statement: red.
 */
'use strict';
const assert = require('assert');
const path = require('path');
const schema = require(path.join(__dirname, '..', 'lib', 'schema.js'));
let fxColumns = true;
schema.hasColumn = async (table, column) => (column === 'offer_id' || column === 'tax_code' ? false : fxColumns); /* fxLinesReady reads schema.hasColumn('journal_line', 'txn_currency') at call time; the offer_id column (b928, MK-C) is not part of these shapes */
const S = require(path.join(__dirname, '..', 'lib', 'books-store.js'));
const MAX_BINDS = 65535;
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('   ok   ' + name); };
const linesOf = (count) => Array.from({ length: count }, (_, i) => ({ line_no: i + 1, account_id: 'a' + (i % 7), dr_minor: i % 2 ? 0 : 100, cr_minor: i % 2 ? 100 : 0, currency: 'AUD' }));
function fakeDb() {
  const sent = [];
  return { sent, query: async (sql, args) => { sent.push({ sql, args }); return { rows: [] }; } };
}
/** the line_no of every row the INSERTs carried, in order (line_no is the 3rd value of each row) */
const lineNosOf = (sent, columns) => [].concat(...sent.map((q) => q.args.filter((_, i) => i % columns === 2)));

(async () => {
  for (const [columns, fx] of [[15, true], [12, false]]) {
    await ok(columns + ' columns: 4,370 lines → 5 INSERTs, each under the 65,535 limit, every line once and in order', async () => {
      fxColumns = fx;
      const db = fakeDb();
      await S.insertLines(db, 'e1', 'entry1', linesOf(4370));
      assert.strictEqual(db.sent.length, 5);
      db.sent.forEach((q) => assert.ok(q.args.length <= MAX_BINDS && /^\s*INSERT INTO journal_line/.test(q.sql), String(q.args.length)));
      assert.deepStrictEqual(db.sent.map((q) => q.args.length / columns), [1000, 1000, 1000, 1000, 370]);
      assert.deepStrictEqual(lineNosOf(db.sent, columns), linesOf(4370).map((l) => l.line_no));
      db.sent.forEach((q) => assert.strictEqual((q.sql.match(/\$/g) || []).length, q.args.length, 'every placeholder has its value'));
    });
  }
  await ok('the other direction: 1 line → 1 INSERT; 0 lines → nothing written', async () => {
    fxColumns = true;
    const db = fakeDb();
    await S.insertLines(db, 'e1', 'entry1', linesOf(1));
    assert.strictEqual(db.sent.length, 1);
    const none = fakeDb();
    await S.insertLines(none, 'e1', 'entry1', []);
    assert.strictEqual(none.sent.length, 0);
  });
  console.log(n + ' passed');
})().catch((err) => { console.error(err); process.exitCode = 1; });
