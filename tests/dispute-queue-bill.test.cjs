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
  console.log('dispute-queue-bill: ok');
  console.log('3 passed, 0 failed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
