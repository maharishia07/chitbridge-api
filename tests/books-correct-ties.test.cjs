'use strict';
// @type: unit
// @guard
/**
 * tests/books-correct-ties.test.cjs - lib/books-correct-ties: what an entry is tied to is carried to the new entry or the correction is refused.
 * HAND FIGURES  made-up: entry MJ-7 moves A$55.00 (5500) out of bank ledger b1 on 2026-11-03: Dr expense e1 5500 / Cr b1 5500. A new entry on another expense ledger keeps
 *               the bank leg (allowed); 5600, another day or another bank ledger does not. Its accepted match 'MJ-7#2' moves to the new entry's line on the same account with the same amounts (MJ-9#1).
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const assert = require('assert');
const schema = require('../lib/schema');
const Store = require('../lib/books-store');
const Log = require('../lib/bank-rec-log');
const Evidence = require('../lib/books-evidence');
const Ties = require('../lib/books-correct-ties');

const E = '00000000-0000-4000-8000-000000000001';
const REF = 'bank:0123456789abcdef01234567-3';
const PAY = '00000000-0000-4000-8000-0000000000aa';
const CHART = [
  { account_id: 'b1', code: '1100', role: 'bank', nature: 'asset' },
  { account_id: 'b2', code: '1110', role: 'bank', nature: 'asset' },
  { account_id: 'e1', code: '6350', role: null, nature: 'expense' },
  { account_id: 'e2', code: '6360', role: null, nature: 'expense' }
];
schema.hasTable = async () => true;
Store.accounts = async () => CHART;

const line = (no, account, dr, cr) => ({ line_no: no, account_id: account, dr_minor: dr, cr_minor: cr });
const entry = (no, lines, extra) => Object.assign({ entry_id: 'id-' + no, entry_no: no, posting_date: '2026-11-03', source_ref: null, lines }, extra);
const OLD = entry('MJ-7', [line(1, 'e1', 5500, 0), line(2, 'b1', 0, 5500)]);
/** a handle that answers the two reads: the payment's client reference, the claimed line */
const handleOf = (payRef, claim) => ({ query: async (sql) => ({ rows: /FROM books_payment/.test(sql) ? (payRef ? [{ client_ref: payRef }] : []) : /FROM books_bank_line/.test(sql) && claim ? [{ bank_line: claim }] : [] }) });

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log('  ok  ' + name); };
const refused = async (work, want) => {
  await assert.rejects(work, (failure) => {
    Object.keys(want).forEach((key) => assert.strictEqual(failure[key], want[key], key + ': ' + failure[key]));
    return true;
  });
};

