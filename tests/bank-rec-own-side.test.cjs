'use strict';
// @type: unit
// @guard
/**
 * tests/bank-rec-own-side.test.cjs - lib/bank-line-claim.ownSide: a move between two own bank accounts is ONE entry, and each account's posted list names ITS OWN statement line.
 * HAND CASE  made-up: A$500.00 from account A to account B. A's statement line is ...-1 (the maker's), B's is ...-2. A plain fuel line ...-3 sits in the same list.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const schema = require('../lib/schema');
const Claim = require('../lib/bank-line-claim');
const Log = { ownSideOf: Claim.ownSide }; /* the reader lives with the line claim */

const E = '00000000-0000-4000-8000-000000000001';
const FP = '0123456789abcdef01234567';
const A = { account_id: 'a' }, B = { account_id: 'b' };
const move = () => ({ entry_id: 'move', source_ref: 'manual:bank:' + FP + '-1' });
const fuel = () => ({ entry_id: 'fuel', source_ref: 'manual:bank:' + FP + '-3' });
const side = (account, n) => ({ entry_id: 'move', account_id: account, bank_line: 'bank:' + FP + '-' + n });
const dbOf = (claims) => ({ query: async () => ({ rows: claims }) });
const named = (rows) => rows.map((row) => row.entry_id + ' ' + row.source_ref.slice(-2));
let column = true;
schema.hasColumn = async () => column;

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log('  ok  ' + name); };

(async () => {
  await t('both sides claimed: each account reads its own line', async () => {
    const claims = [side('a', 1), side('b', 2)];
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf(claims), E, A, [move(), fuel()])), ['move -1', 'fuel -3']);
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf(claims), E, B, [move(), fuel()])), ['move -2', 'fuel -3']);
  });
  await t('only the maker claimed: the move is left out of the other account\'s list, so its line meets it by amount and day', async () => {
    const claims = [side('a', 1)];
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf(claims), E, A, [move(), fuel()])), ['move -1', 'fuel -3']);
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf(claims), E, B, [move(), fuel()])), ['fuel -3']);
  });
  await t('no side claimed, or b988 not run: the list is as read', async () => {
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf([]), E, B, [move(), fuel()])), ['move -1', 'fuel -3']);
    column = false;
    assert.deepStrictEqual(named(await Log.ownSideOf(dbOf([side('a', 1)]), E, B, [move()])), ['move -1']);
    column = true;
  });
  console.log(pass + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
