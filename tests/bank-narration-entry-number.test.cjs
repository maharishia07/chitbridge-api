'use strict';
// @guard
/**
 * tests/bank-narration-entry-number.test.cjs: a bill with no number of its own reads as its entry number (OP-12). A bank narration names it by that whole number; the bare figure
 * "12" alone never does, so it cannot make a sure match by chance. The real matcher (lib/bank-recon), no database. Run: node tests/bank-narration-entry-number.test.cjs
 */
const Recon = require('../lib/bank-recon');

let failed = 0;
const ok = (what, cond, info) => { if (cond) console.log('  ok   ' + what); else { failed++; console.log('  FAIL ' + what + ' ' + JSON.stringify(info)); } };

const open_items = ['OP-12', 'OP-13'].map((number) => ({ ref: 'ev:expense:' + number, bill_no: number, party: 'p-' + number, side: 'customer', open_minor: 45000, currency: 'AUD' }));
const asked = (narration) => Recon.suggest({ date: '2026-12-30', narration, credit_minor: 45000, debit_minor: 0 }, { country: 'AU', open_items, parties: [] });
const sure = (answer) => (answer && answer.sure === true ? answer.against[0].bill_no : null);

const whole = asked('DIRECT CREDIT OP-12');
ok('the whole entry number names its bill', sure(whole) === 'OP-12', whole);
for (const narration of ['DIRECT CREDIT 12', 'TRANSFER REF 12', 'PAYMENT 12 MAIN ST']) {
  const answer = asked(narration);
  ok('"' + narration + '" names no bill', sure(answer) === null, answer);
}
process.exitCode = failed ? 1 : 0;
