// @guard
/* tests/contra-names-1223.test.cjs — a typed move between two accounts is worded with their NAMES (23 Dec 2026, T-account lane).
 * HAND-COMPUTED  chart: 1400 Cash on hand (role cash), 1500 Business bank account (role bank), 1510 Business savings account
 *   from 1500 to 1510, no words typed → "Moved from Business bank account to Business savings account"
 *   from 'cash' to 'bank' (roles) → "Moved from Cash on hand to Business bank account"; a typed narration is kept as typed; an unknown key stays as typed.
 * GUARD: put the codes back in the default words, or drop the chart read in contra(), and this fails.   CARD 14-accounting/books */
'use strict';
const assert = require('assert');
const P = require('../lib/books-period');
const accounts = [{ code: '1400', role: 'cash', name: 'Cash on hand' }, { code: '1500', role: 'bank', name: 'Business bank account' }, { code: '1510', role: null, name: 'Business savings account' }];
const index = { byCode: new Map(accounts.map((a) => [a.code, a])), byRole: new Map(accounts.filter((a) => a.role).map((a) => [a.role, a])) };
const nameOf = P.chartNameOf(index);
assert.strictEqual(P.contraNarrated({ from: '1500', to: '1510' }, nameOf).narration, 'Moved from Business bank account to Business savings account');
assert.strictEqual(P.contraNarrated({ from: 'cash', to: 'bank' }, nameOf).narration, 'Moved from Cash on hand to Business bank account');
assert.strictEqual(P.contraNarrated({ from: '1500', to: '1510', narration: ' Float top-up ' }, nameOf).narration, ' Float top-up ', 'a typed narration is kept as typed');
assert.strictEqual(P.contraNarrated({ from: 'upi', to: 'bank' }, nameOf).narration, 'Moved from upi to Business bank account', 'a key the chart does not know stays as typed');
/* the route's own function, run for real with the two doors it touches stubbed: ONE transaction (one withEntity) reads the chart and posts on that same handle */
const db = require('../db'), books = require('../lib/books');
const handle = { id: 'H1' }, opened = [], posted = [];
db.withEntity = async (entity, work) => { opened.push(entity); return work(handle); };
books.chartOf = async (given) => (given === handle ? index : assert.fail('the chart must be read on the open handle'));
books.postEntry = async (given, entity, posting) => { posted.push({ given, posting }); return { ok: true }; };
(async () => {
  await P.contra('E1', { country: 'AU', functional_currency: 'AUD' }, { from: '1500', to: '1510', amount: 20, date: '2026-12-23', client_ref: 'c1' }, 'u1');
  assert.strictEqual(opened.length, 1, 'one transaction when no words are typed');
  assert.strictEqual(posted[0].given, handle, 'the entry is posted on the same handle that read the chart');
  assert.strictEqual(posted[0].posting.narration, 'Moved from Business bank account to Business savings account', 'the stored words carry the names');
  await P.contra('E1', { country: 'AU', functional_currency: 'AUD' }, { from: '1500', to: '1510', amount: 20, date: '2026-12-23', client_ref: 'c2', narration: 'Float' }, 'u1');
  assert.strictEqual(opened.length, 1, 'a typed narration reads no chart and opens no extra transaction');
  assert.strictEqual(posted[1].given, null, 'a typed narration posts as before (postEntry opens its own)');
  assert.strictEqual(posted[1].posting.narration, 'Float');
  console.log('contra-names-1223: ok');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
