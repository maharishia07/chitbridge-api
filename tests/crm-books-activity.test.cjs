// @guard
/**
 * CB CRM — the books move the party's CRM facts (boundary walk 2026-12-04, BW-01/02/06/07/08). Offline, fake db.
 * What it proves (each fails when its fix is undone):
 *   · a books-only bill counts ONCE per document (txn_count +1), a receipt only marks last activity (+0), an opening balance and a chit-made entry count nothing
 *   · last_txn_at never moves back (GREATEST); only the customer side is touched
 *   · ONE customer rule: a billed lead (txn_count > 0) is a customer, a pure lead is counted apart
 *   · the party edit takes the list id AND the party_id (one key); `name` is saved as the shop's own name
 *   · a new bill takes the party's days, else the shop default, else none (BW-08)
 * CARD      04-crm/crm-party-list
 */
'use strict';
const assert = require('assert'), path = require('path');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const API = path.join(__dirname, '..');
const crm = require(path.join(API, 'lib', 'crm'));
const PF = require(path.join(API, 'lib', 'party-fields'));
const activity = require(path.join(API, 'lib', 'crm-books-activity'));
const PK = require(path.join(API, 'lib', 'party-key'));
const OWNER = '10000000-0000-4000-8000-000000000001', A = '10000000-0000-4000-8000-00000000000a', B = '10000000-0000-4000-8000-00000000000b';
const checks = [], it = (w, f) => checks.push([w, f]);
/** a fake db: records every UPDATE of customer_list; answers the journal_entry read with `chit` */
const fake = (chit) => { const updates = []; return { updates, query: async (sql, args) => {
  if (/FROM journal_entry/.test(sql)) return { rows: [{ source_chit_id: chit || null }] };
  if (/UPDATE customer_list/.test(sql)) { updates.push({ party: args[1], at: args[2], bills: args[3], sql }); return { rows: [{}] }; }
  throw new Error('unexpected sql ' + sql); } }; };
const bill = (party, ref, at, extra) => Object.assign({ party_id: party, side: 'receivable', ref, ref_kind: 'bill', kind: 'sale', amount_minor: 50000, doc_date: at, entry_id: 'E1' }, extra);
const pay = (party, at) => ({ party_id: party, side: 'receivable', ref: 'pay1', ref_kind: 'payment', kind: 'payment', amount_minor: -20000, doc_date: at, entry_id: 'E1' });

