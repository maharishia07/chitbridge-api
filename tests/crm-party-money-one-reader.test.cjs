/**
 * tests/crm-party-money-one-reader.test.cjs — REQ-CRM-PARTY-MONEY gap C1 (docs #183), rewritten for the design DESIGN-CRM-PARTY-MONEY rev 4: the CRM's party figure IS the books' figure.
 * Proven on sit-au by bizcrm (PM/sim-year/BUSINESS-RUN-CRM-MONEY-2026-11-30.md): S7 P66 CRM -4,679.40 vs books -4,040.40; S8 P1 7,981.40 vs 7,942.40 — a party on BOTH sides lost one half.
 * HAND-COMPUTED (P66): the shop owes 4,679.40 (supplier bill SB1) and they owe the shop 639.00 (customer bill CB1) → owes us 63900, we owe 467940, net 63900 - 467940 = -404040 (-4,040.40).
 * HOW IT CANNOT PASS WITH THE READER BYPASSED: the books' figure is made by the REAL books-dues partyDues (and read) over a stored-items stub for BOTH sides; the CRM's figure is made by the REAL
 *   lib/crm dues() + crmDues() through the same stub; a SPY counts the calls to Dues.partyDues (0 = bypassed = RED), and every CRM key must equal the reader's row key by key.
 *   The stubs replace the STORE only (accounts, openItems, items), never Dues or Rows.
 * RED before the switch: crm.dues read each side's list through party-fields (no partyDues call; CRM -467940, no customer half). GREEN when the CRM list and record read the books' reader.
 * Run: node tests/crm-party-money-one-reader.test.cjs   (no database)
 */
