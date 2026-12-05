/**
 * books-return-unmatched-note.test.cjs — the cash-basis return NAMES a payment that is not matched to an invoice (laneBooksEntry SIT run, 5 Dec 2026).
 * WHY       Receivables said the customer was settled while the cash BAS read 1A 0 (reg-au R13: an unallocated payment is not counted) and only said "A$100.00 short ... a sale with no tax on it".
 * HAND CASE a receipt of A$1,100.00 from Harbour Walk on account, never matched: the note reads "A$1,100.00 received from Harbour Walk is not matched to an invoice, so the cash basis does not count it
 *           yet. Match it to the invoice."; a payment to a supplier reads "paid to"; nothing unmatched = no note; the accrual basis asks nothing (notesWith with cash false adds none).
 * Run: the api test runner on CI or a SIT box
 * CARD      14-accounting/gst-returns
 * UNIT      lib/books-return-tax-basis.js unmatchedNotes · notesWith
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const parties = require('../lib/books-store-parties');
const basis = require('../lib/books-return-tax-basis');

(async () => {
  let rows = [{ party_id: 'p1', side: 'receivable', currency: 'AUD', open_minor: '110000' }];
  const handle = { query: async () => ({ rows }) };
  parties.partyNames = async () => ({ p1: 'Harbour Walk', s1: 'Kumar Supplies' });
  const period = { start: '2026-10-01', end: '2026-12-31' };

  const one = await basis.unmatchedNotes(handle, 'e1', period, 'AUD');
  assert.strictEqual(one.length, 1);
  assert.ok(/received from Harbour Walk is not matched to an invoice, so the cash basis does not count it yet\. Match it to the invoice\./.test(one[0]), one[0]);
  assert.ok(/1,100\.00/.test(one[0]), 'the figure is the payment, to the cent: ' + one[0]);
  console.log('   ok   a receipt on account is named: ' + one[0]);

  rows = [{ party_id: 's1', side: 'payable', currency: 'AUD', open_minor: '33000' }];
  const paid = await basis.unmatchedNotes(handle, 'e1', period, 'AUD');
  assert.ok(/paid to Kumar Supplies is not matched/.test(paid[0]), paid[0]);
  console.log('   ok   a payment to a supplier reads "paid to"');

  rows = [];
  assert.deepStrictEqual(await basis.unmatchedNotes(handle, 'e1', period, 'AUD'), []);
  console.log('   ok   nothing unmatched = no note');

  const given = { marked: { notes: ['m'] }, based: { notes: ['b'] }, ledgerRows: [], currency: 'AUD', handle, entity: 'e1', period };
  rows = [{ party_id: 'p1', side: 'receivable', currency: 'AUD', open_minor: '110000' }];
  const cash = await basis.notesWith(['engine'], Object.assign({ cash: true }, given));
  const accrual = await basis.notesWith(['engine'], Object.assign({ cash: false }, given));
  assert.ok(cash.length === accrual.length + 1 && /not matched to an invoice/.test(cash[cash.length - 1]), 'only the cash basis names it');
  assert.ok(accrual.indexOf('engine') === 0 && accrual.includes('m') && accrual.includes('b'), 'the engine, marked and basis notes still come first');
  console.log('   ok   notesWith: the cash basis adds the sentence, the accrual basis adds nothing');
  console.log('\n  ✓ 4 passed');
})().catch((failure) => { console.log('FAIL ' + (failure && failure.stack ? failure.stack : failure)); process.exitCode = 1; });
