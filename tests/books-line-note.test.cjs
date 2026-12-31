'use strict';
// @type: unit
// @guard
/**
 * tests/books-line-note.test.cjs - lib/books-line-note: the words of a journal line, and the journal that still posts where b991 has not run.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const assert = require('assert');
const schema = require('../lib/schema');
const Note = require('../lib/books-line-note');

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log('  ok  ' + name); };

(async () => {
  await t('trimmed; nothing said is nothing kept', async () => {
    assert.deepStrictEqual([Note.noteIn('  rent  '), Note.noteIn('   '), Note.noteIn(null), Note.noteIn(undefined)], ['rent', undefined, undefined, undefined]);
    assert.strictEqual(Note.noteIn('x'.repeat(200)).length, 200);
  });
  await t('too long, not text or with a line break: refused', async () => {
    for (const bad of ['x'.repeat(201), 5, { a: 1 }, 'two\nlines']) assert.throws(() => Note.noteIn(bad), (failure) => failure.refused === true);
  });
  await t('only a typed journal gives its lines words, by place', async () => {
    const event = { type: 'manual', lines: [{ note: 'a' }, {}] };
    assert.deepStrictEqual([Note.ofEvent(event, 0), Note.ofEvent(event, 1), Note.ofEvent(Object.assign({}, event, { type: 'expense' }), 0)], ['a', null, null]);
  });
  await t('the column is asked only for lines with words, and before b991 they post without it', async () => {
    let asked = 0;
    schema.hasColumn = async () => { asked++; return false; };
    assert.strictEqual(await Note.readyFor([{}, { note: null }]), false);
    assert.strictEqual(asked, 0);
    assert.strictEqual(await Note.readyFor([{ note: 'a' }]), false);
    schema.hasColumn = async () => true;
    assert.strictEqual(await Note.readyFor([{ note: 'a' }]), true);
  });
  console.log(pass + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
