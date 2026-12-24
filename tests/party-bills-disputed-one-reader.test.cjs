/**
 * party-bills-disputed-one-reader.test.cjs — "disputed" has ONE reader: the party's bill list reads its rows through the Dues seam (lane bankfix2-1224, 24 Dec 2026).
 * The fault (walk 24 Dec, Payables, seat d5r4-cafe on sit-grund): the header chip said "1 disputed" and the party's chip "1 disputed", but the party's bills showed none
 * (GET /party/:id/bills?tab=needs&why=disputed answered total 0). Dues read its rows through lib/books-side-items.js (an OPEN rail dispute flags the bill, read-only);
 * lib/books-party-bills.js read the store directly, so the list never saw the dispute. Two readers of one fact.
 * Hand figures (the cafe's own shape): supplier Tallowood, three bills of 1,100.00 (110000 minor) each:
 *   W-C10  5 Oct, paid in full on 25 Oct          -> owed 0, no reason
 *   W-C11  5 Nov, unpaid                          -> owed 110000, not disputed
 *   W-C12  5 Dec, unpaid, its chit in an OPEN rail dispute raised 20 Dec -> owed 110000, DISPUTED
 *   So: the chip's count of disputed bills is 1, and the list narrowed to "disputed" must show exactly 1 bill (W-C12) still owing 110000. What is owed in all stays 220000.
 * Red first: with books-party-bills reading Store.items (before this lane) S1 fails; with the seam's readParty not passing the rows through books-rail-held, H1-H3 fail.
 * NOT figure-neutral with money on account (M1, M2): the on-account cover skips a disputed bill, so the split between a party's bills follows Dues; the party's total is the same.
 * Read-only: H5 proves no statement but the one dispute read reaches the database, and nothing is inserted. Run it with the api test runner (CI).
 */
