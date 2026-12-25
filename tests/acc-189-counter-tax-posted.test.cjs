// @guard
/**
 * tests/acc-189-counter-tax-posted.test.cjs - ACC-189: THE TAX THE COUNTER SPLITS IS THE TAX THE BOOKS HOLD (India, price including tax).
 *
 * OWNS      the proof that ONE Rs 120.00 counter sale at 5%, price including tax, keeps its figures from the tax engine to the journal: tax.determine() is asked the way the
 *           counter asks it (till.html billMoney), its invoice is handed to the books unchanged, and the day close posts it. No tax figure is typed into the bill.
 * HAND FIGURES (paise): each head = 120.00 x 2.5 / 105 = 2.857 -> 2.86 -> 286, rounded on its own; output tax 572; taxable = 12000 - 572 = 11428.
 *           Dr Cash 12000 = Cr Sales 11428 + Cr CGST 286 + Cr SGST 286. The plain figures (11429 and 571) are NOT what is posted.
 * REPLACES  the "naive figures" check of tests/till-rate-door.test.cjs, which could not fail once the check above it held.
 * CALLED BY scripts/guards.cjs (CI). In-memory books (tests/support/books-harness): no database.
 * CARD      14-accounting
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (same) pass++; else fail++;
  console.log((same ? '   ok   ' : '   FAIL ') + name + (same ? '' : '\n          got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want)));
};
const SHOP = '11111111-1111-4111-8111-189189189189', BILL = 'a0000000-0000-4000-8000-000000000189', GSTIN = '33ABCDE1234F1Z5';
const DAY = '2026-11-05', AT = DAY + 'T05:00:00Z';
const SETTING = { enabled: true, walkin_grain: 'day', country: 'IN', functional_currency: 'INR' };

(async () => {
  console.log('\n== ACC-189: a Rs 120 counter sale including 5% GST, from the engine to the books ==\n');
  const X = H.load();
  if (!X.src.dir) { console.log('   FAIL the books engines were not found: ' + X.src.why); process.exitCode = 1; return; }
  const hooks = require(path.join(H.API, 'lib', 'books-hooks')), taxCopy = require(path.join(H.API, 'lib', 'tax-copy')), tax = require(path.join(H.API, 'lib', 'tax'));

  const invoice = tax.determine({
    seller: { Gstin: GSTIN, LglNm: 'Kaveri Mess', State: '33', Country: 'IN', RegType: 'regular' },
    buyer: { LglNm: 'Walk-in', Gstin: '', State: '', RegType: 'unregistered', Country: 'IN', Pos: '33' },
    lines: [{ name: 'Veg Meals', hsn: '996331', qty: 1, unit_price: 120, gst_rate: 5 }],
    priceIncludesTax: true, zeroRated: false, asOf: DAY
  });
  const bill = { chit_id: BILL, purpose: 'order', currency_code: 'INR', created_at: AT, current_status: 'delivered', sender_entity_id: null,
    business_json: { bill_no: 'C1-0001', till: { id: 'C1' }, billed_at: AT, payment: { parts: [{ how: 'Cash', amount: 120 }] }, invoice } };
  taxCopy.copyOf = async () => bill;
  taxCopy.entryFor = async (copy) => ({ sells: true, invoice: copy.business_json.invoice, me: { entity_id: SHOP } });
  X.store.counterBills = async () => [bill];
  X.T.identities.push({ identity_id: SHOP, gstn: GSTIN, display_name: 'Kaveri Mess', country: 'IN', policy_flags: { gst_registration: 'regular' } });
  await X.store.saveSetting(X.db, SHOP, SETTING);
  await X.B.enable(X.db, SHOP, { by: SHOP, today: DAY }); hooks.forget(SHOP);

  const closed = await hooks.postDay(SHOP, 'C1', DAY, { setting: SETTING });
  const entries = X.T.entries.filter((entry) => entry.entity_id === SHOP);
  eq('the day close posts the sale as one entry', [!!(closed && closed.entry_no), entries.length], [true, 1]);
  const roleOf = (line) => (X.T.accounts.find((account) => account.account_id === line.account_id) || {}).role;
  const posted = X.T.lines.filter((line) => entries.some((entry) => entry.entry_id === line.entry_id)).map((line) => [roleOf(line), Number(line.dr_minor || 0), Number(line.cr_minor || 0)]);
  const side = (role, at) => posted.filter((line) => line[0] === role).reduce((sum, line) => sum + line[at], 0);
  eq('the books hold Sales 114.28, output CGST 2.86 and output SGST 2.86 (the engine\'s own split)', [side('sales', 2), side('output_cgst', 2), side('output_sgst', 2)], [11428, 286, 286]);
  eq('cash in is the Rs 120.00 the customer paid, and the entry has no other line', [side('cash', 1), posted.length], [12000, 4]);
  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('   FAIL threw: ' + (e && e.stack)); process.exitCode = 1; });
