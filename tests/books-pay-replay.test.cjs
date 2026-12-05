'use strict';
// @guard
/**
 * tests/books-pay-replay.test.cjs — lib/books-pay-replay.js (extracted from books-period.js, W-32): each rule on its own.
 * Hand figures (minor units, A$): a challan stored as GST 11000 + PAYG 10000 and replayed with 11000 + 5000 is a 409 naming both; the same figures replay the STORED row.
 * MUTATION: make sameMinor ignore a head, or replayAnswer echo the typed figures, and these FAIL.
 */
const assert = require('assert');
const R = require('../lib/books-pay-replay');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const rupees = (minor, currency) => currency + ' ' + (minor / 100).toFixed(2);

it('payConflict: a 409 BOOKS_CONFLICT carrying the reason (the refusal path)', () => {
  const error = R.payConflict('different amount');
  assert.strictEqual(error.status, 409);
  assert.strictEqual(error.code, 'BOOKS_CONFLICT');
  assert.strictEqual(error.message, 'different amount');
});
it('sameMinor: the same heads and figures only; a missing head, an extra head and a different figure all differ (fail-closed)', () => {
  assert.ok(R.sameMinor({ gst: 1, payg: 2 }, { payg: 2, gst: 1 }));
  assert.ok(R.sameMinor({}, {}));
  assert.ok(!R.sameMinor({ gst: 1 }, { gst: 1, payg: 2 }));
  assert.ok(!R.sameMinor({ gst: 1, payg: 2 }, { gst: 1 }));
  assert.ok(!R.sameMinor({ gst: 1 }, { gst: 2 }));
  assert.ok(!R.sameMinor({ gst: 1 }, { payg: 1 }));
});
it('minorWords: heads in order, upper-cased, with the amount in words; nothing for none', () => {
  assert.strictEqual(R.minorWords({ payg: 10000, gst: 11000 }, 'AUD', rupees), 'GST AUD 110.00, PAYG AUD 100.00');
  assert.strictEqual(R.minorWords({}, 'AUD', rupees), 'nothing');
});
it('replayMismatchWords: names what was stored and what was typed, with reverse charge only when there is some', () => {
  const ctx = { ref: 'CH1', currency: 'AUD', paid: { gst: 11000, payg: 5000 }, rcm: {} };
  const stored = { paid: { gst: 11000, payg: 10000 }, rcm: {} };
  assert.strictEqual(R.replayMismatchWords(stored, ctx, rupees), 'Challan CH1 was already recorded for GST AUD 110.00, PAYG AUD 100.00 — not GST AUD 110.00, PAYG AUD 50.00. Use a new challan number for a further payment.');
  const withRcm = R.replayMismatchWords({ paid: { gst: 1 }, rcm: { gst: 2 } }, { ref: 'CH2', currency: 'AUD', paid: { gst: 1 }, rcm: {} }, rupees);
  assert.match(withRcm, /and reverse charge GST AUD 0\.02/);
});
it('replayAnswer: the STORED figures and entry, flagged duplicate and replayed; a return with a form says payment_ref only', () => {
  const stored = { paid: { gst: 11000 }, rcm: {} };
  const seen = { entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-10-28' };
  assert.deepStrictEqual(R.replayAnswer(stored, { ref: 'CH1', form: 'BAS', paid: { gst: 999 }, seen }), { payment_ref: 'CH1', paid_minor: { gst: 11000 }, ok: true, duplicate: true, replayed: true, entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-10-28' });
  const challan = R.replayAnswer(stored, { ref: 'CH1', form: null, seen });
  assert.strictEqual(challan.challan_no, 'CH1');
  assert.strictEqual(R.replayAnswer({ paid: {}, rcm: { gst: 5 } }, { ref: 'X', seen }).rcm_paid_minor.gst, 5);
});
console.log(pass + ' passed');