(async () => {
  await t('an entry typed by hand, no claim, no match: tied to nothing', async () => {
    Log.acceptHistoryOf = async () => [];
    const ties = await Ties.tiesOf(handleOf(null, null), E, OLD);
    assert.deepStrictEqual([ties.ownRef, ties.claim, ties.matches, ties.tied], [null, null, [], false]);
  });
  await t('its own bank reference, its payment\'s reference and a claim each tie it', async () => {
    Log.acceptHistoryOf = async () => [];
    const own = await Ties.tiesOf(handleOf(null, null), E, Object.assign({}, OLD, { source_ref: 'manual:' + REF }));
    assert.deepStrictEqual([own.ownRef, own.tied], [REF, true]);
    const paid = await Ties.tiesOf(handleOf(REF, null), E, Object.assign({}, OLD, { source_ref: 'pay:' + PAY }));
    assert.deepStrictEqual([paid.ownRef, paid.tied], [REF, true]);
    const claimed = await Ties.tiesOf(handleOf(null, REF), E, OLD);
    assert.deepStrictEqual([claimed.claim, claimed.tied], [REF, true]);
  });
  await t('a match that was accepted and still stands ties it; one taken back does not', async () => {
    const mark = { act: 'accept', line_key: 'k1', entry_ids: ['MJ-7#2'] };
    Log.acceptHistoryOf = async () => [mark];
    assert.strictEqual((await Ties.tiesOf(handleOf(null, null), E, OLD)).tied, true);
    Log.acceptHistoryOf = async () => [mark, { act: 'undo', line_key: 'k1', entry_ids: ['MJ-7#2'] }];
    assert.strictEqual((await Ties.tiesOf(handleOf(null, null), E, OLD)).tied, false);
  });
  await t('refused first: an entry made from a document, a payment from a bank line, a tax credit still waiting', async () => {
    Evidence.flaggedAmong = async () => [];
    const books = { code: 'BOOKS_REFUSED' };
    await refused(Ties.refuseBefore({}, E, Object.assign({}, OLD, { source_ref: 'chit:x' }), {}, {}, 'AUD'), books);
    await refused(Ties.refuseBefore({}, E, Object.assign({}, OLD, { source_ref: 'pay:' + PAY }), { ownRef: REF }, {}, 'AUD'), { status: 409, code: Ties.MOVES_CODE });
    const SHOP = { country: 'AU' }; /* the books never open on a guess: the pack is the shop's own */
    await Ties.refuseBefore({}, E, OLD, { ownRef: null }, SHOP, 'AUD');
    Evidence.flaggedAmong = async () => [{ entry_id: OLD.entry_id }];
    await refused(Ties.refuseBefore({}, E, OLD, { ownRef: null }, SHOP, 'AUD'), books);
  });
  await t('a tied entry keeps its bank ledger, side, amount and day; the other side may change', async () => {
    const tied = { tied: true }, moved = { status: 409, code: Ties.MOVES_CODE };
    await Ties.refuseIfLineMoves({}, E, OLD, entry('MJ-9', [line(1, 'b1', 0, 5500), line(2, 'e2', 5500, 0)]), tied);
    await refused(Ties.refuseIfLineMoves({}, E, OLD, entry('MJ-9', [line(1, 'e1', 5600, 0), line(2, 'b1', 0, 5600)]), tied), moved);
    await refused(Ties.refuseIfLineMoves({}, E, OLD, entry('MJ-9', [line(1, 'e1', 5500, 0), line(2, 'b2', 0, 5500)]), tied), moved);
    await refused(Ties.refuseIfLineMoves({}, E, OLD, entry('MJ-9', [line(1, 'e1', 0, 5500), line(2, 'b1', 5500, 0)]), tied), moved);
    await refused(Ties.refuseIfLineMoves({}, E, OLD, Object.assign(entry('MJ-9', OLD.lines), { posting_date: '2026-11-04' }), tied), moved);
    await Ties.refuseIfLineMoves({}, E, OLD, entry('MJ-9', [line(1, 'e1', 9900, 0), line(2, 'b2', 0, 9900)]), { tied: false });
  });
  await t('an accepted match moves to the new entry\'s line on the same account; another entry\'s name is left', async () => {
    const sent = [];
    Log.appendMarks = async (handle, entity, account, given) => sent.push({ account, given });
    const next = entry('MJ-9', [line(1, 'b1', 0, 5500), line(2, 'e2', 5500, 0)]);
    const mark = { line_key: 'k1', account_id: 'b1', file_hash: 'f1', how: 'person', entry_ids: ['MJ-7#2', 'MJ-3#1', 'MJ-7#1', 'MJ-7'] };
    await Ties.carryMatches({}, E, { matches: [mark] }, OLD, next, 'who');
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0].account, { account_id: 'b1' });
    assert.strictEqual(sent[0].given.file_hash, 'f1');
    assert.deepStrictEqual(sent[0].given.marks[0].ledger, ['MJ-9#1', 'MJ-3#1', 'MJ-9', 'MJ-9']);
    assert.strictEqual(sent[0].given.marks[0].act, 'accept');
  });
  console.log(pass + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
