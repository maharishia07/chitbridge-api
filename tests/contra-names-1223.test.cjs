// @guard
/* tests/contra-names-1223.test.cjs — a typed move between two accounts is worded with their NAMES (23 Dec 2026, T-account lane).
 * HAND-COMPUTED  chart: 1400 Cash on hand (role cash), 1500 Business bank account (role bank), 1510 Business savings account
 *   from 1500 to 1510, no words typed → "Moved from Business bank account to Business savings account"
 *   from 'cash' to 'bank' (roles) → "Moved from Cash on hand to Business bank account"; a typed narration is kept as typed; an unknown key stays as typed.
 * GUARD: put the codes back in the default words, or drop the chart read in contra(), and this fails.   CARD 14-accounting/books */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const P = require('../lib/books-period');
const accounts = [{ code: '1400', role: 'cash', name: 'Cash on hand' }, { code: '1500', role: 'bank', name: 'Business bank account' }, { code: '1510', role: null, name: 'Business savings account' }];
const index = { byCode: new Map(accounts.map((a) => [a.code, a])), byRole: new Map(accounts.filter((a) => a.role).map((a) => [a.role, a])) };
const nameOf = P.chartNameOf(index);
assert.strictEqual(P.contraNarrated({ from: '1500', to: '1510' }, nameOf).narration, 'Moved from Business bank account to Business savings account');
assert.strictEqual(P.contraNarrated({ from: 'cash', to: 'bank' }, nameOf).narration, 'Moved from Cash on hand to Business bank account');
assert.strictEqual(P.contraNarrated({ from: '1500', to: '1510', narration: ' Float top-up ' }, nameOf).narration, ' Float top-up ', 'a typed narration is kept as typed');
assert.strictEqual(P.contraNarrated({ from: 'upi', to: 'bank' }, nameOf).narration, 'Moved from upi to Business bank account', 'a key the chart does not know stays as typed');
const text = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-period.js'), 'utf8');
assert.ok(/async function contra\(entity, shop, body, by\) \{[\s\S]*?B\.chartOf\(handle, entity\)[\s\S]*?contraEvent\(shop, worded\)/.test(text), 'the route path reads the chart for the names before it builds the event');
console.log('contra-names-1223: ok');
