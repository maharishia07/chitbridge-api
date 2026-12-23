// @guard
/* tests/contra-names-1223.test.cjs — a typed move between two accounts is worded with their NAMES (23 Dec 2026, T-account lane).
 * HAND-COMPUTED  chart: 1400 Cash on hand (role cash), 1500 Business bank account (role bank), 1510 Business savings account
 *   from 1500 to 1510, no words typed → "Moved from Business bank account to Business savings account"
 *   from 'cash' to 'bank' (roles) → "Moved from Cash on hand to Business bank account"; a typed narration is kept as typed; an unknown key stays as typed.
 * GUARD: put the codes back in the default words, or drop the chart read in contra(), and this fails.   CARD 14-accounting/books */
'use strict';
const assert = require('assert');
let pass = 0;
/** one numbered check: prints `  ok   <name>` so the guard runner counts it (a bare final line counts none) */
function ok(name, test) { assert.ok(test, name); pass += 1; console.log('  ok   ' + name); }

const P = require('../lib/books-period');
const accounts = [{ code: '1400', role: 'cash', name: 'Cash on hand' }, { code: '1500', role: 'bank', name: 'Business bank account' }, { code: '1510', role: null, name: 'Business savings account' }];
const index = { byCode: new Map(accounts.map((a) => [a.code, a])), byRole: new Map(accounts.filter((a) => a.role).map((a) => [a.role, a])) };
const nameOf = P.chartNameOf(index);
ok('two codes are worded with the two names', P.contraNarrated({ from: '1500', to: '1510' }, nameOf).narration === 'Moved from Business bank account to Business savings account');
ok('two roles are worded with the two names', P.contraNarrated({ from: 'cash', to: 'bank' }, nameOf).narration === 'Moved from Cash on hand to Business bank account');
ok('a typed narration is kept as typed', P.contraNarrated({ from: '1500', to: '1510', narration: ' Float top-up ' }, nameOf).narration === ' Float top-up ');
ok('a key the chart does not know stays as typed', P.contraNarrated({ from: 'upi', to: 'bank' }, nameOf).narration === 'Moved from upi to Business bank account');
/* the route's own function, run for real with the two doors it touches stubbed: ONE transaction (one withEntity) reads the chart and posts on that same handle */
const db = require('../db'), books = require('../lib/books');
const handle = { id: 'H1' }, opened = [], posted = [];
db.withEntity = async (entity, work) => { opened.push(entity); return work(handle); };
books.chartOf = async (given) => (given === handle ? index : assert.fail('the chart must be read on the open handle'));
books.postEntry = async (given, entity, posting) => { posted.push({ given, posting }); return { ok: true }; };
(async () => {
  await P.contra('E1', { country: 'AU', functional_currency: 'AUD' }, { from: '1500', to: '1510', amount: 20, date: '2026-12-23', client_ref: 'c1' }, 'u1');
  ok('one transaction when no words are typed', opened.length === 1);
  ok('the entry is posted on the same handle that read the chart', posted[0].given === handle);
  ok('the stored words carry the names', posted[0].posting.narration === 'Moved from Business bank account to Business savings account');
  await P.contra('E1', { country: 'AU', functional_currency: 'AUD' }, { from: '1500', to: '1510', amount: 20, date: '2026-12-23', client_ref: 'c2', narration: 'Float' }, 'u1');
  ok('a typed narration reads no chart and opens no extra transaction', opened.length === 1);
  ok('a typed narration posts as before (postEntry opens its own)', posted[1].given === null);
  ok('a typed narration is stored as typed', posted[1].posting.narration === 'Float');
  console.log('\n  ✓ ' + pass + ' passed · ' + pass + ' checks');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
