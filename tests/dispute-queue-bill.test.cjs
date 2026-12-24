// @guard
/**
 * tests/dispute-queue-bill.test.cjs — FW24-D06: the Disputes list names the bill (number, total, currency), and a cost-blind seat gets no total.
 * OWNS  lib/dispute-may.queueRows. Offline: the one cost verdict is stood in for. Figures by hand: a 440.00 AUD bill numbered FB-201.
 */
'use strict';
const assert = require('assert');
const cost = require('../lib/cost');
const { queueRows } = require('../lib/dispute-may');

const COPY = { business_json: { bill_no: 'FB-201' }, summary_json: { money: { total: 440, currency_code: 'AUD' } } };
const ROW = { dispute_id: 'd1', reason: 'damaged' };

(async () => {
  const seat = async (blind, copy) => {
    cost.isCostBlind = async () => blind;
    return (await queueRows({}, 'me', [ROW], [{ dispute_id: 'd1', _bill: copy }]))[0];
  };
  const owner = await seat(false, COPY);
  assert.deepStrictEqual([owner.bill_no, owner.bill_total, owner.currency_code, owner.reason], ['FB-201', 440, 'AUD', 'damaged']);
  const blind = await seat(true, COPY);
  assert.deepStrictEqual([blind.bill_no, blind.bill_total], ['FB-201', null], 'a cost-blind seat gets no amount');
  const none = await seat(false, null);
  assert.deepStrictEqual([none.bill_no, none.bill_total, none.currency_code], [null, null, null], 'no copy, nothing invented');
  const { BILL_NO_SEARCH_SQL } = require('../lib/dispute-may');
  require('../lib/bill-no').BILL_NO_FIELDS.forEach((field) => assert.ok(BILL_NO_SEARCH_SQL.includes("->>'" + field + "'"), 'search reads ' + field));
  const route = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'chits.js'), 'utf8');
  assert.ok(/concat_ws\([^)]*frag\(BILL_NO_SEARCH_SQL\)\) ILIKE/.test(route), 'the queue search matches the bill number the row shows');
  console.log('dispute-queue-bill: ok');
  console.log('5 passed, 0 failed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});

/* FW24-R11: the chit read answers open_disputes from the one predicate, entity named, both statement and fallback */
const { openCountSql } = require('../lib/dispute-may');
assert.strictEqual(openCountSql('$2', '$1'), "SELECT COUNT(*)::int AS count FROM chit_disputes WHERE chit_id = $2 AND entity_id = $1 AND status = 'open'");
const chitsRoute = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'chits.js'), 'utf8');
assert.ok(/openCountSql\('\$2', '\$1'\)[^\n]*AS open_disputes/.test(chitsRoute) && /open_disputes: bundle\.open_disputes/.test(chitsRoute), 'the chit read says how many disputes are open');
