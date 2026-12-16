/**
 * books-memory-entry-day.test.cjs — THE IN-MEMORY STORE ANSWERS entryDayOf AND THE KEYED inputTaxOfChits AS THE REAL STORE DOES.
 * A refund against a keyed sale invoice (no chit; its entry id is the key) reads the sale's own posting day to judge the tax rate then in force, and the tax its entry carried.
 * HAND FIGURES: a sale posted 2025-08-14 with CGST 6.00 + SGST 6.00 (credits, so -600 each as dr - cr) → entryDayOf = '2025-08-14'; the keyed read of [its entry id] for August gives
 * { output_cgst: -600, output_sgst: -600 }; a chit-keyed read of the same id gives nothing; an entry that is not in this shop (or not at all) has no day (null).
 * Run: node tests/books-memory-entry-day.test.cjs
 * CARD      16-finance/README
 * UNIT      tests/support/books-memory.cjs entryDayOf · inputTaxOfChits(by 'entry')
 * MIN unit-per-rule
 * MIN refusal-path
 */
// @guard
'use strict';
const { create } = require('./support/books-memory.cjs');
let fail = 0;
const ok = (name, cond, why) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : '\n          ' + (why || ''))); };
(async () => {
  const S = create(), E = '11111111-1111-4111-8111-111111111111', OTHER = '33333333-3333-4333-8333-333333333333';
  const acct = (code, role) => S.insertAccount(null, E, { code, name: role, nature: 'liability', role }); /* the twin (like the real store) answers the new account's id itself */
  const cgst = await acct('2201', 'output_cgst'), sgst = await acct('2202', 'output_sgst');
  const posted = await S.insertEntry(null, E, { entry_no: 'SV/1', posting_date: '2025-08-14', fiscal_year: '2025-26', period: 5, event_type: 'sale_invoice', currency: 'INR', total_minor: 1200, source_ref: 'ev:sale_invoice:k1' });
  await S.insertLines(null, E, posted.entry_id, [{ line_no: 1, account_id: cgst, dr_minor: 0, cr_minor: 600, currency: 'INR' }, { line_no: 2, account_id: sgst, dr_minor: 0, cr_minor: 600, currency: 'INR' }]);
  console.log('\n══ the in-memory store: entryDayOf and the keyed tax read ══\n');
  ok('the day the entry posted', (await S.entryDayOf(null, E, posted.entry_id)) === '2025-08-14');
  ok('another shop sees no day for it', (await S.entryDayOf(null, OTHER, posted.entry_id)) === null);
  ok('an entry that does not exist has no day', (await S.entryDayOf(null, E, '99999999-9999-4999-8999-999999999999')) === null);
  const roles = ['output_cgst', 'output_sgst'];
  const keyed = await S.inputTaxOfChits(null, E, [posted.entry_id], roles, '2025-08-01', '2025-09-01', 'entry');
  ok('the keyed read gives the tax the entry carried', JSON.stringify(keyed[posted.entry_id]) === JSON.stringify({ output_cgst: -600, output_sgst: -600 }), JSON.stringify(keyed));
  ok('read by chit, the same key finds nothing (a keyed sale has no chit)', Object.keys(await S.inputTaxOfChits(null, E, [posted.entry_id], roles, '2025-08-01', '2025-09-01')).length === 0);
  ok('a month the sale is not in finds nothing', Object.keys(await S.inputTaxOfChits(null, E, [posted.entry_id], roles, '2025-09-01', '2025-10-01', 'entry')).length === 0);
  console.log(fail ? '\n  ✗ ' + fail + ' failed' : '\n  all ok');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
