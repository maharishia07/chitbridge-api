// @type: unit
// @guard
/**
 * tests/crm-bills.test.cjs — lib/crm-bills.billsOfParty: THE PARTY RECORD'S BILL COUNT (CRM-34 follow-up).
 * HAND FIGURES: 2 bills on account (party_item, the later dated 2026-10-12) + 1 sale paid at once (journal, dated 2026-11-02) = n 3, on_account 2, last 2026-11-02.
 * A bill on account only: n = on_account. A sale paid at once only: n 1, on_account 0 (the red case: one cash sale, no bill on account, was "0 bills" before).
 * A ledger that is unavailable (table gone) is read as none, never a thrown error: the record still answers.
 * A bill's date is its document date, never the day it was keyed in. Stub handle: no DB, no network.
 */
'use strict';
const assert = require('assert');
const { billsOfParty } = require('../lib/crm-bills');

/** a handle whose party_item read and whose journal read answer what the case says (null = that table is unavailable: the read refuses) */
const handle = ({ items, sales }) => ({
  query: async (sql) => {
    if (/^(SAVEPOINT|RELEASE|ROLLBACK)/i.test(sql)) return { rows: [] };
    if (/FROM party_item/.test(sql) && !/journal_entry/.test(sql)) {
      if (!items) throw Object.assign(new Error('relation "party_item" does not exist'), { code: '42P01' });
      return { rows: [items] };
    }
    if (!sales) throw Object.assign(new Error('relation "journal_entry" does not exist'), { code: '42P01' });
    return { rows: [sales] };
  }
});
const SHOP = '11111111-1111-4111-8111-111111111111', PARTY = '22222222-2222-4222-8222-222222222222';

(async () => {
  let checks = 0;
  const said = async (label, args, want) => { assert.deepStrictEqual(await billsOfParty(handle(args), SHOP, PARTY), want, label); checks++; };
  await said('2 on account + 1 paid at once = 3, 2 on account, last = the later bill date', { items: { n: 2, last: '2026-10-12' }, sales: { n: 1, last: '2026-11-02' } }, { n: 3, on_account: 2, last: '2026-11-02' });
  await said('bills on account only: n is the same as on_account', { items: { n: 2, last: '2026-10-12' }, sales: { n: 0, last: null } }, { n: 2, on_account: 2, last: '2026-10-12' });
  await said('one cash sale of 600.00, no bill on account: 1 bill, 0 on account (was 0 before CRM-34)', { items: { n: 0, last: null }, sales: { n: 1, last: '2026-11-02' } }, { n: 1, on_account: 0, last: '2026-11-02' });
  await said('no bills at all: 0, 0 on account, no date', { items: { n: 0, last: null }, sales: { n: 0, last: null } }, { n: 0, on_account: 0, last: null });
  await said('the journal is unavailable (table gone): the bills on account still count, nothing throws', { items: { n: 2, last: '2026-10-12' }, sales: null }, { n: 2, on_account: 2, last: '2026-10-12' });
  await said('both tables unavailable (before the Ledger exists): 0 and no date, the record still answers', { items: null, sales: null }, { n: 0, on_account: 0, last: null });
  console.log('crm-bills: ' + checks + ' checks');
  console.log(checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
