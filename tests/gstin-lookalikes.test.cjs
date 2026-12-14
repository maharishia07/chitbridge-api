/**
 * gstin-lookalikes.test.cjs — a junk GSTIN ('AB…') never becomes a state: the Tally party master and the till's shop state_code read it through lib/buyer-state (STD 2b, 13 Dec 2026).
 * HAND FIGURES: a real '33…' party → state name Tamil Nadu; '29…' → Karnataka; 'AB…' → no state name (was 'AB'); no GSTIN → none.
 * Till: shop GSTIN '33…' → '33'; 'AB…' → null (was 'AB'); '99…' → null; a pack with no state split → null whatever the GSTIN.
 * 97 (Other Territory) is a state for sign-up, the till and the books alike; 25, 28 and 99 are none.
 * Undo the fix and the 'AB' cases fail. Pure; no database.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-tally.js
 * MIN unit-per-rule
 * MIN refusal-path
 */
// @guard
'use strict';
const assert = require('assert');
const T = require('../lib/books-tally');
const till = require('../routes/till');

const PARTY = '22222222-2222-4222-8222-222222222222';
const L = (code, dr, cr, party_id) => ({ code, dr_minor: dr, cr_minor: cr, party_id: party_id || null });
const accounts = [['1300', 'Customers', 'Sundry Debtors', 'debtors'], ['4000', 'Sales', 'Sales Accounts', 'sales']].map(([code, name, tally_group, role]) => ({ code, name, tally_group, role, is_group: false }));
const entries = [{ entry_id: 'e1', entry_no: 'JV/1', posting_date: '2026-09-05', event_type: 'sale_bill', narration: null, lines: [L('1300', 1000, 0, PARTY), L('4000', 0, 1000)] }];
const dec = (minor) => String(minor);

/** the Tally masters file for one customer with this GSTIN */
function mastersFor(gstin) {
  const parties = [{ party_id: PARTY, name: 'Ravi', legal_name: 'Ravi Stores', gstin, customer: true }];
  const built = T.build({ entries, accounts, parties, items: [], bill_nos: {}, dec });
  return built.files.find((file) => file.name === 'tally-masters.xml').data;
}
const stateOf = (xml) => (/<LEDSTATENAME>([^<]*)<\/LEDSTATENAME>/.exec(xml) || [])[1];

assert.strictEqual(stateOf(mastersFor('33ABCDE1234F1Z5')), 'Tamil Nadu', 'real 33 → Tamil Nadu');
assert.strictEqual(stateOf(mastersFor('29ABCDE1234F1Z5')), 'Karnataka', 'real 29 → Karnataka');
assert.strictEqual(stateOf(mastersFor('ABABCDE1234F1Z5')), '', "junk 'AB…' → no state, never 'AB'");
assert.strictEqual(stateOf(mastersFor(null)), '', 'no GSTIN → no state');

const shopState = (gstin, split) => till.shopRegistration({ user_id: 'u' }, {}, gstin, split, null).state_code;
assert.strictEqual(shopState('33ABCDE1234F1Z5', true), '33', 'till: real shop GSTIN → 33');
assert.strictEqual(shopState('ABABCDE1234F1Z5', true), null, "till: junk shop GSTIN → none, never 'AB'");
assert.strictEqual(shopState('99ABCDE1234F1Z5', true), null, 'till: 99 names no state → none');
assert.strictEqual(shopState('33ABCDE1234F1Z5', false), null, 'till: no state split → none (unchanged)');

/* 97 is the GST portal's Other Territory: sign-up accepts it, so the till and the books must too. 25 and 28 were retired, 99 is the centre's own, 'AB' is junk: none names a state. */
const states = require('../lib/buyer-state');
const tax = require('../lib/tax');
const numberOf = (code) => code + 'ABCDE1234F1Z5';
assert.strictEqual(shopState(numberOf('97'), true), '97', 'till: a 97 shop keeps its state');
for (const code of ['25', '28']) assert.strictEqual(shopState(numberOf(code), true), null, 'till: the retired code ' + code + ' names no state');
for (const code of ['33', '97']) assert.strictEqual(states.isStateCode(code), true, code + ' is a state code');
for (const code of ['25', '28', '99', 'AB', '', null]) assert.strictEqual(states.isStateCode(code), false, JSON.stringify(code) + ' is not a state code');
const placeFor = (buyer, shop) => states.placeOfSupplyOf({ number: numberOf(buyer), shopState: states.shopStateOf(numberOf(shop)) });
assert.deepStrictEqual(placeFor('97', '33'), { state: '97', source: 'customer', assumed: false }, 'books: a 97 buyer is known');
for (const code of ['25', '28', '99', 'AB']) assert.strictEqual(placeFor(code, '33'), null, 'books: buyer ' + code + ' waits, it is never swapped for the shop');
assert.strictEqual(states.buyerStateOf({ listed: 'Other Territory' }), '97', 'the list may say it by name');
for (const listed of ['97', 'Other Territory']) assert.deepStrictEqual(states.placeOfSupplyOf({ listed, shopState: '33' }), { state: '97', source: 'customer', assumed: false }, 'books: the list says ' + listed + ', no number');
assert.deepStrictEqual(states.placeOfSupplyOf({ given: '97', shopState: '33' }), { state: '97', source: 'given', assumed: false }, 'books: a person names 97');
assert.strictEqual(states.placeOfSupplyOf({ given: '99', shopState: '33' }), null, 'books: a person names 99: it waits');
assert.strictEqual(states.placeOfSupplyOf({ shopState: states.shopStateOf(numberOf('25')) }), null, 'books: a shop with an old 25 number and no buyer: it waits, no state is assumed');
const { gstinStateOk } = require('../lib/profile');
for (const [code, isState] of [['33', true], ['97', true], ['25', false], ['28', false], ['99', false]]) assert.strictEqual(gstinStateOk(numberOf(code)), isState, 'sign-up: ' + code);
assert.strictEqual(tax.supplyType('97', '33'), 'inter', 'a 97 shop to a Tamil Nadu buyer: inter');
assert.strictEqual(tax.supplyType('33', '97'), 'inter', 'a Tamil Nadu shop to a 97 buyer: inter');
assert.strictEqual(tax.supplyType('97', '97'), 'intra', '97 to 97: inside one state');
const profileSource = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'profile.js'), 'utf8');
assert.ok(/return isStateCode\(stateOfGstin\(gstin\)\)/.test(profileSource) && !/=== '97'/.test(profileSource), 'sign-up asks the one rule, it keeps no list of its own');
console.log('gstin-lookalikes: tally party state and till shop state, hand cases ok · 39 checks');
