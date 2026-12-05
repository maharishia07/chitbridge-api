// @guard
/**
 * card-clearing-p11-credit.test.cjs — walk 5 Dec row P-11 / W-54: a bank credit of NZ$690.00 posted to the card clearing ledger (Dr 1500 · Cr 1520) with NO card sales behind it leaves 1520 in CREDIT 69,000.
 * HAND-COMPUTED (minor units): 690.00 x 100 = 69,000. Sales present: takings Dr 1520 69,000 then the same payout Cr 1520 69,000 → net 0 → nothing to say. Takings 80,000, payout 69,000 → debit 11,000 → not a credit.
 * ONE READER: the credit is read by lib/books-card-clearing.unmatchedClearing (via unmatchedOf); the To do row clearing_not_cleared and the trial balance take it, and the P&L sentence (journey 08-pl) must read the same function, never a second query.
 * Run: node tests/card-clearing-p11-credit.test.cjs
 */
'use strict';
const path = require('path');
const Clearing = require(path.join(__dirname, '..', 'lib', 'books-card-clearing.js'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const chart = [{ account_id: 'c1', code: '1520', name: 'Card settlements', role: 'card' }, { account_id: 'b1', code: '1500', name: 'Bank', role: 'bank' }];
const handleOf = (net) => ({ query: async () => ({ rows: [{ account_id: 'c1', net_minor: String(net) }] }) });
(async () => {
  const credit = await Clearing.unmatchedClearing(handleOf(-69000), 'e1', chart, '2026-12-05', 'NZD');
  ok('P-11: no sales, 69,000 paid in -> 1520 in credit 69,000 (NZD)', credit.length === 1 && credit[0].code === '1520' && credit[0].unmatched_minor === 69000 && credit[0].currency === 'NZD', JSON.stringify(credit));
  const rows = [];
  Clearing.addUnmatchedRow((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), credit);
  ok('the To do row carries 69,000 and sends the owner to Bank', rows.length === 1 && rows[0].kind === 'clearing_not_cleared' && rows[0].items[0].unmatched_minor === 69000 && rows[0].action.screen === 'bank', JSON.stringify(rows));
  const settled = await Clearing.unmatchedClearing(handleOf(0), 'e1', chart, '2026-12-05', 'NZD');
  ok('REVERSE: sales present (takings 69,000 then payout 69,000 = net 0) -> no credit', settled.length === 0);
  const none = [];
  Clearing.addUnmatchedRow((kind) => none.push(kind), settled);
  ok('REVERSE: no To do row', none.length === 0);
  const debit = await Clearing.unmatchedClearing(handleOf(11000), 'e1', chart, '2026-12-05', 'NZD');
  ok('REVERSE: takings 80,000, payout 69,000 -> debit 11,000 is not a credit', debit.length === 0);
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
