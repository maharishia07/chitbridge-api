'use strict';
/**
 * tests/books-remit-heads-w32.test.cjs — W-32: one ATO payment clears GST and PAYG withholding; one reader of what a BAS owes (lib/books-remit-heads.js).
 * Hand figures (A$, minor units): GST owed 10000, PAYG withheld owed 100000, together 110000.
 * MUTATION: delete the remit branch of splitBankPayment, or point a reader back at form.payable_minor, and these FAIL.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../lib/books-remit-heads');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const AU108 = { payHeads: ['gst'], remitHeads: ['payg_withholding'], taxLedgers: { gst: { output: 'gst_collected' }, payg_withholding: { output: 'payg_withholding_payable', input: null, rcm: null } } };
const AU107 = { payHeads: ['gst'], taxLedgers: { gst: { output: 'gst_collected' } } };
const words = (v) => 'A$' + (v / 100).toFixed(2);
const balances = (net) => ({ byRole: { payg_withholding_payable: { net_minor: net } } });

it('remitHeadsOf: AU 1.0.8 names PAYG with its ledger; a pack without remitHeads (1.0.7, NZ, IN, AE) answers none', () => {
  assert.deepStrictEqual(R.remitHeadsOf(AU108), [{ head: 'payg_withholding', output: 'payg_withholding_payable' }]);
  assert.deepStrictEqual(R.remitHeadsOf(AU107), []);
  assert.deepStrictEqual(R.remitHeadsOf(null), []);
});
it('remitOwedMinor: a credit balance is owed, a debit one is nothing', () => {
  assert.deepStrictEqual(R.remitOwedMinor(AU108, balances(-100000)), { payg_withholding: 100000 });
  assert.deepStrictEqual(R.remitOwedMinor(AU108, balances(5000)), { payg_withholding: 0 });
  assert.deepStrictEqual(R.remitOwedMinor(AU107, balances(-100000)), {});
});
it('basDue: the total comes from the form, GST stays payable_minor; an old form owes GST only', () => {
  assert.deepStrictEqual(R.basDue({ payable_minor: 10000, payg_payable_minor: 100000, total_payable_minor: 110000 }), { gst_minor: 10000, payg_minor: 100000, total_minor: 110000 });
  assert.deepStrictEqual(R.basDue({ payable_minor: 10000 }), { gst_minor: 10000, payg_minor: 0, total_minor: 10000 });
  assert.deepStrictEqual(R.basDue(null), { gst_minor: 0, payg_minor: 0, total_minor: 0 });
});
it('splitBankPayment: the whole owed (110000) splits GST 10000 + PAYG 100000 in one answer', () => {
  assert.deepStrictEqual(R.splitBankPayment(AU108, 10000, { payg_withholding: 100000 }, 110000, words), { heads: { gst: 10000, payg_withholding: 100000 } });
});
it('splitBankPayment: a partial or an over payment is asked, never split silently', () => {
  [100000, 10000, 110001, 1].forEach((minor) => assert.match(R.splitBankPayment(AU108, 10000, { payg_withholding: 100000 }, minor, words).why, /not the whole of what the ATO is owed/));
});
it('splitBankPayment: nothing withheld stands, or no remit head (NZ, IN, AE, 1.0.7): the one-head path, as before', () => {
  assert.deepStrictEqual(R.splitBankPayment(AU108, 10000, { payg_withholding: 0 }, 4321, words), { heads: null });
  assert.deepStrictEqual(R.splitBankPayment(AU107, 10000, {}, 4321, words), { heads: null });
});
it('one definition: the BAS line of the cash position and the box rows read the form through basDue / the form fields, never add W2 themselves', () => {
  const cash = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-cashflow-return.js'), 'utf8');
  assert.match(cash, /basDue\(form\)\.total_minor/);
  const rows = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-box-rows.js'), 'utf8');
  assert.match(rows, /total_payable_minor: filed\.total_payable_minor/);
  assert.ok(!/W2/.test(cash), 'the cash position never reads W2 itself');
});
console.log(pass + ' passed');
