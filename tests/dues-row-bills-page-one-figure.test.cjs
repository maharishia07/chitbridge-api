'use strict';
/**
 * tests/dues-row-bills-page-one-figure.test.cjs — net-gross sweep #3 (29 Nov): the Finance dues ROW and its bills PAGE state ONE figure.
 * The row's balance_minor is the party's balance (bills less every receipt, on account or not); the page's rows add up to owed_minor (the open bills, receipts on account netted against the oldest).
 * What is left over (a receipt no bill took) is advance_minor on the row = on_account_minor on the page; so  balance_minor = owed_minor - on_account_minor  in every case, and the page must say all three.
 * Pure node on the engine and the row builder, the two the routes use (books-dues-rows.partyRow, books-party-bills).
 */
const assert = require('assert');
const E = require('../lib/books-engines');
const Rows = require('../lib/books-dues-rows');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exitCode = 1; } };
const PARTY = 'p-harbour', pack = E.packs().packFor('AU');
let next = 0;
const item = (refKind, ref, amount, day) => E.itemOf({ item_id: ++next, party_id: PARTY, side: 'receivable', ref_kind: refKind, ref, against_ref: ref, amount_minor: amount, currency: 'AUD', doc_date: day, due_date: day, created_at: day });
/** what the two routes carry for these items: the dues row, and the bills page's owed / on-account figures (the page's own sums in lib/books-party-bills.read) */
function both(items) {
  const dues = E.dues(items, '2026-11-28', 'receivable', { pack, creditDaysOf: () => null });
  const docs = Object.values(dues.open.by_ref).filter((doc) => doc.outstanding_minor > 0);
  const row = Rows.partyRow({ currency: 'AUD', ageOpts: () => ({ creditDaysOf: () => null }) }, 'debtors', PARTY, dues, docs, { by_party: new Map() });
  const owed = docs.reduce((total, doc) => total + doc.outstanding_minor, 0), onAccount = Object.values(dues.open.unapplied_by_party).reduce((total, minor) => total + Number(minor), 0);
  return { row, owed, onAccount };
}
const cases = {
  'a receipt bigger than the bill (the bill is covered, 100.00 is left on account)': [item('bill', 'B1', 20000, '2026-10-01'), item('advance', 'pay:1', -30000, '2026-10-10')],
  'a part payment of 80.00 on a 200.00 bill': [item('bill', 'B1', 20000, '2026-10-01'), item('advance', 'pay:1', -8000, '2026-10-10')],
  'two bills and a receipt that covers the first and part of the second': [item('bill', 'B1', 20000, '2026-10-01'), item('bill', 'B2', 10000, '2026-10-05'), item('advance', 'pay:1', -25000, '2026-10-10')],
  'a receipt and no bill at all': [item('advance', 'pay:1', -5000, '2026-10-10')]
};
for (const name of Object.keys(cases))
  t('balance = owed - on account, and the row names the same on-account figure: ' + name, () => {
    const { row, owed, onAccount } = both(cases[name]);
    assert.strictEqual(row.balance_minor, owed - onAccount);
    assert.strictEqual(row.advance_minor, onAccount);
  });
t('GUARD: the bills page answer carries the three figures a row is reconciled from (owed_minor, on_account_minor and the row key advance_minor), under those names only', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-party-bills.js'), 'utf8');
  assert.ok(/owed_minor: MoneyOps\.sumMinor\(docs/.test(page) && /on_account_minor: MoneyOps\.sumMinor\(Object\.values\(dues\.open\.unapplied_by_party\)/.test(page), 'the page sums owed and on-account from the same engine read as the row');
  assert.ok(!/balance_minor/.test(page.slice(page.indexOf('async function read('))), 'no second balance key on the page: the web states balance = owed - on account from these two');
});
console.log('  ' + pass + ' checks');
