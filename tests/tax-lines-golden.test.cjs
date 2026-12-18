#!/usr/bin/env node
// @guard
/**
 * tax-lines-golden.test.cjs — lib/tax-lines.js answers the same bytes after its readability split: unit, refusal and fail closed
 *
 * OWNS      the replay of tests/fixtures/tax-lines-golden.json: walkIn, partyOf, invoiceFor and ledger over a fixed set of inputs (a walk-in, a foreign buyer, a
 *           registered buyer, an unknown seller, a credit and a debit note, purchases with and without credit). The fixture was recorded from the code BEFORE the split
 *           (`--golden-write`), never from the split code. A refusal input (no invoice, a self supply) is in the set; a changed answer fails closed (exit 1).
 *           lib/tax-lines-notes.js (moved out of tax-lines.js): each reader answers its empty value for no ledger (refusal) and is the same function tax-lines exports.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      inputs below → the four functions → JSON → compared with the fixture byte for byte
 */
'use strict';
const fs = require('fs');
const path = require('path');
const taxLines = require('../lib/tax-lines');
const notes = require('../lib/tax-lines-notes');

const FIXTURE = path.join(__dirname, 'fixtures', 'tax-lines-golden.json');
const sellerIn = { Gstin: '27AAAAA0000A1Z5', LglNm: 'Shop', State: '27', Country: 'IN', RegType: 'regular' };
const sellerAu = { Gstin: null, LglNm: 'Aussie', State: null, Country: 'AU', RegType: 'regular', timezone: 'Australia/Sydney' };
const lines = [{ description: 'Tea', qty: 2, unit_price: 100, gst_rate: 5, hsn: '0902' }, { description: 'Pen', qty: 1, unit_price: 50, gst_rate: 18 }];
const rows = [
  null,
  {},
  { gstn: '27AAAAA0000A1Z5', display_name: 'Ravi', country: 'in', address: ' 1 High St ' },
  { gstn: '29BBBBB1111B1Z6', display_name: 'Sam', policy_flags: { regtype: 'composition' } },
  { display_name: 'Walk', country: 'au', address: '   ' },
  { gstn: '07CCCCC2222C1Z7', country: 'AE', tax_registration: 'unregistered' }
];
const walks = [
  [sellerIn, {}], [sellerIn, null], [sellerIn, { Country: 'US' }], [sellerIn, { State: '29' }], [sellerIn, { place_of_supply: '07', country: 'in' }],
  [sellerAu, {}], [sellerAu, { Country: 'NZ' }], [{}, {}], [null, null], [{ country: 'ae', state: 'Dubai' }, { Pos: 12 }]
];
const bill = (entry) => Object.assign({ invoice: { ValDtls: { AssVal: 100, CgstVal: 9, SgstVal: 9, TotInvVal: 118 }, DocDtls: { Typ: 'INV' } }, seller: sellerIn, buyer: { entity_id: 'b' }, at: '2026-12-01' }, entry);
const entries = [
  bill({ direction: 'sent', chit_id: 'c1' }),
  bill({ direction: 'sent', chit_id: 'c2', purpose: 'credit_note' }),
  bill({ direction: 'sent', chit_id: 'c3', purpose: 'debit_note' }),
  bill({ direction: 'received', chit_id: 'c4', seller: { RegType: 'regular', entity_id: 's' } }),
  bill({ direction: 'received', chit_id: 'c5', purpose: 'credit_note', seller: { RegType: 'regular', entity_id: 's' } }),
  bill({ direction: 'received', chit_id: 'c6', seller: { RegType: 'unregistered', entity_id: 's' } }),
  bill({ direction: 'sent', chit_id: 'c7', sells: false }),
  bill({ direction: 'sent', chit_id: 'c8', seller: { entity_id: 'x' }, buyer: { entity_id: 'x' } }),
  bill({ direction: 'sent', chit_id: 'c9', expense_no_itc: true }),
  { direction: 'sent', chit_id: 'c10' },
  null,
  bill({ direction: 'sent', chit_id: 'c11', invoice: { ValDtls: { AssVal: 50, IgstVal: 9, TotInvVal: 59 }, DocDtls: { Typ: 'CRN' } } })
];
const invoices = [
  { lines, seller: sellerIn, buyer: { Gstin: '29BBBBB1111B1Z6', State: '29', Country: 'IN' }, bill_day: '2026-12-01', chit_id: 'k1' },
  { lines, seller: sellerIn, buyer: {}, bill_day: '2026-12-01', chit_id: 'k2' },
  { lines, seller: sellerIn, buyer: { Country: 'US' }, bill_day: '2026-12-01', is_export: true },
  { lines, seller: sellerAu, buyer: {}, chit_id: 'k3' },
  { lines, seller: { Country: 'IN', State: '27', RegType: 'unknown' }, buyer: {}, chit_id: 'k4' },
  { lines, seller: sellerIn, buyer: {}, purpose: 'credit_note', chit_id: 'k5', frozen: true },
  { lines: [{ description: 'Gone', qty: 1, unit_price: 5, gst_rate: 5, removed: true }], seller: sellerIn, buyer: {} },
  { lines: [{ description: 'Freight', qty: 1, unit_price: 1000, rcm_category: 'gta' }], seller: sellerIn, buyer: { Gstin: '27BBBBB1111B1Z6', State: '27' } },
  null
];
const run = (call) => {
  try { return call(); } catch (failure) { return { threw: String(failure && failure.message).slice(0, 80) }; }
};
const answers = () => ({
  walkIn: walks.map(([seller, buyer]) => run(() => taxLines.walkIn(seller, buyer))),
  partyOf: rows.map((row) => run(() => taxLines.partyOf(row, { extra: 1 }))),
  invoiceFor: invoices.map((input) => run(() => taxLines.invoiceFor(input))),
  ledger: [sellerIn, { RegType: 'composition' }, null].map((me) => run(() => taxLines.ledger(entries, me))).concat([run(() => taxLines.ledger(null, null))])
});
const text = JSON.stringify(answers(), null, 1);
let checks = 0;
if (process.argv.includes('--golden-write')) {
  fs.writeFileSync(FIXTURE, text);
  console.log('  recorded ' + text.length + ' bytes');
} else {
  checks++;
  const same = fs.existsSync(FIXTURE) && fs.readFileSync(FIXTURE, 'utf8') === text;
  console.log((same ? '  ok    ' : '  FAIL  ') + 'walkIn, partyOf, invoiceFor and ledger answer the recorded bytes (a changed answer fails closed)');
  if (!same) process.exitCode = 1;
}
const check = (label, condition) => {
  checks++;
  console.log((condition ? '  ok    ' : '  FAIL  ') + label);
  if (!condition) process.exitCode = 1;
};
const month = { reversed: [1], not_in_books: [2], tax_differs: [3], expense_no_tax: [4], typed_in_return: { n: 1 }, filing_period: 'quarterly', rows: [{ prior_period: 'p' }, {}] };
check('no ledger answers the empty value of each reader (refusal: nothing invented)', [notes.reversedOf(null), notes.notInBooksOf(null), notes.taxDiffersOf(null), notes.expenseNoTaxOf(null), notes.priorPeriodOf(null)].every((list) => Array.isArray(list) && !list.length) && !Object.keys(notes.typedKeysOf(null)).length);
check('a month answers the lists it holds and omits the typed keys it lacks', notes.reversedOf(month)[0] === 1 && notes.priorPeriodOf(month).join() === 'p' && Object.keys(notes.typedKeysOf(month)).sort().join() === 'filing_period,typed_in_return');
check('a bill with no lines, or a stated export, is not judged (fail closed: null, never a refusal of a good bill)', notes.unlistedRateOf('AU', [], {}) === null && notes.unlistedRateOf('AU', [{ gst_rate: 15 }], { exported: true }) === null);
check('tax-lines exports the same functions (one reader each)', taxLines.reversedOf === notes.reversedOf && taxLines.unlistedRateOf === notes.unlistedRateOf && taxLines.typedKeysOf === notes.typedKeysOf);
console.log(checks + ' checks');
