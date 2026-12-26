#!/usr/bin/env node
// @type: unit
/**
 * order-bill-gate.test.cjs - lib/order-bill-gate (ORD-107): which sends are judged, and the words and figures of a closed order's refusal, with no database.
 * OWNS      a counter bill is not judged · the day is the shop's own at 23:30 UTC (Sydney and India both read the next day) · cancelled and turned down are two words ·
 *           by line id first, then name and unit · a charge-only bill
 * CALLED BY CI (T1). No database.
 * CARD      01-rail-core-the-chit/status-the-one-status-writer
 */
'use strict';
const path = require('path');
const assert = require('assert');
const { refusalOf, within, orderBilledBy } = require(path.join(__dirname, '..', 'lib', 'order-bill-gate.js'));
const { closedAmong } = require(path.join(__dirname, '..', 'lib', 'rail-status.js'));

let passed = 0;
const ok = (name, cond, detail) => {
  assert.ok(cond, name + ' ' + JSON.stringify(detail));
  passed++;
  console.log('  ok  ' + name);
};
const line = (over) => Object.assign({ line_id: 'l1', name: 'Rice', unit: 'kg', ordered: 8, moved: 4, left: 4 }, over);
const at = new Date('2026-12-26T23:30:00Z');
const said = (by, status, clock, lines) => refusalOf({ by, status, at }, lines || [line()], clock).message;

const ORDER = '6f1d2c3b-4a5e-4f60-8b71-92a3b4c5d6e7';
const send = (business, purpose) => ({ purpose: purpose || 'invoice', business_json: Object.assign({ bill_no: 'B1', order: { from: ORDER } }, business) });
ok('an app bill of an order is judged', orderBilledBy(send()) === ORDER, '');
ok('a counter bill (it carries till) is not', orderBilledBy(send({ till: { id: 'C1' } }, 'order')) === null, '');
ok('a credit note is not', orderBilledBy(send({}, 'credit_note')) === null, '');

const india = said('sender', 'cancelled', { zone: 'Asia/Kolkata', locale: 'en-IN' });
ok('23:30 UTC on 26 Dec is 27 Dec in India', /^The buyer cancelled this order on 27 Dec 2026\. 4 of 8 were delivered, so you can bill 4\.$/.test(india), india);
const sydney = said('sender', 'cancelled', { zone: 'Australia/Sydney', locale: 'en-AU' });
ok('and 27 Dec in Sydney', /on 27 Dec 2026\./.test(sydney), sydney);
ok('a buyer who rejected turned it down', /^The buyer turned this order down on /.test(said('others', 'rejected', null)), said('others', 'rejected', null));
ok('my own cancel names no buyer', /^This order was cancelled on /.test(said('own', 'cancelled', null)), said('own', 'cancelled', null));
ok('nothing delivered is said so', /Nothing was delivered/.test(said('sender', 'cancelled', null, [line({ moved: 0, left: 0 })])), '');

const rice = (quantity, over) => Object.assign({ particulars: 'Rice', unit: 'kg', quantity }, over);
ok('the delivered 4 are within', within([line()], [], [rice(4)]), '');
ok('5 are not', !within([line()], [], [rice(5)]), '');
ok('nothing is left after the 4 are billed', !within([line()], [{ lines: [rice(4)] }], [rice(1)]), '');
ok('a bill credited in full gives its quantity back', within([line()], [{ credited: true, lines: [rice(4)] }], [rice(4)]), '');
ok('the same name in another unit is not', !within([line()], [], [rice(1, { unit: 'bag' })]), '');
ok('the line id is used before the name', within([line()], [], [rice(4, { particulars: 'Basmati', order_line_id: 'l1' })]), '');
ok('a charge-only bill is refused', !within([line()], [], [{ particulars: 'Delivery fee', unit: 'job', quantity: 1 }]) && !within([line()], [], []), '');
ok('two bill lines of one name share what is left', !within([line()], [], [rice(3), rice(3)]), '');

const who = (mine, theirs) => [{ entity_id: 'me', current_status: mine }, { entity_id: 'them', current_status: theirs }];
ok('closed: the sender cancelled', closedAmong(who('accepted', 'cancelled'), 'them', 'me').by === 'sender', '');
ok('closed: every other party rejected', closedAmong(who('pending', 'rejected'), 'me', 'me').by === 'others', '');
ok('open: both accepted', closedAmong(who('accepted', 'accepted'), 'them', 'me') === null, '');
console.log(passed + ' ok');
