// @guard
/**
 * tests/acc-279-unsaid-supplier-itc.test.cjs — ACC-279 (option a): a received document whose supplier's registration was NEVER SAID is not claimed as input credit, and the credit that is not claimed is NAMED, never dropped.
 * OWNER     cb-accounting
 * RISK      money (credit on a return) · LOCAL BRANCH l2/acc279-local-1214, NOT PUSHED: waits for Athi's evening decision
 * OWNS      the red case from the figures sent to the coordinator: IN shop (regular), a purchase of taxable 100.00 with CGST 9.00 + SGST 9.00 (tax 18.00)
 * CALLED BY nothing yet (not enrolled: the branch is local)
 * CARD      14-accounting/README
 * FLOW      tax-lines.ledger(entries, me) → itc + rows; supplier RegType absent → today 18.00 claimed (RED); wanted: 0 claimed, held_itc 18.00 named with the words below and the supplier to open
 * FAILS WHEN  an absent supplier word is read as regular (credit taken), or the unclaimed credit is not carried on the ledger result with the supplier's name
 * Athi's rule of 14 Dec 14:31: "if not value, we should not treat it as zero, but have to ask and confirm".
 * WORDS (return row): "Supplier's registration not known: 18.00 not claimed. Confirm it." leading to the supplier (party id); the figure is in the shop's currency, said with its code (never a bare 18.00).
 * Run: node tests/acc-279-unsaid-supplier-itc.test.cjs · no DB, no network. Option (a): the expense-chit supplier (tax-copy.js:639, books posted the input tax against a tax invoice) stays 'regular'.
 */
'use strict';
const T = require('../lib/tax-lines');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const invoice = { ValDtls: { AssVal: 100, CgstVal: 9, SgstVal: 9, IgstVal: 0, CesVal: 0, TotInvVal: 118 } };
const me = { RegType: 'regular', Country: 'IN' };
const received = (seller, extra) => Object.assign({ chit_id: 'c1', direction: 'received', sells: false, invoice, seller, buyer: me, provisional: false }, extra || {});

console.log('\n== ACC-279 · an unsaid supplier registration is not read as regular ==\n');
const absent = T.ledger([received({ LglNm: 'Supplier A', entity_id: 'sup-a' })], me);
ok('supplier RegType ABSENT: no input credit is claimed (today 18.00 is: RED)', absent.itc.tax === 0, 'itc tax ' + absent.itc.tax + ' (cgst ' + absent.itc.cgst + ', sgst ' + absent.itc.sgst + ')');
ok('the 18.00 is NAMED as held, not dropped: ledger().held_itc.tax is 18 (RED: the key does not exist)', !!absent.held_itc && absent.held_itc.tax === 18, JSON.stringify(absent.held_itc));
ok('the held row names the supplier to open', !!absent.rows[0] && absent.rows[0].side === 'no-itc' && absent.rows[0].itc_held_for === 'registration_unknown', JSON.stringify(absent.rows[0] && { side: absent.rows[0].side, why: absent.rows[0].itc_held_for }));
const regular = T.ledger([received({ LglNm: 'Supplier B', RegType: 'regular', Gstin: '29ABCDE1234F1Z5' })], me);
ok('control: a supplier that SAID regular is still claimed, 18.00', regular.itc.tax === 18 && !regular.held_itc, JSON.stringify(regular.itc));
const unregistered = T.ledger([received({ LglNm: 'Supplier C', RegType: 'unregistered' })], me);
ok('control: a supplier that said unregistered is not claimed and nothing is held (it is not unknown)', unregistered.itc.tax === 0 && !unregistered.held_itc, JSON.stringify(unregistered.held_itc));
const expense = T.ledger([received({ LglNm: 'Expense', RegType: 'regular' }, { expense_itc: true })], me);
ok('option (a): the expense-chit supplier (tax invoice, books posted the tax) is still claimed, 18.00', expense.itc.tax === 18, JSON.stringify(expense.itc));
console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