'use strict';
// @guard
const path = require('path');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Store = lib('books-store.js'), Terms = lib('finance-terms.js'), Dues = lib('books-dues.js'), Needs = lib('books-needs.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const OWNER = '00000000-0000-4000-8000-0000000000e1', P66 = '00000000-0000-4000-8000-000000000066', P1 = '00000000-0000-4000-8000-000000000001', P3 = '00000000-0000-4000-8000-000000000003', P4 = '00000000-0000-4000-8000-000000000004';
const A_DR = 'acc-debtors', A_CR = 'acc-creditors';
let seq = 0;
const row = (party, side, accountId, ref, amount, extra) => Object.assign({ item_id: ++seq, party_id: party, account_id: accountId, side, ref_kind: 'bill', ref, against_ref: ref, kind: 'bill', amount_minor: amount, pending_minor: 0, currency: 'AUD', doc_date: '2026-10-01', due_date: '2026-10-31', created_at: '2026-10-01', status: null }, extra || {});
/* a receipt allocated to a bill is the books' PAIR of rows under one ref (an on-account row, the allocation against the bill, its mirror) */
const pay = (party, ref, against, amount) => [row(party, 'receivable', A_DR, ref, -amount, { ref_kind: 'on_account', kind: 'on_account', due_date: null }), row(party, 'receivable', A_DR, ref, -amount, { ref_kind: 'allocation', kind: 'allocation', against_ref: against, due_date: null }), row(party, 'receivable', A_DR, ref, amount, { ref_kind: 'allocation', kind: 'allocation', due_date: null })];
const STORED = [
  row(P66, 'payable', A_CR, 'SB1', 467940), row(P66, 'receivable', A_DR, 'CB1', 63900), /* P66: both sides, no customer list row (the bizcrm case) */
  row(P1, 'payable', A_CR, 'SB2', 794200), row(P1, 'receivable', A_DR, 'CB2', 1000), ...pay(P1, 'R2', 'CB2', 1000), /* P1: the customer half is settled, the supplier half is open */
  row(P3, 'receivable', A_DR, 'CB3', 100000), ...pay(P3, 'R3', 'CB3', 40000) /* P3: part-paid customer, 600.00 left */
];
const SETTING = { enabled: true, country: 'AU' };
let unread = false;
Store.setting = async () => SETTING;
Store.accounts = async () => [{ role: 'debtors', account_id: A_DR, code: '1200' }, { role: 'creditors', account_id: A_CR, code: '2100' }];
const inAccount = (account) => STORED.filter((r) => r.account_id === account);
Store.openItems = async (db, e, account, asOf, ids) => { if (unread) throw new Error('relation "party_item" does not exist'); return inAccount(account).filter((r) => !ids || ids.includes(r.party_id)); };
Store.items = Store.openItems; Store.fxLinesReady = async () => false; Store.movedByLock = async () => [];
Terms.customerTerms = async () => ({ shop: {}, by_party: new Map() }); Terms.supplierTerms = async () => ({ shop: {}, by_party: new Map() });
Needs.partyNeeds = async () => ({ by_party: new Map() }); Needs.openMarks = async () => [];

let partyDuesCalls = 0;
const realPartyDues = Dues.partyDues;
Dues.partyDues = async (...args) => { partyDuesCalls++; return realPartyDues(...args); };

/* a database that answers the decorator's list reads with the party rows and nothing else */
const PARTY_ROW = (id) => ({ pid: id, party_no: 'P-' + id.slice(-5), legal_name: 'Anon ' + id.slice(-2) });
const db = { query: async (sql) => (/FROM customer_list|FROM supplier_list/.test(sql) ? { rows: [P66, P1, P3].map(PARTY_ROW) } : { rows: [] }) };
const dbModule = lib('../db/index.js');
dbModule.withEntity = async (owner, fn) => fn(db);
dbModule.trySavepoint = async (h, fn, fb) => { try { return await fn(); } catch (e) { return fb; } };

(async () => {
  const CRM = lib('crm.js');
  const asked = (ids) => Dues.partyDues(db, OWNER, { books: SETTING, asOf: require(path.join(__dirname, '..', 'lib', 'shop-clock.js')).today(SETTING), sides: ['debtors', 'creditors'], partyIds: ids, partyNames: async () => new Map(), needsOf: null, named: true });
  const books = (await asked([P66, P1, P3])).rows;
  const b66 = books.get(P66), b1 = books.get(P1), b3 = books.get(P3);
  ok('fixture check, hand figures: P66 owes us 63900, we owe 467940, net -404040', !!b66 && b66.owes_us_minor === 63900 && b66.we_owe_minor === 467940 && b66.net_minor === -404040, JSON.stringify(b66));
  ok('fixture check: P1 customer half settled = 0 (not absent), supplier 794200; P3 part-paid 60000', !!b1 && b1.owes_us_minor === 0 && b1.we_owe_minor === 794200 && !!b3 && b3.owes_us_minor === 60000 && b3.we_owe_minor === 0, JSON.stringify([b1, b3]));
  ok('net is the merged balance, not recomputed: net_minor === balance_minor', b66.net_minor === b66.balance_minor);

  /* the CRM: listed on ONE list only (P66 as a supplier, no customer row) — the C1 case */
  partyDuesCalls = 0;
  const cust = [{ party_id: P3 }, { party_id: P1 }], sup = [{ party_id: P66 }, { party_id: P1 }];
  const map = await CRM.dues(OWNER, cust, sup);
  ok('C1: the CRM read goes through Dues.partyDues once (not once per side, not around it)', partyDuesCalls === 1, 'calls ' + partyDuesCalls);
  const crm66 = CRM.crmDues(map.money, P66, { supplier: true }), crm1 = CRM.crmDues(map.money, P1, { customer: true, supplier: true }), crm3 = CRM.crmDues(map.money, P3, { customer: true });
  ok('C1: CRM net for P66 = the books net -404040 (supplier-listed only: the customer half is NOT lost)', crm66 && crm66.balance_minor === b66.net_minor && crm66.net_minor === -404040, JSON.stringify(crm66));
  ok('C1/C3: CRM carries BOTH halves as the books made them (owes us 63900, we owe 467940)', crm66.owes_us_minor === b66.owes_us_minor && crm66.we_owe_minor === b66.we_owe_minor, JSON.stringify(crm66));
  ok('every CRM figure equals the reader\'s row key by key (P66, P1, P3)', [[crm66, b66], [crm1, b1], [crm3, b3]].every(([c, r]) => ['owes_us_minor', 'we_owe_minor', 'net_minor', 'net_label', 'customer_oldest_due', 'customer_no_terms'].every((k) => c[k] === r[k])), JSON.stringify([crm66, crm1, crm3]));
  ok('settled customer half with an open supplier half: owes_us 0 (not absent), we owe 794200', crm1.owes_us_minor === 0 && crm1.we_owe_minor === 794200 && crm1.open_side === true);
  ok('part-paid: 600.00 left, not the 1,000.00 bill', crm3.owes_us_minor === 60000);

  /* the books' own GET /dues reader says the same net (one money path) */
  const dues = await Dues.read(db, OWNER, { req: { books: SETTING }, sides: ['debtors', 'creditors'], asOf: require(path.join(__dirname, '..', 'lib', 'shop-clock.js')).today(SETTING), partyNames: async () => new Map() });
  const shown = dues.rows.find((r) => r.party_id === P66);
  ok('GET /dues (Dues.read) shows the same net for P66 and carries none of the CRM keys', !!shown && shown.balance_minor === crm66.balance_minor && shown.owes_us_minor === undefined && shown.net_minor === undefined, JSON.stringify(shown && Object.keys(shown)));

  /* the head is the SIGNED halves summed, never clamped: a customer advance (owes_us negative) and a supplier prepayment (we_owe negative) stay in it */
  const heads = Dues.totalsOf([{ owes_us_minor: 63900, we_owe_minor: 467940 }, { owes_us_minor: -5000, we_owe_minor: 0 }, { owes_us_minor: 0, we_owe_minor: -2000 }, { owes_us_minor: null, we_owe_minor: null }], 'AUD');
  ok('totalsOf: owes_us = 63900 - 5000 = 58900 and we_owe = 467940 - 2000 = 465940 (signed, nulls skipped, no clamping)', heads.owes_us_minor === 58900 && heads.we_owe_minor === 465940, JSON.stringify(heads));
  ok('totalsOf: > 0 is only for the counts (1 customer owes, 1 supplier is owed)', heads.count_customers === 1 && heads.count_suppliers === 1, JSON.stringify(heads));

  /* unread: a failed read is unknown, null, never 0 */
  unread = true;
  const bad = await CRM.dues(OWNER, cust, sup);
  const badRow = CRM.crmDues(bad.money, P66, { supplier: true });
  ok('a failed books read is UNKNOWN: balance null, unknown true, never 0', badRow.balance_minor === null && badRow.unknown === true && badRow.owes_us_minor === null, JSON.stringify(badRow));
  unread = false;

  /* the pre-fix path must be gone: no CRM-side addition */
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'crm.js'), 'utf8');
  ok('lib/crm.js has no net() / halvesOf() any more (the guard tests/crm-no-money-arithmetic.test.cjs holds the rest)', !/function net\(|function halvesOf\(/.test(src) && typeof CRM.net === 'undefined');
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
