/**
 * card-unsettled-todo.test.cjs — the verifier's item (e), reproduced 3 Dec night on SIT AU R4 (Wattle Lane Cafe Pty Ltd), same as V2-06: A$924.00 of card takings sat unsettled
 * for 145 days and only the Bank home said so ("A$924.00 of card takings not yet settled to the bank, the oldest from 12 July 2026 (145 days)"); the To do, Home and Finance said nothing.
 * ONE READER: books-card-clearing.unsettledCard (the Bank home flag, GET /bank/statement-files card_unsettled) now also feeds the owner's To do row `card_not_settled`.
 * HAND      1520 Card clearing, aged 92400 minor AUD since 2026-07-12, 145 days → one row, count 1, names 1520, says 7 days, "12 Jul 2026 (145 days)", opens Bank, items carry 92400 AUD.
 *           Nothing aged (or the read failed) → no row.
 * GUARD     drop the To do's read or its row and this goes red.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const CC = require(path.join(__dirname, '..', 'lib', 'books-card-clearing.js'));
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('   ok   ' + name); };
const rowsOf = (accounts) => { const rows = []; CC.addUnsettledRow((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), accounts); return rows; };
const AGED = [{ account_id: 'a1520', code: '1520', name: 'Card clearing', currency: 'AUD', balance_minor: 92400, aged_minor: 92400, since: '2026-07-12', age_days: 145 }];

(async () => {
  await ok('aged card takings → the To do row card_not_settled, in the Bank home\'s facts', () => {
    const rows = rowsOf(AGED);
    assert.strictEqual(rows.length, 1);
    const row = rows[0];
    assert.strictEqual(row.kind, 'card_not_settled');
    assert.strictEqual(row.count, 1);
    assert.ok(/1520 Card clearing/.test(row.words) && /after 7 days/.test(row.words) && /12 Jul 2026 \(145 days\)/.test(row.words), row.words);
    assert.strictEqual(row.action.screen, 'bank');
    assert.deepStrictEqual(row.items, [{ code: '1520', currency: 'AUD', aged_minor: 92400, since: '2026-07-12', age_days: 145 }]);
  });
  await ok('the other direction: nothing aged → no row', () => {
    assert.strictEqual(rowsOf([]).length, 0);
    assert.strictEqual(rowsOf(null).length, 0);
  });
  await ok('the To do reads THE reader and adds the row; the kind is registered', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-todo.js'), 'utf8');
    assert.ok(/cardUnsettled = await require\('\.\/books-card-clearing'\)\.unsettledOf\(/.test(src), 'readTodoFacts reads unsettledOf');
    assert.ok(/addUnsettledRow\(addRow, read\.cardUnsettled\)/.test(src), 'todo adds the row');
    assert.ok(require(path.join(__dirname, '..', 'lib', 'books-todo.js')).KINDS.includes('card_not_settled'));
    const cc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-card-clearing.js'), 'utf8');
    assert.ok(/unsettledCard\(handle, entity, await require\('\.\/books-store'\)\.accounts\(handle, entity\), shopDay, currency\)/.test(cc), 'the same reader as the Bank home');
  });
  await ok('a failed read leaves the row out, never the To do', async () => {
    const failing = { query: async () => { throw new Error('read failed'); } };
    assert.deepStrictEqual(await CC.unsettledOf(failing, 'e1', '2026-12-03', 'AUD'), []);
  });
  console.log(n + ' passed');
})().catch((err) => { console.error(err); process.exitCode = 1; });
