#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bank-signoff-transfer-side.test.cjs — FIN-261: a move between two own bank accounts is ONE entry, and each account's sign-off asks "is it on MY statement?".
 * HAND CASE (AUD): 1,000.00 leaves account A on 30 June (A's line bank:…-1) and reaches account B on 2 July; one entry dated 30 June.
 *   June of B: books 1,000.00, statement 0.00, the entry listed as on the way (Dr - Cr +1,000.00 on B, exceptions_minor -100000): it signs.
 *   June of A: the entry is matched on A, so it cannot be listed. July of B, after its line of 2 July is accepted: matched, not listable.
 * The real outstandingOf, acceptedLinksIn and timingMustBeReal run over a stand-in database; the SQL itself is not run here.
 * OWNS      the offline guard of bank-rec-signoff outstandingOf (postedHere) and bank-rec-log acceptedLinksIn's account filter
 * OWNER     cb-accounting   CALLED BY scripts/guards.cjs (discovered)   CARD 16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const schema = require('../lib/schema');
const Signoff = require('../lib/bank-rec-signoff');

const SHOP = '00000000-0000-4000-8000-000000000001';
const MOVE = '00000000-0000-4000-8000-0000000000aa';
const FP = '0123456789abcdef01234567';
const A = { account_id: 'a' },
  B = { account_id: 'b' };
let books;
const fresh = (change) => (books = Object.assign({ claims: [{ entry_id: MOVE, bank_line: 'bank:' + FP + '-1', account_id: 'a' }], marks: [] }, change));
const lines = { a: [{ dr: 0, cr: 100000 }], b: [{ dr: 100000, cr: 0 }] };
const db = {
  query: async (sql, args) => {
    if (/FROM books_bank_line/.test(sql)) return { rows: books.claims };
    if (/WITH hit AS/.test(sql)) return { rows: books.marks };
    if (/FROM journal_entry en/.test(sql)) return { rows: [{ entry_id: MOVE, entry_no: 'CV/1', posting_date: '2026-06-30', created_at: '2026-06-30', source_ref: 'ev:contra:bank:' + FP + '-1', pay_ref: null, account_lines: lines[args[1]], reversed: false }] };
    return { rows: [] };
  },
};
schema.hasTable = async () => true;
schema.hasColumn = async () => true;
const marked = async (account, to) => (await Signoff.outstandingOf(db, SHOP, account, to, [MOVE], 'AUD'))[0].marked;
const accept = (account, day) => ({ seq: 1, line_key: day + '|credit|100000|', act: 'accept', how: 'manual', entry_ids: ['CV/1'], account_id: account });

let pass = 0;
const it = async (name, run) => {
  await run();
  pass++;
  console.log('  ok   ' + name);
};

(async () => {
  await it('posted from the line of A: matched on A, not on B', async () => {
    fresh();
    assert.deepStrictEqual([await marked(A, '2026-06-30'), await marked(B, '2026-06-30')], [true, false]);
  });
  await it('June of B signs with the 1,000.00 listed as on the way', async () => {
    fresh();
    const previous = Signoff.previousOf;
    Signoff.previousOf = async () => null;
    const proof = await Signoff.timingMustBeReal(db, SHOP, B, '2026-06-30', 'AUD', { exceptions_minor: -100000, timing_items: [{ entry_id: MOVE }] });
    assert.deepStrictEqual([proof.minor, proof.items[0].net_minor], [-100000, 100000]);
    Signoff.previousOf = previous;
  });
  await it('B line of 2 July accepted: July of B has it matched; June of B (even signed afterwards) still has it open', async () => {
    fresh({ marks: [accept('b', '2026-07-02')] });
    assert.deepStrictEqual([await marked(B, '2026-07-31'), await marked(B, '2026-06-30')], [true, false]);
  });
  await it('an accept mark of another account does not mark this one; one of this account does', async () => {
    fresh({ claims: [], marks: [accept('a', '2026-06-30')] });
    books.claims = [{ entry_id: MOVE, bank_line: 'bank:' + FP + '-1', account_id: 'a' }];
    assert.strictEqual(await marked(B, '2026-06-30'), false);
  });
  await it('no side held (not a move, or b988 not run): posted from a line counts, as before', async () => {
    fresh({ claims: [] });
    assert.strictEqual(await marked(B, '2026-06-30'), true);
  });
  console.log(pass + ' passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
