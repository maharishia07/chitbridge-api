'use strict';
// @type: unit
// @guard
/**
 * tests/books-evidence-paper.test.cjs - lib/books-evidence-attach.paperOf: a paper sent with an entry is judged before the entry is posted.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const assert = require('assert');
const storage = require('../lib/storage');
const Attach = require('../lib/books-evidence-attach');

storage.hasEntryColumns = async () => true;
const reqOf = (attachment, extra) => Object.assign({ headers: {}, identity: { identity_type: 'entity', identity_id: 'e' }, body: { attachment } }, extra);
const paper = { name: 'r.pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 made-up').toString('base64') };

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log('  ok  ' + name); };

(async () => {
  await t('no paper sent: nothing to do', async () => {
    assert.strictEqual(await Attach.paperOf(reqOf(undefined), 'e'), null);
  });
  await t('a PDF by its first bytes is accepted; nothing is kept when nothing was posted', async () => {
    const got = await Attach.paperOf(reqOf(paper), 'e');
    assert.strictEqual(got.refuse, undefined);
    assert.strictEqual(await got.keep({ ok: false }), null);
  });
  await t('not a picture or a PDF, or empty: refused before anything is posted', async () => {
    assert.strictEqual((await Attach.paperOf(reqOf({ name: 'x.txt', data: Buffer.from('hello').toString('base64') }), 'e')).refuse.status, 415);
    assert.strictEqual((await Attach.paperOf(reqOf({ name: 'x.pdf' }), 'e')).refuse.status, 400);
  });
  await t('a key, or books whose columns are not there: refused', async () => {
    assert.strictEqual((await Attach.paperOf(reqOf(paper, { api_key: {} }), 'e')).refuse.status, 403);
    storage.hasEntryColumns = async () => false;
    assert.strictEqual((await Attach.paperOf(reqOf(paper), 'e')).refuse.status, 503);
    storage.hasEntryColumns = async () => true;
  });
  console.log(pass + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
