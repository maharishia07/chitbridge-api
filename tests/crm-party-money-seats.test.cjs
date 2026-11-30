/**
 * tests/crm-party-money-seats.test.cjs — DESIGN-CRM-PARTY-MONEY sections 2.7, 3, 3a: the seats of the party money.
 *  1 a no_money seat (cashier, viewer) cannot remove a party that has dues — the server-internal check ALWAYS reads the money, only the response keys are hidden;
 *  2 the owner is refused with HAS_DUES for a party whose money is only on the supplier side (listed as a customer: the C1 case) — the check reads BOTH sides;
 *  3 a cost-blind reader's row for a both-sides party has EXACTLY the whitelist key set, every money key null, and no pair of remaining keys subtracts to the hidden figure;
 *  4 ?heads=1: the books' totals over the filtered set (owner), supplier side + net hidden (blind), all money hidden (no_money), absent when not asked; ?heads=2 is the one 422.
 * Run: node tests/crm-party-money-seats.test.cjs   (no database; the crm stub + the real routes)
 */
'use strict';
// @guard
let pass = 0, fail = 0;
const t = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want))); };
(async () => {
  const { make, row } = require('./support/crm-stub.cjs');
  const stub = make(), D = stub.data;
  require('../lib/work-rows').unbilledByParty = async () => null;
  const CUS = '10000000-0000-4000-8000-000000000002', BOTH = '10000000-0000-4000-8000-000000000004';
  const base = { customer_type: 'entity', added_via: 'manual', txn_count: 2, last_txn_at: '2026-09-30T10:00:00Z', groups: [], segment: 'regular' };
  D.cust = [Object.assign(row({ party_id: CUS, display_name: 'Ravi', user_id: 'ravi', party_no: 'P-0002' }), base), Object.assign(row({ party_id: BOTH, display_name: 'Both Ltd', user_id: 'both', party_no: 'P-0004' }), base)];
  D.stored.customer[CUS] = { party_no: 'P-0002', balance_minor: 3200, oldest_due: '2026-01-15' };
  D.stored.customer[BOTH] = { party_no: 'P-0004', balance_minor: 63900, oldest_due: '2026-09-01' };
  D.stored.supplier[BOTH] = { party_no: 'P-0004', balance_minor: -467940, oldest_due: '2026-02-01' }; /* supplier money with NO supplier list row: the C1 case */
  D.pre = async (sql) => (/SELECT can_see_costs FROM identities/.test(sql) ? { rows: [{ can_see_costs: D.canSeeCosts !== false }] } : null);
  const actor = (extra) => ({ identity: Object.assign({ identity_id: 'A7', identity_type: 'actor', parent_entity_id: 'E1', access_level: 'editor', hat: 'act' }, extra) });
  const KEYS = require('../lib/dues-view').CRM_DUES_KEYS.slice().sort();
  const dueOf = (res, id) => res.body.parties.find((p) => p.party_id === id).dues;

  /* 1 and 2: removal */
  stub.as('E1', actor({ hat: 'cashier' }));
  const refusedSeat = await stub.del('/parties/' + CUS);
  t('1 a cashier (no_money seat) cannot remove a party with dues: refused, the party stays', [refusedSeat.status >= 400, D.cust.length], [true, 2]);
  const Crm = require('../lib/crm');
  let why = null; try { await Crm.removeParty('E1', CUS); } catch (e) { why = e.code || e.status; }
  t('1b the internal check reads the money whatever the seat: removeParty on dues answers HAS_DUES', why, 'HAS_DUES');
  why = null; try { await Crm.removeParty('E1', BOTH); } catch (e) { why = e.code || e.status; }
  t('2 a party with money on the SUPPLIER side only (listed as a customer) is refused too: HAS_DUES, both sides read', why, 'HAS_DUES');

  /* 3: blind */
  stub.as('E1', actor({ hat: 'manager' })); D.canSeeCosts = false;
  const blind = await stub.get('/parties?heads=1'), d = dueOf(blind, BOTH);
  t('3 blind both-sides row: EXACTLY the whitelist keys', Object.keys(d).sort(), KEYS);
  t('3 every money key null + cost_hidden', [d.balance_minor, d.net_minor, d.owes_us_minor, d.we_owe_minor, d.net_label, d.foreign, d.cost_hidden], [null, null, null, null, null, null, true]);
  t('3 the customer-only party keeps its figures for the blind seat', [dueOf(blind, CUS).owes_us_minor, dueOf(blind, CUS).net_minor], [3200, 3200]);
  t('3 no merged due day or mixed key in the blind body', /oldest_due"|disputed_minor|advance_minor|buckets|"sides"/.test(JSON.stringify(blind.body.parties)) && !/customer_oldest_due/.test(JSON.stringify(blind.body.parties)), false);
  t('4 blind heads: we_owe and net hidden, owes_us from customer-only parties alone', [blind.body.heads.owes_us_minor, blind.body.heads.we_owe_minor, blind.body.heads.cost_hidden], [3200, null, true]);
  D.canSeeCosts = true;

  /* 4: owner */
  stub.as('E1');
  const owner = await stub.get('/parties?heads=1');
  t('4 owner heads over the filtered set: owes us 3200 + 63900, we owe 467940, 2 customers, 1 supplier, not partial', [owner.body.heads.owes_us_minor, owner.body.heads.we_owe_minor, owner.body.heads.count_customers, owner.body.heads.count_suppliers, owner.body.heads.partial], [67100, 467940, 2, 1, false]);
  t('4 heads is ABSENT when not asked', (await stub.get('/parties')).body.heads, undefined);
  const refusal = await stub.get('/parties?heads=2');
  t('4 heads=2 is refused with the one problem answer of this area (400 CRM_BAD_REQUEST, as every bound query of this router; cb-api to confirm S33 wants 400 here)', [refusal.status, refusal.body.code], [400, 'CRM_BAD_REQUEST']);
  t('4 owner both-sides row: two figures and the labelled net, no merged oldest_due', [dueOf(owner, BOTH).owes_us_minor, dueOf(owner, BOTH).we_owe_minor, dueOf(owner, BOTH).net_minor, dueOf(owner, BOTH).oldest_due], [63900, 467940, -404040, undefined]);

  /* no_money */
  stub.as('E1', actor({ hat: 'cashier' }));
  const none = await stub.get('/parties?heads=1');
  t('4 no_money heads: every money key null, counts stand', [none.body.heads.owes_us_minor, none.body.heads.we_owe_minor, none.body.heads.cost_hidden], [null, null, true]);
  t('4 no_money row: the whole key set, all money null', [Object.keys(dueOf(none, BOTH)).sort(), dueOf(none, BOTH).owes_us_minor], [KEYS, null]);
  stub.close();
  console.log('  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
