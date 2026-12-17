// @guard
/**
 * daybook-way-1217.test.cjs — every day-book entry says HOW it came in: `source.way`, and `source` is never null (VAL-new-2, 17 Dec 2026). Pure: store rows in, words out.
 * HAND: a reversal = later_reversal; opening = move_in; manual = manual_journal; a return = credit_note; a sale on the BANK till or from a bank line = bank_sale; a fee from a bank line = bank_line;
 *   a sale on a counter or a walk-in day = counter_bill; a bill whose chit is not the shop's own = rail_bill; a sale with no chit = typed_sale; a purchase with no chit = typed_purchase; a receipt = payment.
 * MIN unit-per-rule · MIN refusal-path · MIN fail-closed
 * OWNER cb-accounting · CALLS lib/books-daybook-way.js (wayOf · WAYS) · lib/books-daybook.js (sourceOf)
 */
'use strict';
const assert = require('assert');
const { wayOf, WAYS } = require('../lib/books-daybook-way.js');
const { sourceOf } = require('../lib/books-daybook.js');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const row = (over) => Object.assign({ event_type: 'sale_bill', reverses_entry_id: null, source_chit_id: null, src_chit_id: null, src_till: null, counter_id: null, source_ref: null, pay_ref: null, covers: 0 }, over);
const CASES = [
  ['later_reversal', row({ reverses_entry_id: 'x', event_type: 'sale_bill' })],
  ['move_in', row({ event_type: 'opening' })],
  ['manual_journal', row({ event_type: 'manual' })],
  ['credit_note', row({ event_type: 'return' })],
  ['credit_note', row({ event_type: 'purchase_return' })],
  ['bank_sale', row({ source_chit_id: 'c', src_chit_id: 'c', src_till: 'BANK' })],
  ['bank_line', row({ event_type: 'expense', source_ref: 'manual:bank:' + 'ab'.repeat(12) + '-3' })],
  ['counter_bill', row({ source_chit_id: 'c', src_chit_id: 'c', src_till: 'C1' })],
  ['rail_bill', row({ event_type: 'purchase_bill', source_chit_id: 'c', src_chit_id: null })],
  ['typed_sale', row({})],
  ['typed_purchase', row({ event_type: 'expense' })],
  ['payment', row({ event_type: 'payment_received' })],
  ['other_entry', row({ event_type: 'depreciation' })]
];
CASES.forEach(([want, line]) => t(want + ' from ' + line.event_type + (line.reverses_entry_id ? ' (reverses)' : ''), () => assert.strictEqual(wayOf(line, false), want)));
t('a walk-in day is a counter bill', () => assert.strictEqual(wayOf(row({ event_type: 'walkin_day', covers: 3 }), true), 'counter_bill'));
t('every word wayOf gives is in WAYS (the list FIELDS.md names)', () => CASES.forEach(([, line]) => assert.ok(WAYS.includes(wayOf(line, false)))));
t('source is never null: an entry with no chit carries its way and a null chit_id', () => {
  const source = sourceOf(row({ event_type: 'manual', recorded_at: '2026-12-17T04:00:00Z' }));
  assert.ok(source); assert.strictEqual(source.chit_id, null); assert.strictEqual(source.way, 'manual_journal'); assert.strictEqual(source.kind, null);
});
t('a chitless source reads as before to every screen: kind, by, counter, how all null (a typed receipt is not "Received", no "rung by")', () => {
  const source = sourceOf(row({ event_type: 'payment_received', counter_id: 'C2', by_name: 'Athi', src_mode: 'upi' }));
  assert.strictEqual(source.way, 'payment'); ['kind', 'by', 'counter', 'how', 'chit_id'].forEach((key) => assert.strictEqual(source[key], null, key));
});
t('source.kind keeps its old words beside the way (a counter bill stays kind bill)', () => {
  const source = sourceOf(row({ source_chit_id: 'c', src_chit_id: 'c', src_till: 'C1' }));
  assert.strictEqual(source.kind, 'bill'); assert.strictEqual(source.way, 'counter_bill');
});
console.log(pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