// @guard
'use strict';
process.env.DATABASE_URL = '';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const E = require(path.join(API, 'lib', 'books-engines.js'));
const Needs = require(path.join(API, 'lib', 'books-needs.js'));
const Store = require(path.join(API, 'lib', 'books-store.js'));
const SideItems = require(path.join(API, 'lib', 'books-side-items.js'));
const PartyBills = require(path.join(API, 'lib', 'books-party-bills.js'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const ME = '11111111-1111-4111-8111-111111111111', PARTY = '33333333-3333-4333-8333-333333333333', ACC = '44444444-4444-4444-8444-444444444444';
const ENTRY = { C10: 'a0000000-0000-4000-8000-000000000010', C11: 'a0000000-0000-4000-8000-000000000011', C12: 'a0000000-0000-4000-8000-000000000012' };
const CHIT_C12 = 'd0000000-0000-4000-8000-000000000012';
const SETTINGS = { timezone: 'Australia/Sydney' }, AS_OF = '2026-12-24';
let n = 0;
const row = (over) => Object.assign({ item_id: ++n, party_id: PARTY, account_id: ACC, side: 'payable', kind: null, pending_minor: null, currency: 'AUD', due_date: null, status: null, entry_id: null, created_at: new Date('2026-12-24T06:00:00Z') }, over);
const bill = (key, date) => row({ ref: 'W-' + key, against_ref: 'W-' + key, ref_kind: 'bill', kind: 'sale', amount_minor: 110000, doc_date: date, due_date: date, entry_id: ENTRY[key] });
const STORED = () => [
  bill('C10', '2026-10-05'),
  row({ ref: 'pay:1', against_ref: 'pay:1', ref_kind: 'advance', kind: 'payment', amount_minor: -110000, doc_date: '2026-10-25' }),
  row({ ref: 'pay:1', against_ref: 'W-C10', ref_kind: 'allocation', amount_minor: -110000, doc_date: '2026-10-25' }),
  row({ ref: 'pay:1', against_ref: 'pay:1', ref_kind: 'allocation', amount_minor: 110000, doc_date: '2026-10-25' }),
  bill('C11', '2026-11-05'),
  bill('C12', '2026-12-05')
];
/** MY copy of the rail: the one dispute read answers W-C12's chit in an open dispute; every statement is recorded */
function fakeDb(open) {
  const seen = [];
  return {
    seen,
    async query(sql, params) {
      seen.push(String(sql));
      if (/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(sql)) return { rows: [] };
      if (/FROM journal_entry j JOIN chit_disputes/.test(sql)) {
        return { rows: open && params[1].includes(ENTRY.C12) ? [{ entry_id: ENTRY.C12, chit_id: CHIT_C12, dispute_id: 'e12', role: 'raiser', raised_by_entity_id: ME, status: 'open', created_at: new Date('2026-12-20T01:00:00Z'), resolved_at: null }] : [] };
      }
      throw new Error('unexpected statement: ' + sql);
    }
  };
}
/** the party's bill rows as the list builds them (owedRows, the one per-bill owed reader) with each bill's reasons (books-needs.reasonsOf, the one list of reasons) */
function listOf(rows) {
  const items = rows.map(E.itemOf);
  return PartyBills.owedRows(E.openDocs(items), null).map((one) => Object.assign(one, { reasons: Needs.reasonsOf({ owed_minor: one.owed_minor, disputed: one.disputed, no_terms: false, overdue: false }) }));
}

(async () => {
  const asked = [];
  const realItems = Store.items;
  let stored = STORED;
  Store.items = async (db, entity, party, account) => { asked.push([entity, party, account]); return stored(); };
  try {
    const db = fakeDb(true);
    const rows = await SideItems.readParty(db, ME, SETTINGS, AS_OF, ACC, PARTY);
    const list = listOf(rows), disputed = list.filter((one) => one.reasons.includes('disputed'));
    ok('H1 the list narrowed to "disputed" shows exactly ONE bill, W-C12 (the chip says 1)', disputed.length === 1 && disputed[0].against_ref === 'W-C12', JSON.stringify(list.map((one) => [one.against_ref, one.owed_minor, one.disputed])));
    ok('H2 the disputed bill still owes 110000 (it is open, never shown as paid)', disputed.length === 1 && disputed[0].owed_minor === 110000 && disputed[0].status === 'unpaid');
    ok('H3 the other bills are not flagged: W-C11 owes 110000 undisputed, W-C10 is paid', list.filter((one) => one.against_ref === 'W-C11')[0].disputed === false && list.filter((one) => one.against_ref === 'W-C11')[0].owed_minor === 110000 && list.filter((one) => one.against_ref === 'W-C10')[0].owed_minor === 0);
    ok('H4 what is owed in all does not move: 220000 (no money on account here; with it, see M1-M2)', list.reduce((sum, one) => sum + one.owed_minor, 0) === 220000);
    ok('H5 read-only: one party asked of the store, one dispute read, nothing inserted or updated', asked.length === 1 && asked[0][1] === PARTY && asked[0][2] === ACC && db.seen.filter((sql) => /chit_disputes/.test(sql)).length === 1 && !db.seen.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)));
    ok('H5 the flag is one derived in-memory row, never a stored one', rows.length === STORED().length + 1 && rows[rows.length - 1].derived === true && rows[rows.length - 1].amount_minor === 0);

    const clean = listOf(await SideItems.readParty(fakeDb(false), ME, SETTINGS, AS_OF, ACC, PARTY));
    ok('H6 no open dispute: no bill is flagged, the same two bills are open', clean.filter((one) => one.disputed).length === 0 && clean.filter((one) => one.owed_minor > 0).length === 2);

    /* M: money on account (cb-critic, rail standard, 24 Dec). The on-account cover skips a disputed bill (lib/receivables.js propose), so the flag is NOT figure-neutral when the party has an unapplied payment:
       the list now shows the split Dues has shown since api #1624. Hand figures: X1 5 Nov 110000 (its chit in the open dispute), X2 5 Dec 110000, 60000 paid on account, nothing allocated.
       straight from the store (before): the cover goes to the oldest, X1 50000 · X2 110000 = 160000.  through the seam (now, as Dues): X1 is skipped, X1 110000 · X2 50000 = 160000. The party's total does not move; the split does. */
    const onAccount = () => [
      row({ ref: 'W-X1', against_ref: 'W-X1', ref_kind: 'bill', kind: 'sale', amount_minor: 110000, doc_date: '2026-11-05', due_date: '2026-11-05', entry_id: ENTRY.C12 }),
      row({ ref: 'W-X2', against_ref: 'W-X2', ref_kind: 'bill', kind: 'sale', amount_minor: 110000, doc_date: '2026-12-05', due_date: '2026-12-05', entry_id: ENTRY.C11 }),
      row({ ref: 'pay:9', against_ref: 'pay:9', ref_kind: 'advance', kind: 'payment', amount_minor: -60000, doc_date: '2026-12-10' })
    ];
    const owedOf = (list) => list.filter((one) => /^W-/.test(one.against_ref)).map((one) => one.against_ref + ':' + one.owed_minor).sort().join(' ');
    stored = onAccount;
    const raw = owedOf(listOf(onAccount())), seam = owedOf(listOf(await SideItems.readParty(fakeDb(true), ME, SETTINGS, AS_OF, ACC, PARTY)));
    ok('M1 straight from the store the on-account 60000 covers the oldest bill: X1 50000, X2 110000', raw === 'W-X1:50000 W-X2:110000', raw);
    ok('M2 through the seam (as Dues reads it) the disputed X1 is not covered: X1 110000, X2 50000; the 160000 in all is the same', seam === 'W-X1:110000 W-X2:50000', seam);
    stored = STORED;

    /* B: the boundary day. The dispute was raised 20 Dec 01:00 UTC = 20 Dec in Sydney; one raised 23 Dec 23:30 UTC is 24 Dec in Sydney. The seam must be handed the shop's settings, or the list and the chip differ on that day */
    const late = { async query(sql, params) { if (/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(sql)) return { rows: [] }; return { rows: params[1].includes(ENTRY.C12) ? [{ entry_id: ENTRY.C12, chit_id: CHIT_C12, dispute_id: 'e13', role: 'raiser', raised_by_entity_id: ME, status: 'open', created_at: new Date('2026-12-23T23:30:00Z'), resolved_at: null }] : [] }; } };
    const flaggedAt = async (day) => listOf(await SideItems.readParty(late, ME, SETTINGS, day, ACC, PARTY)).filter((one) => one.disputed).length;
    ok('B1 raised 23 Dec 23:30 UTC (24 Dec in Sydney): not disputed as at 23 Dec, disputed as at 24 Dec', (await flaggedAt('2026-12-23')) === 0 && (await flaggedAt('2026-12-24')) === 1);

    /* B2: the list's own read hands the seam the shop's settings and the day it was asked for (read() -> itemsOf -> readParty): the call is caught and its arguments read */
    const realAccounts = Store.accounts, realReadParty = SideItems.readParty, handed = [];
    Store.accounts = async () => [{ role: 'creditors', account_id: ACC }];
    SideItems.readParty = async (...args) => { handed.push(args); throw new Error('caught at the seam'); };
    const books = { timezone: 'Australia/Sydney', marker: 'the shop setting' };
    const caught = await PartyBills.read({}, ME, { books, query: {} }, { party: PARTY, side: 'supplier', asOf: '2026-12-23', pack: null, cur: 'AUD', query: {} }).then(() => 'no call', (failure) => failure.message);
    Store.accounts = realAccounts; SideItems.readParty = realReadParty;
    ok('B2 the bill list reads through the seam with the shop\'s settings, the asked day, the control account and the party', caught === 'caught at the seam' && handed.length === 1 && handed[0][2] === books && handed[0][3] === '2026-12-23' && handed[0][4] === ACC && handed[0][5] === PARTY, caught + ' ' + handed.length);

    const before = listOf(STORED());
    ok('H7 the fault, kept as the red: rows read straight from the store flag nothing (0 where the chip says 1)', before.filter((one) => one.reasons.includes('disputed')).length === 0);
  } finally {
    Store.items = realItems;
  }

  const source = fs.readFileSync(path.join(API, 'lib', 'books-party-bills.js'), 'utf8');
  const body = source.slice(source.indexOf('async function itemsOf('), source.indexOf('/** a bill is aged by its own due date'));
  ok('S1 the party bill list reads its rows through the Dues seam (books-side-items readParty), never Store.items', /books-side-items'\)\.readParty\(/.test(body) && !/Store\.items\(/.test(body));
  ok('S2 the list never requires the rail reader itself (the seam is the one place)', !/books-rail-held/.test(source));

  console.log('\n' + (fail ? '  FAIL ' + fail + ' failed' : '  ok ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((failure) => { console.log('ERR ' + failure.stack); process.exitCode = 1; });
