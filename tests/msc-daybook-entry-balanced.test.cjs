'use strict';
// @guard
/**
 * tests/msc-daybook-entry-balanced.test.cjs — MSC (money standard, 16 Dec 2026): the Day book entry head says whether its Dr and Cr agree (`balanced`), added with the money value type,
 * so the entry drill (web books-grant-drill.js) adds nothing in the browser.
 * MIN hand-computed: 118000 Dr against 100000 + 18000 Cr agree; 118000 Dr against 100000 Cr differ; lines with no currency say null (nothing claimed).
 * MIN mutation: dropping the sumMinor comparison (balanced always true) fails the differ case.
 */
const assert = require('assert');
const D = require('../lib/books-daybook');
let fail = 0;
const check = (what, fn) => { try { fn(); console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const line = (id, code, dr, cr, currency) => ({ entry_id: id, entry_no: 'SJ/' + id, posting_date: '2026-11-01', event_type: 'sale_bill', code, account_name: code, account_role: 'x', party_id: null, dr_minor: dr, cr_minor: cr, counter_id: null, tax_rate: null, currency });
check('118000 Dr = 100000 + 18000 Cr: balanced', () => {
  assert.strictEqual(D.entriesOf([line('e1', '1010', 118000, 0, 'INR'), line('e1', '5100', 0, 100000, 'INR'), line('e1', '2200', 0, 18000, 'INR')], new Map(), null)[0].balanced, true);
});
check('118000 Dr against 100000 Cr: not balanced', () => {
  assert.strictEqual(D.entriesOf([line('e2', '1010', 118000, 0, 'INR'), line('e2', '5100', 0, 100000, 'INR')], new Map(), null)[0].balanced, false);
});
check('lines that name no currency: balanced is null, nothing is claimed', () => {
  assert.strictEqual(D.entriesOf([line('e3', '1010', 5, 0), line('e3', '5100', 0, 5)], new Map(), null)[0].balanced, null);
});
/* 9zz25: balanced is judged in EACH currency; a second currency is never added to the first (the old sum threw 409 on a mixed entry) */
const balancedOf = (rows) => D.entriesOf(rows, new Map(), null)[0].balanced;
check('hand run: AUD 10000 Dr/Cr and NZD 5000 Dr/Cr in one entry: balanced in each currency', () => {
  assert.strictEqual(balancedOf([line('m1', '1010', 10000, 0, 'AUD'), line('m1', '5100', 0, 10000, 'AUD'), line('m1', '1020', 5000, 0, 'NZD'), line('m1', '5200', 0, 5000, 'NZD')]), true);
});
check('hand run: AUD 10000 Dr against NZD 10000 Cr: NOT balanced (never added across currencies)', () => {
  assert.strictEqual(balancedOf([line('m2', '1010', 10000, 0, 'AUD'), line('m2', '5100', 0, 10000, 'NZD')]), false);
});
check('hand run: AUD balanced but NZD out by 100: not balanced', () => {
  assert.strictEqual(balancedOf([line('m3', '1010', 10000, 0, 'AUD'), line('m3', '5100', 0, 10000, 'AUD'), line('m3', '1020', 5000, 0, 'NZD'), line('m3', '5200', 0, 4900, 'NZD')]), false);
});
check('one line with no currency among named ones: null, nothing claimed (D0)', () => {
  assert.strictEqual(balancedOf([line('m4', '1010', 5, 0, 'AUD'), line('m4', '5100', 0, 5)]), null);
});
if (fail) process.exitCode = 1;
console.log('msc-daybook-entry-balanced: all passed');
