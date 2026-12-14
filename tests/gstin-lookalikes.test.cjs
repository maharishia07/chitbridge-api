/**
 * gstin-lookalikes.test.cjs — a junk GSTIN ('AB…') never becomes a state: the Tally party master and the till's shop state_code read it through lib/buyer-state (STD 2b, 13 Dec 2026).
 * HAND FIGURES: a real '33…' party → state name Tamil Nadu; '29…' → Karnataka; 'AB…' → no state name (was 'AB'); no GSTIN → none.
 * Till: shop GSTIN '33…' → '33'; 'AB…' → null (was 'AB'); '99…' → null; a pack with no state split → null whatever the GSTIN.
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
console.log('gstin-lookalikes: tally party state and till shop state, hand cases ok · 8 checks');
