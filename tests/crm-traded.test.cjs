/**
 * FX-L2C (2026-10-13) — THE FIRST BILL ENDS THE LEAD (L2C step 5): lib/crm.traded is the ONE bump of txn_count / last_txn_at for the party a
 * counter bill NAMES (business_json.customer), and routes/chits.js runs it inside the bill's own delivery transaction, in a savepoint.
 * Offline: a stub handle records the statement. The stage "customer" stays DERIVED from txn_count (lib/crm assemble · isLead · IS_CUSTOMER).
 * Run: node tests/crm-traded.test.cjs
 */
'use strict';
const CF = require('../tools/chits-files.cjs'); /* the ONE list of chits files (tools/chits-files.cjs) */
const assert = require('assert'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const crm = require(path.join(API, 'lib', 'crm'));
const checks = [], it = (w, f) => checks.push([w, f]);
const P = '10000000-0000-4000-8000-000000000002', OWNER = '10000000-0000-4000-8000-000000000001';
const handle = (rows) => { const h = { sql: [], params: [], query: async (s, p) => { h.sql.push(String(s).replace(/\s+/g, ' ').trim()); h.params.push(p); return { rows: rows || [] }; } }; return h; };

it('one UPDATE: txn_count + 1, last_txn_at = the bill\'s moment, scoped to the owner\'s list row — never an INSERT', async () => {
  const h = handle([{ party_id: P, txn_count: 1, last_txn_at: '2026-10-13T09:00:00.000Z' }]);
  const r = await crm.traded(h, OWNER, P, '2026-10-13T09:00:00.000Z');
  assert.strictEqual(h.sql.length, 1); assert.ok(/^UPDATE customer_list SET txn_count = COALESCE\(txn_count, 0\) \+ \$4, last_txn_at = GREATEST\(COALESCE\(last_txn_at, '-infinity'::timestamptz\), COALESCE\(\$3::timestamptz, NOW\(\)\)\)/.test(h.sql[0]), h.sql[0]);
  assert.ok(/WHERE owner_entity_id = \$1 AND customer_identity_id = \$2/.test(h.sql[0])); assert.ok(!/INSERT/.test(h.sql[0]));
  assert.deepStrictEqual(h.params[0], [OWNER, P, '2026-10-13T09:00:00.000Z', 1]); assert.strictEqual(r.txn_count, 1);
});
it('a party not on the list → null, nothing else tried (the counter picks from the list; a stranger is not minted here)', async () => {
  const h = handle([]); assert.strictEqual(await crm.traded(h, OWNER, P, null), null); assert.strictEqual(h.sql.length, 1);
});
it('the shop itself, or a name that is not an id → no statement at all (a shop is never its own party, H3)', async () => {
  const h = handle([]); assert.strictEqual(await crm.traded(h, OWNER, OWNER, null), null); assert.strictEqual(await crm.traded(h, OWNER, 'Ravi Stores', null), null); assert.strictEqual(h.sql.length, 0);
});
it('routes/chits.js: the bump runs INSIDE the delivery\'s withEntity, on deliver\'s own client, in a savepoint, skipping a recipient', () => {
  const s = CF.read(API);
  /* T2-SPLIT (2026-10-14): the write is the sendWrite step now — the same two lines, so matched whatever their indent; RAIL-149 may put ONE verifySourceCarry line (same client c, same transaction) before deliver */
  const m = /await withEntity\(sender_id, async \(entityClient\) => \{\r?\n(?:\s*await creditCap\.holdUnderLock\(entityClient, sendState\);[^\n]*\r?\n)?(?:\s*await require\('\.\.\/lib\/bill-number-taken'\)\.judge\(entityClient, [^\n]*\r?\n)?(?:\s*await require\('\.\.\/lib\/order-bill-gate'\)\.judge\(entityClient, [^\n]*\r?\n)?(?:\s*if \(sendState\.sourceCarry\) await costWrite\.verifySourceCarry\(entityClient, [^\n]*\r?\n)?\s*await mint\.deliver\(sender_id, chit_id, copies, \{ is_draft: !!promote_draft_id, client: entityClient \}\);/.exec(s);
  const i = m ? m.index : -1;
  assert.ok(i > 0, 'deliver runs on the route\'s own withEntity client');
  const block = s.slice(i, i + 1100);
  assert.ok(/trySavepoint\(entityClient, \(\) => require\('\.\.\/lib\/crm'\)\.traded\(entityClient, sender_id, namedParty, require\('\.\.\/lib\/crm'\)\.billMoment\(business_json, now\)\), null\)/.test(block), 'traded in a savepoint, at the bill\'s own moment (FW24-W04)');
  assert.ok(/namedParty && !isRecipient/.test(block), 'a named party that also receives the chit is counted by the recipient block only');
  assert.ok(/require\('\.\.\/lib\/crm'\)\.namedParty\(business_json\)/.test(s), 'whom the bill names: lib/crm.namedParty → books-hooks.partyFromCustomer, the one reading');
  assert.strictEqual(crm.namedParty({ customer: { name: 'Anbu', party_id: P } }), P); assert.strictEqual(crm.namedParty({ customer: { entity_id: P } }), P); assert.strictEqual(crm.namedParty({}), null);
});
it('FW24-W04: the last purchase is the day the bill was made (a July bill keyed in December is July), else the send; a till clock running ahead is not believed', () => {
  const now = '2026-12-24T10:00:00.000Z';
  assert.strictEqual(crm.billMoment({ billed_at: '2026-07-02T11:00:00' }, now), '2026-07-02T11:00:00');
  assert.strictEqual(crm.billMoment({}, now), now); assert.strictEqual(crm.billMoment(null, new Date(now)), now); assert.strictEqual(crm.billMoment({ billed_at: 'last July' }, now), now);
  assert.strictEqual(crm.billMoment({ billed_at: '2030-01-01T00:00:00Z' }, new Date(now)), now);
  ['2026-02-31T10:00', '2026-07-02T10:00 or so'].forEach((typed) => assert.strictEqual(crm.billMoment({ billed_at: typed }, now), now, typed + ' is no moment: the send stands, so the bill is still counted'));
  assert.strictEqual(crm.billMoment({ billed_at: '2028-02-29T10:00' }, '2028-03-01T10:00:00.000Z'), '2028-02-29T10:00');
});
it('FW24-W04: a customer typed by name on the bill, and a connected customer sent one, take the same moment (no NOW() in the send-bill writers)', async () => {
  const billed = { billed_at: '2026-07-02T11:00:00', customer: { name: 'Tobin Ames' } }, now = '2026-12-24T10:00:00.000Z';
  const stubs = [[path.join(API, 'db'), 'withEntity'], [path.join(API, 'lib', 'local-identity'), 'addCustomer'], [path.join(API, 'lib', 'customer-groups'), 'receiverBecomesCustomer']].map(([file, key]) => { const mod = require(file); return { mod, key, was: mod[key] }; });
  const h = handle([{ party_id: P }]);
  stubs[0].mod.withEntity = async (_owner, run) => run(h); stubs[1].mod.addCustomer = async () => ({ exists: true, local: { identity_id: P } }); stubs[2].mod.receiverBecomesCustomer = async () => true;
  const file = require.resolve(path.join(API, 'lib', 'chits-send-bill')); delete require.cache[file];
  try {
    const send = require(file);
    await send.addNamedCounterCustomer(OWNER, billed, now);
    await send.addReceiverToCustomerList({ sender_id: OWNER, business_json: billed, now }, { entity_id: P });
  } finally { stubs.forEach((stub) => { stub.mod[stub.key] = stub.was; }); delete require.cache[file]; }
  assert.strictEqual(h.sql.length, 2); h.params.forEach((given) => assert.strictEqual(given[2], '2026-07-02T11:00:00'));
  assert.ok(/last_txn_at = GREATEST\(customer_list\.last_txn_at, EXCLUDED\.last_txn_at\)/.test(h.sql[1]), 'an older bill that arrives late never moves the date back');
});
it('the stage stays DERIVED: assemble() says customer once txn_count > 0; isLead() is false then', () => {
  const src = fs.readFileSync(path.join(API, 'lib', 'crm.js'), 'utf8');
  assert.ok(/party\.lead = row\.added_via === 'lead' \? \{ stage: \(Number\(row\.txn_count\) \|\| 0\) > 0 \? 'customer'/.test(src));
  assert.strictEqual(crm.isLead({ lead: { stage: 'customer' }, customer: { txn_count: 1 }, roles: { supplier: false } }), false);
  assert.strictEqual(crm.isLead({ lead: { stage: 'trial' }, customer: { txn_count: 0 }, roles: { supplier: false } }), true);
});
it("W-47: the record route sends is_lead (the explicit key list in GET /parties/:id once dropped it: seen on sit-x3)", () => {
  assert.ok(/gstn: rec\.gstn, is_lead: rec\.is_lead, city: rec\.city,/.test(fs.readFileSync(path.join(API, 'routes', 'crm.js'), 'utf8')), 'the record answer lists is_lead');
});
it("W-47: the answer carries is_lead = THE isLead rule: sale due → no; a bill we owe (a supplier) → no, role untouched; nothing open → yes", () => {
  assert.ok(/is_lead: isLead\(party\)/.test(fs.readFileSync(path.join(API, 'lib', 'crm.js'), 'utf8')), 'readerFacts carries is_lead');
  const base = () => ({ lead: { stage: 'demo' }, customer: { txn_count: 0 }, roles: { customer: true }, dues: { open_side: false } });
  const sale = Object.assign(base(), { dues: { open_side: true, owes_us_minor: 900, we_owe_minor: 0 } });
  const bill = Object.assign(base(), { roles: { customer: true, supplier: true }, dues: { open_side: true, owes_us_minor: 0, we_owe_minor: 500 } });
  assert.strictEqual(crm.readerFacts(sale, [], null).is_lead, false);
  assert.strictEqual(crm.readerFacts(bill, [], null).is_lead, false); assert.strictEqual(bill.roles.supplier, true); assert.strictEqual(bill.lead.stage, 'demo');
  assert.strictEqual(crm.readerFacts(base(), [], null).is_lead, true);
});
(async () => { let ok = 0; for (const [w, f] of checks) { try { await f(); ok++; console.log('  ok  ' + w); } catch (e) { process.exitCode = 1; console.log('  FAIL ' + w + '\n      ' + e.message); } } console.log('  ' + ok + ' checks'); })();
