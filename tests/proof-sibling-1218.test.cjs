// @guard
'use strict';
/**
 * tests/proof-sibling-1218.test.cjs — THE TRIAL BALANCE PROOF FOLDS A SIBLING RECEIVABLE / PAYABLE LEDGER INTO THE CONTROL, BOTH SIDES (lane movein-debtors-1218, ACC-new-2; real book xero3: their 610 Dr 142,786.03 + 611 Cr 141,267.54, ours one customers control after the open list posts the debtors).
 * Made-up chart rows, no database. HAND FIGURES (minor units): theirs 610 14,278,603 Dr, 611 14,126,754 Cr; ours control 151,849 Dr (= 14,278,603 - 14,126,754).
 *   A  a sibling (role-less, named like the side, in the control's group): theirs 610+611 against ours control = matched, difference total 0; a real 0.01 difference still shows
 *   B  an UNRELATED role-less ledger in the same group with the same amount does NOT fold: the proof stays unexplained (two differences)
 *   C  a sibling in ANOTHER group does not fold; a ledger that carries a role does not fold
 *   D  payables mirror: their 800 Cr + 801 Dr against our one creditors control = matched
 *   E  with the not-named ledger too: control + Trade Receivables + sibling together equal their two lines
 *   G  look-alike ledgers (Provision for doubtful debts, Customer deposits, Accounts Payable - Director) carrying the 611 amount do not fold and are not in the holding list
 *   F  the holding reader is unnamed + sibling (one definition)
 * It goes red when: the proof stops folding (A, D, E: unexplained 12/12 on xero3) · the fold takes any ledger of the same amount (B) · it ignores the control's group (C).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const Un = require('../lib/move-in-unnamed');
const Owed = require('../lib/books-unnamed-owed');
const Ledger = require('../lib/move-in-ledger');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const grp = (id, name) => ({ account_id: id, code: id, name, parent_id: null, is_group: true, role: null });
const led = (code, name, parent, role) => ({ account_id: 'a' + code, code, name, parent_id: parent, is_group: false, role: role || null });
const proof = (theirs, ours, chart) => (({ theirs: t, ours: o }) => Ledger.compare(t, o, null, 'AUD'))(Un.foldProof(theirs, ours, chart, 'AUD'));
const dr = (code, minor) => ({ code, debit_minor: minor, credit_minor: 0 });
const BASE = [grp('g1', 'Receivables'), grp('g2', 'Other'), led('1300', 'Customers (Trade debtors)', 'g1', 'debtors'), led('2100', 'Suppliers (Trade creditors)', 'g1', 'creditors')];
const T610 = { code: '1300', net_minor: 14278603 };
const T611 = (code) => ({ code, net_minor: -14126754 });
/* A */
{
  const chart = BASE.concat([led('1301', 'Accounts Receivables', 'g1')]);
  const got = proof([T610, T611('1301')], [dr('1300', 151849)], chart);
  eq([got.state, got.difference_total_minor, got.differences.length], ['matched', 0, 0], 'A: the sibling folds, the proof is matched');
  eq(proof([T610, T611('1301')], [dr('1300', 151850)], chart).differences.length, 1, 'A: a real 0.01 difference still shows (one line, on the control)');
}
/* B · an unrelated ledger of the same amount */
{
  const chart = BASE.concat([led('1900', 'Staff advances', 'g1')]);
  const got = proof([T610, T611('1900')], [dr('1300', 151849)], chart);
  eq([got.state, got.differences.map((d) => d.code).sort()], ['unexplained', ['1300', '1900']], 'B: an unrelated ledger does not fold');
}
/* C · other group, and a role */
{
  const other = BASE.concat([led('1301', 'Accounts Receivables', 'g2')]);
  eq(proof([T610, T611('1301')], [dr('1300', 151849)], other).state, 'unexplained', 'C: a sibling in another group does not fold');
  const roled = BASE.concat([led('1301', 'Accounts Receivables', 'g1', 'something')]);
  eq(proof([T610, T611('1301')], [dr('1300', 151849)], roled).state, 'unexplained', 'C: a ledger with a role does not fold');
}
/* D · payables mirror */
{
  const chart = BASE.concat([led('2101', 'Accounts Payables', 'g1')]);
  const got = proof([{ code: '2100', net_minor: -50000 }, { code: '2101', net_minor: 12000 }], [{ code: '2100', debit_minor: 0, credit_minor: 38000 }], chart);
  eq([got.state, got.difference_total_minor], ['matched', 0], 'D: the payables sibling folds into the creditors control');
}
/* E · the not-named ledger and the sibling together */
{
  const chart = BASE.concat([led('1301', 'Accounts Receivables', 'g1'), led('1302', 'Trade Receivables', 'g1')]);
  const ours = [dr('1300', 100000), dr('1302', 51849)];
  eq(proof([T610, T611('1301')], ours, chart).state, 'matched', 'E: control + not-named ledger fold to their one control line, the sibling folds on both sides');
}
/* F · one reader */
{
  const chart = BASE.concat([led('1301', 'Accounts Receivables', 'g1'), led('1302', 'Trade Receivables', 'g1')]);
  eq(Owed.holdingLedgersOf(chart).debtors.map((x) => x.code), ['1302', '1301'], 'F: holding = unnamed then sibling');
  eq([Owed.siblingLedgersOf(chart).debtors.map((x) => x.code), Owed.unnamedLedgersOf(chart).debtors.map((x) => x.code)], [['1301'], ['1302']], 'F: each said once');
}
/* G · look-alikes, and the proof says what it folded */
{
  const chart = BASE.concat([led('1310', 'Provision for doubtful debts', 'g1'), led('1320', 'Customer deposits', 'g1'), led('2190', 'Accounts Payable - Director', 'g1'), led('1301', 'Accounts Receivables', 'g1')]);
  eq(Owed.holdingLedgersOf(chart).debtors.map((x) => x.code), ['1301'], 'G: only the sibling is in the holding list (debtors)');
  eq(Owed.holdingLedgersOf(chart).creditors.map((x) => x.code), [], 'G: the director ledger is not in the holding list (creditors)');
  for (const code of ['1310', '1320']) eq(proof([T610, T611(code)], [dr('1300', 151849)], chart).state, 'unexplained', 'G: ' + code + ' does not fold');
  eq(proof([{ code: '2100', net_minor: -50000 }, { code: '2190', net_minor: 12000 }], [{ code: '2100', debit_minor: 0, credit_minor: 38000 }], chart).state, 'unexplained', 'G: the director payable does not fold');
  const said = Un.foldProof([Object.assign({ their_name: 'Accounts Receivable' }, T610), Object.assign({ their_name: 'Accounts Receivables' }, T611('1301'))], [dr('1300', 151849)], chart, 'AUD').notes;
  eq(said, ['Their Accounts Receivables is compared with our 1300 as one line (a sibling of the control ledger).'], 'G: the fold is said in a note');
}
console.log(n + ' checks passed');
