// @guard
'use strict';
/* Bank settings cross-checks: each sentence is said for the wrong case and not for the right one. Pure; no database. */
const assert = require('assert');
const { checksOf } = require('../lib/bank-checks');

const TODAY = '2026-12-31';
const account = (over) => Object.assign({ ref: 'r-' + (over.name || 'a'), name: 'Everyday', number: '111111', ledger_id: 'l1', currency: 'AUD' }, over);
const codes = (accounts, books) => checksOf({ accounts, books: books !== false, currency: 'AUD', today: TODAY }).map((check) => check.code);
const other = account({ name: 'Savings', number: '222222', ledger_id: 'l2' });

assert.deepStrictEqual(codes([account({}), other]), [], 'two good accounts say nothing');
assert.deepStrictEqual(codes([account({}), account({ name: 'Savings', ledger_id: 'l2' })]), ['TWICE'], 'one number kept twice');
assert.deepStrictEqual(codes([account({}), account({ name: 'Savings', number: '222222' })]), ['LEDGER_TWICE'], 'one ledger on two accounts');
assert.deepStrictEqual(codes([account({ ledger_id: undefined })]), ['NO_LEDGER'], 'no account in the books');
assert.deepStrictEqual(codes([account({ ledger_id: undefined })], false), [], 'a shop without Accounts needs none');
assert.deepStrictEqual(codes([account({ currency: 'USD' })]), ['CURRENCY'], 'another currency than the books');
assert.deepStrictEqual(codes([account({ signoff: 'not_reconciled' })]), ['NOT_AGREED'], 'the books moved from the signed statement');
assert.deepStrictEqual(codes([account({ signoff: 'reconciled' })]), []);
assert.deepStrictEqual(codes([account({ last_file_to: '2026-11-29' })]), ['QUIET'], '32 days with no statement');
assert.deepStrictEqual(codes([account({ last_file_to: '2026-11-30' })]), [], '31 days is not yet said');
assert.deepStrictEqual(codes([account({ retired_on: '2026-12-01', last_entry: '2026-12-02' })]), ['RETIRED_USED'], 'an entry after it was retired');
assert.deepStrictEqual(codes([account({ retired_on: '2026-12-01', last_entry: '2026-12-01' })]), [], 'an entry on the day is fine');
assert.deepStrictEqual(codes([account({}), account({ name: 'Old', retired_on: '2026-12-01' })]), [], 'a retired account is no twin');
assert.ok(!checksOf({ accounts: [account({}), account({ name: 'Savings', ledger_id: 'l2' })], books: true, currency: 'AUD', today: TODAY })[0].words.includes('111111'), 'no number in a sentence');
/* refused and fail closed: when the database is unavailable, read rejects; it never answers with an empty list, which would read as nothing wrong */
async function readFailsClosed() {
  const schema = require.resolve('../lib/schema');
  require.cache[schema] = { id: schema, filename: schema, loaded: true, exports: { hasTable: async () => true } };
  const down = { query: async () => { throw new Error('database unavailable'); } };
  await assert.rejects(require('../lib/bank-checks').read(down, 'e1', {}, [account({})], new Map()), /database unavailable/);
}
/* a failure ends the run non-zero, also one that arrives late */
readFailsClosed().then(() => console.log('bank-checks: 15 cases passed'), (failure) => {
  console.log('FAIL bank-checks: ' + failure.message);
  process.exitCode = 1;
});
