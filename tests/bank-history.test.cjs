// @guard
'use strict';
/**
 * CARD  16-finance/bank-reconciliation-and-bank-rail
 * OWNER cb-people · RISK personal-data
 * tests/bank-history.test.cjs — what counts as a change of a bank number, by hand, and a history row the database refuses (b993 not run). No DB, no network
 * (the rows through the real doors: the seat check on a booked box).
 */
const assert = require('./support/counted-assert.cjs');
const history = require('../lib/bank-history');
const accessEvents = require('../lib/access-events');

const vaultOf = (rows) => ({ sections: [{ type: 'bank', label: 'Domestic', rows }] });
const account = (value, tag) => ({ name: 'Account', value, tag: tag || 'account_no' });
const one = vaultOf([account('50100244448291')]);

assert.deepStrictEqual(history.changes(one, vaultOf([account('5010 0244 4482 91')])), [], 'spacing writes no history');
assert.deepStrictEqual(history.changes(one, vaultOf([account('60200355559402')])), [{ before: { field: 'account_no', last4: '8291' }, after: { field: 'account_no', last4: '9402' } }]);
assert.deepStrictEqual(history.changes(one, vaultOf([])), [{ before: { field: 'account_no', last4: '8291' }, after: null }], 'a removal says so');
/* the same number still held under another tag does not hide the old side of a change */
assert.deepStrictEqual(
  history.changes(vaultOf([account('50100244448291'), account('50100244448291', 'bank_account')]), vaultOf([account('60200355559402'), account('50100244448291', 'bank_account')])),
  [{ before: { field: 'account_no', last4: '8291' }, after: { field: 'account_no', last4: '9402' } }]);
/* the same number leaving a bank section is a change of the record the statement check reads */
assert.deepStrictEqual(history.changes(one, { sections: [{ type: 'other', label: 'Domestic', rows: [account('50100244448291')] }] }),
  [{ before: { field: 'account_no', last4: '8291' }, after: { field: 'account_no', last4: '8291' } }]);
console.log('  ok  what the history says of a change');

(async () => {
  const lost = accessEvents.lostCount();
  const refusing = { query: async (sql) => { if (/INSERT INTO access_events/.test(sql)) throw Object.assign(new Error('action not allowed'), { code: '23514' }); return { rows: [] }; } };
  await history.write(refusing, 'shop', 'who', history.changes(one, vaultOf([account('60200355559402')])));
  assert.strictEqual(accessEvents.lostCount(), lost + 1, 'the row that could not be written is counted and logged, the save goes on');
  console.log('  ok  a refused history row does not stop the save');
})().catch((e) => { console.error(e); process.exitCode = 1; });