it('a books-only bill counts once per document, dated by the document', async () => {
  const db = fake(); await activity.touchFromItems(db, OWNER, [bill(A, 'INV1', '2026-11-10'), bill(A, 'INV1', '2026-11-10')]);
  assert.strictEqual(db.updates.length, 1); assert.strictEqual(db.updates[0].bills, 1); assert.strictEqual(db.updates[0].at, '2026-11-10');
  assert.ok(/GREATEST/.test(db.updates[0].sql), 'last activity never moves back');
});
it('two bills of one party count twice; two parties are two updates', async () => {
  const db = fake(); await activity.touchFromItems(db, OWNER, [bill(A, 'INV1', '2026-11-10'), bill(A, 'INV2', '2026-11-12'), bill(B, 'INV3', '2026-11-01')]);
  assert.strictEqual(db.updates.length, 2); assert.strictEqual(db.updates.find((u) => u.party === A).bills, 2); assert.strictEqual(db.updates.find((u) => u.party === A).at, '2026-11-12');
});
it('a receipt marks last activity and counts no bill', async () => {
  const db = fake(); await activity.touchFromItems(db, OWNER, [pay(A, '2026-12-03')]);
  assert.strictEqual(db.updates.length, 1); assert.strictEqual(db.updates[0].bills, 0); assert.strictEqual(db.updates[0].at, '2026-12-03');
});
it('an opening balance, a reversal row and a payable (supplier) row count no bill', async () => {
  const db = fake(); await activity.touchFromItems(db, OWNER, [bill(A, 'OB', '2026-04-01', { kind: 'opening_balance' }), bill(B, 'INV9', '2026-11-01', { reverses: 'x' }), bill(B, 'BILL1', '2026-11-01', { side: 'payable' })]);
  assert.strictEqual(db.updates.reduce((n, u) => n + u.bills, 0), 0);
  assert.ok(db.updates.every((u) => u.party === A), 'reversal and payable rows are skipped');
});
it('an entry a chit made is counted by the chit path: no second bump of txn_count', async () => {
  const db = fake('chit-1'); await activity.touchFromItems(db, OWNER, [bill(A, 'INV1', '2026-11-10')]);
  assert.strictEqual(db.updates.reduce((n, u) => n + u.bills, 0), 0);
});
it('ONE customer rule: billed lead = customer, pure lead = counted apart, supplier-only = not a customer', () => {
  const party = (o) => Object.assign({ roles: { customer: true }, customer: { txn_count: 0 }, lead: null, dues: null }, o);
  const billed = party({ lead: { stage: 'customer' }, customer: { txn_count: 1 } }), pure = party({ lead: { stage: 'lead' } });
  assert.ok(crm.isCustomer(billed)); assert.ok(!crm.isCustomer(pure)); assert.ok(!crm.isCustomer(party({ roles: { supplier: true }, customer: null })));
  assert.deepStrictEqual(crm.roleCounts([billed, pure, party({})]), { suppliers: 0, customers: 2 });
});
it('the edit takes the list id OR the party_id (one key), scoped to the shop', async () => {
  let seen; const db = { query: async (sql, args) => { seen = { sql, args }; return { rows: [{ list_id: 'LIST1' }] }; } };
  assert.strictEqual(await PK.listIdOf(db, OWNER, PF.SIDES.customer, A), 'LIST1');
  assert.ok(/customer_list_id = \$2 OR customer_identity_id = \$2/.test(seen.sql) && /owner_entity_id = \$1/.test(seen.sql));
  const none = { query: async () => ({ rows: [] }) }; assert.strictEqual(await PK.listIdOf(none, OWNER, PF.SIDES.customer, B), B);
});
it('a customer `name` is saved as the shop\'s own name (nickname); an empty one is refused', () => {
  assert.deepStrictEqual(PF.clean('customer', { name: '  Alpha   Coffee House ' }), { nickname: 'Alpha Coffee House' });
  assert.throws(() => PF.clean('customer', { name: '  ' }), /needs a name/);
});
it('the PATCH contract and the route key list both carry `name` (a key only in one of them is refused with 400)', () => {
  const contract = require(path.join(API, 'lib', 'relationships-contract'));
  const op = contract.OPERATIONS['PATCH /customers/:id'] || contract.OPERATIONS['PATCH /api/relationships/customers/:id'];
  assert.ok(op, 'the operation is in the contract');
  const body = JSON.stringify(op.body || op.requestBody || op);
  assert.ok(/"name"/.test(body), 'the closed body schema allows name');
  const route = require('fs').readFileSync(path.join(API, 'routes', 'relationships.js'), 'utf8');
  assert.ok(/CUSTOMER_PATCH_KEYS = PARTY_KEYS\.concat\(\['segment_override', 'name'\]\)/.test(route), 'refuseUnknownKeys lets name through');
  /* the nothing-to-update hint is a frozen answer (docs/contracts/api-legacy.json): it keeps its old words */
});
it('a new bill takes the party days, else the shop default, else none', async () => {
  const books = require(path.join(API, 'lib', 'books-bill-days')), S = require(path.join(API, 'lib', 'books-store'));
  const mk = (own, shop) => ({ query: async (sql) => /FROM books_setting/.test(sql) ? { rows: [{ terms: shop == null ? {} : { credit_days: shop } }] } : /credit_days/.test(sql) ? { rows: own == null ? [] : [{ credit_days: own }] } : { rows: [] } });
  assert.strictEqual(await books.creditDaysAtPosting(S, mk(7, 30), OWNER, A, 'customer'), 7);
  assert.strictEqual(await books.creditDaysAtPosting(S, mk(null, 30), OWNER, A, 'customer'), 30);
  assert.strictEqual(await books.creditDaysAtPosting(S, mk(null, null), OWNER, A, 'customer'), null);
});
(async () => { let ok = 0; for (const [w, f] of checks) { try { await f(); ok++; console.log('  ok  ' + w); } catch (e) { process.exitCode = 1; console.log('  FAIL ' + w + '\n      ' + e.message); } } console.log('  ' + ok + ' checks'); })();
