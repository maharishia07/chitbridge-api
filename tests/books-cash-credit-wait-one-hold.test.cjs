// @guard
'use strict';
/**
 * tests/books-cash-credit-wait-one-hold.test.cjs — STORED TEST of the cb-critic's finding on the merge of AU GST credit waits and CASH BASIS (4 Dec 2026, api #1720): a purchase that is
 * UNPAID on a cash-basis period AND WAITING for its tax invoice has its GST taken out of the set-off ONCE (the cash basis' unattributed GST, the engine's R6 hold), never twice
 * (the credit-waits hold on top). It fails when the fix in lib/books-period.js headNets (`opt && opt.unattributed ? 0 : holdOf(...)`) is undone.
 * OWNS      headNets(balances, x, back, opt) — one head's output and input nets to set off.
 * HAND FIGURES (A$, minor units), head 'gst', input ledger 'gst_paid', output ledger 'gst_collected':
 *   A  a purchase of A$330.00 with GST A$30.00 (3000), unpaid, no tax invoice held: the ledger holds 3000 on gst_paid; the cash basis says 3000 is unattributed, credit waits says 3000 is held back.
 *      cash period: input to set off = 3000 - 3000 (unattributed) - 0 (no second hold) = 0.   Reverted (two holds): 3000 - 3000 - 3000 = -3000.
 *   B  the same purchase plus another of A$110.00 with GST A$10.00 (1000) that IS paid and has its invoice: ledger 4000, unattributed 3000, held back 3000:
 *      cash period: 4000 - 3000 - 0 = 1000 (the paid purchase's credit survives).   Reverted: 4000 - 3000 - 3000 = -2000 (the other credit would be understated).
 *   C  accrual period (nothing unattributed), the waiting purchase only: ledger 3000, held back 3000: 3000 - 0 - 3000 = 0 (the credit-waits hold alone, as before the cash basis).
 *   D  an unpaid sale on cash: output ledger 2000 credit (net -2000 in the books' debit-positive sign), unattributed output 2000: the output set-off = 2000 - 2000 = 0 for cash; accrual keeps 2000.
 */
const assert = require('assert');
const { headNets } = require('../lib/books-period');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const head = { head: 'gst', output: 'gst_collected', input: 'gst_paid' };
const balancesOf = (inputNet, outputNet) => ({ byRole: { gst_paid: { net_minor: inputNet }, gst_collected: { net_minor: outputNet || 0 } } });

it('A cash period: a purchase unpaid AND waiting for its invoice leaves the set-off ONCE (0), never twice (-3000)', () => {
  const got = headNets(balancesOf(3000), head, {}, { unattributed: { input: { gst: 3000 }, output: {} }, holdBack: { gst: 3000 } });
  assert.strictEqual(got.inputNet, 0, 'expected 0 (one hold), got ' + got.inputNet);
});
it('B cash period: the credit of the other, paid purchase survives (1000), not understated (-2000)', () => {
  const got = headNets(balancesOf(4000), head, {}, { unattributed: { input: { gst: 3000 }, output: {} }, holdBack: { gst: 3000 } });
  assert.strictEqual(got.inputNet, 1000, 'expected 1000, got ' + got.inputNet);
});
it('C accrual period: the credit-waits hold alone applies, as before the cash basis', () => {
  const got = headNets(balancesOf(3000), head, {}, { unattributed: null, holdBack: { gst: 3000 } });
  assert.strictEqual(got.inputNet, 0);
  const noHold = headNets(balancesOf(3000), head, {}, { unattributed: null });
  assert.strictEqual(noHold.inputNet, 3000, 'no wait, no hold: the whole credit is set off');
});
it('D an unpaid sale on a cash period is not set off (output 2000 less its unattributed 2000 = 0 in the sign the books use); accrual keeps it', () => {
  const cash = headNets(balancesOf(0, -2000), head, {}, { unattributed: { output: { gst: 2000 }, input: {} } });
  assert.strictEqual(cash.outputNet, 0, 'expected 0, got ' + cash.outputNet);
  const accrual = headNets(balancesOf(0, -2000), head, {}, { unattributed: null });
  assert.strictEqual(accrual.outputNet, -2000);
});
console.log('\n' + pass + ' passed');
