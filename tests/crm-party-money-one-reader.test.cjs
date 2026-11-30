/**
 * tests/crm-party-money-one-reader.test.cjs — REQ-CRM-PARTY-MONEY gap C1 (docs #183): the CRM's party figure IS the books' figure, for a party on BOTH sides.
 * Proven on sit-au by bizcrm (PM/sim-year/BUSINESS-RUN-CRM-MONEY-2026-11-30.md): S7 P66 (supplier row only) CRM -4,679.40 vs books -4,040.40; S8 P1 7,981.40 vs 7,942.40.
 * STORED FIXTURE, the P66 shape, HAND-COMPUTED: the party has a SUPPLIER row (the shop owes 4,679.40) and a customer-side open item (they owe the shop 639.00), no customer row.
 *   books' figure = the books' own per-side rows (books-dues-rows.partyRow) merged as /dues merges them (mergeSides): supplier -467940, customer +63900, net -404040 (= -4,040.40).
 *   CRM's figure = what crm.dues makes for a list row (party-fields.decorate, side 'supplier', ids = that list's rows) then crm.net.
 * RED on develop 2026-11-30: decorate reads the supplier account only, so CRM shows -467940 and no customer half. GREEN when the CRM list/record read the books' reader (both sides per party).
 * Run: node tests/crm-party-money-one-reader.test.cjs   (no database; real party-fields, real crm.net, real books-dues-rows + engines)
 */
'use strict';
const path = require('path');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Engines = lib('books-engines.js'), Rows = lib('books-dues-rows.js'), PF = lib('party-fields.js'), Crm = lib('crm.js'), Store = lib('books-store.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const OWNER = '00000000-0000-4000-8000-0000000000e1', P66 = '00000000-0000-4000-8000-000000000066', A_DR = 'acc-debtors', A_CR = 'acc-creditors';
let seq = 0;
const row = (side, accountId, ref, amount) => ({ item_id: ++seq, party_id: P66, account_id: accountId, side, ref_kind: 'bill', ref, against_ref: ref, kind: 'bill', amount_minor: amount, pending_minor: 0, currency: 'AUD', doc_date: '2026-10-01', due_date: '2026-10-31', created_at: '2026-10-01' });
const STORED = [row('payable', A_CR, 'SB1', 467940), row('receivable', A_DR, 'CB1', 63900)]; /* the shop owes 4,679.40; they owe 639.00 */

/* the books' figure: each side's row by the books' own row builder, merged the way GET /dues merges a party on both lists */
function booksFigure() {
  const pack = Engines.packs().packFor('AU'), side = (role, sideName, accountId) => {
    const items = STORED.filter((r) => r.account_id === accountId).map(Engines.itemOf);
    const dues = Engines.dues(items, '2026-11-30', sideName, { pack, creditDaysOf: () => null });
    const docs = Object.values(dues.open.by_ref).filter((d) => d.outstanding_minor > 0);
    return Rows.partyRow({ currency: 'AUD' }, role, P66, dues, docs, { by_party: new Map() });
  };
  const sup = side('creditors', 'payable', A_CR), cus = side('debtors', 'receivable', A_DR);
  Rows.mergeSides(sup, cus, null, false);
  return sup;
}

/* the CRM's figure: the real decorate on the party's SUPPLIER list row only (as crm.dues does for a list row), then crm.net */
async function crmFigure() {
  Store.setting = async () => ({ enabled: true });
  Store.accounts = async () => [{ role: 'debtors', account_id: A_DR }, { role: 'creditors', account_id: A_CR }];
  Store.items = async (db, owner, ids, accountId) => STORED.filter((r) => r.account_id === accountId && ids.includes(r.party_id));
  const Terms = lib('finance-terms.js'); Terms.creditDaysResolver = async () => () => null;
  const db = { query: async (sql) => (/FROM supplier_list/.test(sql) ? { rows: [{ pid: P66, party_no: 'P-00066', legal_name: 'Anon Supplier' }] } : { rows: [] }) };
  const withEntity = async (owner, fn) => fn(db);
  const rows = [{ party_id: P66 }];
  await PF.decorate(withEntity, OWNER, rows, 'party_id', 'supplier');
  return Crm.net(null, rows[0]); /* a supplier-listed party with no customer row: crm.assemble passes the customer side as null */
}

(async () => {
  const books = booksFigure();
  ok('fixture check: the books net the P66 shape to -404040 (-4,040.40), supplier -467940, customer +63900', books.balance_minor === -404040 && books.sides.supplier.balance_minor === -467940 && books.sides.customer.balance_minor === 63900, JSON.stringify(books));
  const crm = await crmFigure();
  ok('C1: CRM balance_minor = the books net (-404040) for a party with money on both sides', crm && crm.balance_minor === books.balance_minor, 'CRM ' + (crm && crm.balance_minor) + ' vs books ' + books.balance_minor);
  ok('C1/C3: CRM carries BOTH halves as the books do (owes us 63900, we owe -467940)', !!(crm && crm.sides && crm.sides.customer && crm.sides.customer.balance_minor === 63900 && crm.sides.supplier.balance_minor === -467940), 'CRM sides ' + JSON.stringify(crm && crm.sides));
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
