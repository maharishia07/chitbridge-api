/**
 * tests/bank-marks-repeat.test.cjs - lane BNK-new-4 (14 Dec 2026): a mark sent again (the page retries a failed send) is not a second row and changes no figure.
 * // @guard
 * BEFORE: appendMarks wrote one row per mark sent, always (lib/bank-rec-log.js, one INSERT of every mark in the body), so a retry wrote a duplicate row (a note twice, an accept twice).
 * NOW: each mark is compared with the newest mark of its line; an equal one answers that row and writes nothing. Hand cases (one bank account, one line key K):
 *   1 accept J-12 on K, then the SAME accept again (a retry): one row; the second answer is the first row (same seq).     RED before the fix: two rows.
 *   2 the same note twice in ONE body: one row.                                                                       RED before.
 *   3 accept J-12 on K, then a DIFFERENT accept (J-13) on K: two rows (newest wins, as before).                       GREEN before and after.
 *   4 accept J-12, undo, accept J-12 again: three rows (the repeat is not adjacent, so it is a real re-accept).         GREEN before and after.
 *   5 the same accept on ANOTHER line key: a new row.                                                                 GREEN before and after.
 * LIMIT (named): two identical requests that arrive at the same instant both read "nothing yet" and may write two equal rows; newest-wins reads the same, and only a unique index (a migration) would close it. Not tested: no database.
 * Run: node tests/bank-marks-repeat.test.cjs   (exit 1 while a red case is red)
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path'), assert = require('assert');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n + '.js'));
const BRL = lib('bank-rec-log'), schema = lib('schema');
const E = { SHOP: '11111111-1111-4111-8111-111111111111', ACC: '22222222-2222-4222-8222-222222222222' };
const ACCOUNT = { account_id: E.ACC, code: '1510', name: 'Bank', role: 'bank', is_group: false };
schema.hasTable = async () => true; schema.hasColumn = async () => true;
const log = []; /* the fake bank_rec_log: rows in seq order */
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) {
    const made = [];
    for (let at = 0; at < args.length; at += 15) { /* 15 args per mark: 12 plus the acting stamp's three (the fake database has every column) */
      const row = { seq: String(log.length + 1), kind: 'mark', line_key: args[at + 3], act: args[at + 4], how: args[at + 5], entry_ids: args[at + 6], chit_ids: args[at + 7], note: args[at + 8], attach_ref: args[at + 9], file_hash: args[at + 10], made_by: args[at + 11], made_at: '2026-12-14' };
      log.push(row); made.push(row);
    }
    return { rows: made };
  }
  if (/DISTINCT ON \(line_key\)/.test(sql) && /FROM bank_rec_log/.test(sql)) { /* the newest mark of each given line key */
    const keys = args[2], newest = new Map();
    for (const row of log) if (keys.includes(row.line_key)) newest.set(row.line_key, row);
    return { rows: Array.from(newest.values()) };
  }
  if (/FROM identities|FROM information_schema|pg_/.test(sql)) return { rows: [] };
  throw new Error('unexpected: ' + sql.slice(0, 90));
} };
const send = (marks) => BRL.appendMarks(db, E.SHOP, ACCOUNT, { file_hash: 'f'.repeat(64), marks }, E.SHOP);
const accept = (key, ...entries) => ({ act: 'accept', key, how: 'matched', ledger: entries });
const fails = [];
let checks = 0;
const run = async (name, fn) => { checks++; log.length = 0; try { await fn(); console.log('  ok   ' + name); } catch (error) { fails.push(name.split(' ')[0]); console.log('  RED  ' + name + ' :: ' + String(error.message).slice(0, 160)); } };
(async () => {
  await run('1 the same accept sent again (a retry): one row, the second answer is the first row', async () => {
    const first = await send([accept('bank:K-1', 'J-12')]), again = await send([accept('bank:K-1', 'J-12')]);
    assert.strictEqual(log.length, 1, 'one row, not ' + log.length); assert.strictEqual(String(again[0].seq), String(first[0].seq), 'the answer is the first row');
  });
  await run('2 the same note twice in one body: one row', async () => { await send([{ act: 'note', key: 'bank:K-2', text: 'chased the supplier' }, { act: 'note', key: 'bank:K-2', text: 'chased the supplier' }]); assert.strictEqual(log.length, 1, 'one row, not ' + log.length); });
  await run('3 a DIFFERENT accept on the same line: two rows (newest wins)', async () => { await send([accept('bank:K-1', 'J-12')]); await send([accept('bank:K-1', 'J-13')]); assert.strictEqual(log.length, 2); });
  await run('4 accept, undo, accept again: three rows', async () => { await send([accept('bank:K-1', 'J-12')]); await send([{ act: 'undo', key: 'bank:K-1' }]); await send([accept('bank:K-1', 'J-12')]); assert.strictEqual(log.length, 3, 'three rows, not ' + log.length); });
  await run('5 the same accept on another line key: a new row', async () => { await send([accept('bank:K-1', 'J-12')]); await send([accept('bank:K-9', 'J-12')]); assert.strictEqual(log.length, 2); });
  console.log('bank-marks-repeat: ' + (checks - fails.length) + ' green, ' + fails.length + ' red [' + fails.join(' ') + '] · ' + checks + ' checks');
  process.exitCode = fails.length ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
