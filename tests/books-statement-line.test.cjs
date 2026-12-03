// @guard
'use strict';
/**
 * tests/books-statement-line.test.cjs — lib/books-statement-line (moved out of routes/books.js, no behaviour change): one line of a party statement.
 * Hand: a sale line carries its money and words, no payment facts (never invented); a payment line carries its id, minus the open amount, and its advice;
 * a reversed entry names what reversed it; a line with no source entry stays closed (source null) and a payment with no open item is 0 unapplied.
 * Runs on CI (no DB, no network).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const line = require('../lib/books-statement-line');

const read = (over) => Object.assign({ meta: new Map(), byRef: null, lookup: new Map(), said: {}, adviceOf: (id) => ({ chit_id: 'adv-' + id }), payIdOf: (m) => (/^pay:/.test(String(m.source_ref || '')) ? String(m.source_ref).slice(4) : null) }, over);
const item = { date: '2026-12-01', jv_no: 'JV-1', entry_id: 'E1', narration: '', dr_minor: 1000, cr_minor: 0, running_minor: 1000 };

test('a sale line: money and words, no payment facts invented; the source stays closed (null) without a source entry', () => {
  const out = line.lineOf(item, read({ meta: new Map([['E1', { event_type: 'walkin_day' }]]) }));
  assert.equal(out.dr_minor, 1000);
  assert.equal(out.entry_no, 'JV-1');
  assert.equal(out.source, null);
  assert.deepEqual([out.payment_id, out.unapplied_minor, out.advice], [null, null, null]);
});
test('a payment line: its id, minus what is still open on it, and its advice; with no open item it is 0 unapplied', () => {
  const meta = new Map([['E1', { source_ref: 'pay:P9', event_type: 'payment' }]]);
  const open = line.lineOf(item, read({ meta, byRef: { 'pay:P9': { outstanding_minor: 250 } } }));
  assert.deepEqual([open.payment_id, open.unapplied_minor, open.advice.chit_id], ['P9', -250, 'adv-P9']);
  assert.equal(line.lineOf(item, read({ meta, byRef: {} })).unapplied_minor, 0);
});
test('a reversed entry names what reversed it; one that reverses nothing never says it did', () => {
  assert.equal(line.reversalOf({ reversed_by: 'E7' }).reversed_by, 'E7');
  assert.equal(line.reversalOf({}).reverses_entry_id, null);
});
test('the words: the event name stands in when the narration has none; a type nobody named is shown as it is', () => {
  assert.equal(line.lineWords({ narration: '' }, { event_type: 'no_such_event_type' }, {}), 'no_such_event_type');
  assert.equal(line.lineWords({ narration: '' }, {}, {}), '');
});
