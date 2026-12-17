'use strict';
// @type: unit
// @guard
/**
 * tests/bank-line-readd.test.cjs - bank P1 (17 Dec 2026, b947): add a bank line, Undo line, add it again -> a FRESH entry under the SAME reference, never "1 added" with nothing posted.
 * HAND FIGURES  made-up: line bank:0123456789abcdef01234567-5 posted as entry MJ/1, reversed by MJ/2. Added again: the event is generation 1 (one entry already under the reference), same source_ref.
 *               Posted, reversed, posted again (gen 1) and reversed again: the third try is generation 2. A line never reversed: a repeat is a replay (duplicate, no new entry).
 *               An INVOICE reference (chit:<id>) whose entry was reversed is NOT posted again (a cancelled bill must not come back); before b947 has run nothing posts again either.
 * Fail-closed: before b947 has run the column is unavailable, so a repeat is refused as a replay (reversed: true) and nothing posts again.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
let pass = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('  ok  ' + name); });
const schemaPath = require.resolve('../lib/schema');
let migrated = true;
require.cache[schemaPath] = { id: schemaPath, filename: schemaPath, loaded: true, exports: { hasColumn: async (table, column) => migrated && table === 'journal_entry' && column === 'source_gen' } };
const Dup = require('../lib/books-duplicate'), Gen = require('../lib/books-source-gen');
const REF = 'ev:expense:bank:0123456789abcdef01234567-5';
const reversed = (tries) => ({ entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-12-01', reversal_entry_no: 'MJ/2', tries });
const live = { entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-12-01', reversal_entry_no: null, tries: 1 };

(async () => {
  await t('a reversed bank line posts again: generation 1, the SAME source_ref, onSeen not asked about the old body', async () => {
    const ev = { type: 'expense', source_ref: REF }; let asked = 0;
    const out = await Dup.replayOf({}, reversed(1), ev, { onSeen: async () => { asked++; } }, '2026-12-01');
    assert.strictEqual(out, null);
    assert.strictEqual(ev.source_gen, 1);
    assert.strictEqual(ev.source_ref, REF);
    assert.strictEqual(asked, 0);
  });
  await t('posted, reversed, posted again, reversed: the next try is generation 2', async () => {
    const ev = { type: 'expense', source_ref: REF };
    assert.strictEqual(await Dup.replayOf({}, reversed(2), ev, null, 'd'), null);
    assert.strictEqual(ev.source_gen, 2);
  });
  await t('a line that was never reversed is a replay: duplicate, no generation', async () => {
    const ev = { type: 'expense', source_ref: REF };
    const out = await Dup.replayOf({}, live, ev, null, '2026-12-01');
    assert.strictEqual(out.duplicate, true);
    assert.strictEqual(out.entry_no, 'MJ/1');
    assert.strictEqual(ev.source_gen, undefined);
  });
  await t('an invoice reference whose entry was reversed is NOT posted again (still answered reversed: true)', async () => {
    const ev = { type: 'sale_invoice', source_ref: 'chit:11111111-1111-1111-1111-111111111111' };
    const out = await Dup.replayOf({}, reversed(1), ev, null, 'd');
    assert.strictEqual(out.reversed, true);
    assert.strictEqual(ev.source_gen, undefined);
  });
  await t('a reversal event never re-posts, and a pay: reference is not a bank-line reference', async () => {
    assert.strictEqual(await Gen.repostable(reversed(1), { type: 'reversal', source_ref: REF }), false);
    assert.strictEqual(await Gen.repostable(reversed(1), { type: 'payment_received', source_ref: 'pay:1' }), false);
  });
  await t('before b947 has run nothing posts again: the old answer (reversed: true) stands', async () => {
    migrated = false;
    const ev = { type: 'expense', source_ref: REF };
    const out = await Dup.replayOf({}, reversed(1), ev, null, 'd');
    assert.strictEqual(out.reversed, true);
    assert.strictEqual((await Gen.column({ source_gen: 1 }, [])).columns, '');
    migrated = true;
  });
  await t('the insert column: only a generation above 0 writes it, with the next $ number', async () => {
    const values = ['a', 'b'];
    assert.deepStrictEqual(await Gen.column({ source_gen: 1 }, values), { columns: ', source_gen', marks: ',$3' });
    assert.deepStrictEqual(values, ['a', 'b', 1]);
    assert.strictEqual((await Gen.column({ source_gen: 0 }, [])).columns, '');
  });
  await t('the wiring: duplicateAnswer asks replayOf, the head carries source_gen, the store reads the LATEST entry, the migration keeps the index name', async () => {
    const root = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(/require\('\.\/books-duplicate'\)\.replayOf\(handle, seen, entryEvent, opts/.test(read('lib/books.js')));
    assert.ok(/source_gen: entryEvent\.source_gen \|\| 0/.test(read('lib/books-journal-head.js')));
    assert.ok(/ORDER BY created_at DESC, entry_id DESC LIMIT 1/.test(read('lib/books-store.js')));
    assert.ok(/require\('\.\/books-source-gen'\)\.column\(entryHeader, values\)/.test(read('lib/books-store.js')));
    const sql = read('migrations/b947_journal_entry_source_gen.sql');
    assert.ok(/RENAME TO journal_entry_src_uq/.test(sql) && /\(entity_id, source_ref, source_gen\)/.test(sql) && /source_gen integer NOT NULL DEFAULT 0/.test(sql));
  });
})().then(() => console.log(pass + ' passed'), (failure) => { console.error(failure); process.exitCode = 1; });
