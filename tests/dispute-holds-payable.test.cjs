/**
 * dispute-holds-payable.test.cjs — A DISPUTE ON A BILL WE OWE HOLDS IT FROM PAYMENT UNTIL RESOLVED (the owner, 24 Dec 2026, PM/ATHI-DECISIONS.md; Fable review FW24-D01).
 * Hand figures (the sit-x5 Juniper Deli case; AU shop, AUD): supplier Fig & Barrel has three open bills, FB-201 440.00, FB-202 275.00, FB-203 165.00 = 880.00 (88000 minor).
 *   P1  no dispute: 880.00 offered settles 3 bills (apply 88000).
 *   P2  an OPEN rail dispute on FB-201's chit: 880.00 offered settles FB-202 + FB-203 = 440.00 (44000), FB-201 reads disputed with apply 0, 440.00 stays on account.
 *   P3  naming FB-201 in a payment is refused in words ("in dispute"), nothing written; the bank sheet's open documents leave FB-201 out (bank matching cannot settle it).
 *   P4  resolved on the rail: 880.00 settles 3 bills again (the hold is the dispute, nothing was stored to release).
 *   P5  payables ONLY: a customer's bill in an open rail dispute still takes the customer's payment (the receivable freeze is RAIL-242, not decided).
 *   P6  nothing is written by the hold: no status row in party_item, no row with `derived`; an unreadable dispute table holds nothing and refuses nothing.
 * Red first: with lib/books-payment-advice.js partyItems reading raw rows (develop before this change) P2, P3 and P4's contrast fail. Runs on the in-memory twin (no database).
 * OWNS      the proof of the payment-path hold · CALLED BY scripts/guards.cjs (the @guard marker) · CARD 03-disputes-service-and-register/disputes-per-party-confidential
 */
// @guard
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const SHOP = '11111111-1111-4111-8111-000000001224', SUPPLIER = '22222222-2222-4222-8222-000000001224', CUSTOMER = '33333333-3333-4333-8333-000000001224';
const CHIT = { 201: 'c0000000-0000-4000-8000-000000000201', 202: 'c0000000-0000-4000-8000-000000000202', 203: 'c0000000-0000-4000-8000-000000000203', INV: 'c0000000-0000-4000-8000-000000000900' };
const BILLS = [['FB-201', 201, 440, '2026-12-01'], ['FB-202', 202, 275, '2026-12-05'], ['FB-203', 203, 165, '2026-12-09']];
const NOW = '2026-12-24T03:00:00Z';

/** an AU shop with the supplier's three bills and one customer invoice (330.00), each posted from its own chit */
async function shop() {
  const X = H.load();
  require(path.join(H.API, 'lib', 'shop-clock')).set(NOW);
  X.T.parties.push({ owner: SHOP, party_id: SUPPLIER, party_no: 'P-00001', name: 'Fig & Barrel', supplier: true }, { owner: SHOP, party_id: CUSTOMER, party_no: 'P-00002', name: 'Corner Cafe', customer: true });
  X.T.identities.push({ identity_id: SHOP, display_name: 'Juniper Deli', country: 'AU', currency_code: 'AUD', timezone: 'Australia/Sydney', policy_flags: {} });
  await X.store.saveSetting(X.db, SHOP, { enabled: true, walkin_grain: 'day', country: 'AU', functional_currency: 'AUD' });
  await X.B.enable(X.db, SHOP, { by: SHOP, today: '2026-11-20' });
  for (const [ref, key, amount, date] of BILLS)
    await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', ref, date, currency: 'AUD', party: SUPPLIER, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_chit_id: CHIT[key], source_ref: 'chit:' + CHIT[key] });
  await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-12-02', currency: 'AUD', party: CUSTOMER, by_rate: [{ rate: 0, taxable: 330 }], paid: {}, round_off: 0, source_chit_id: CHIT.INV, source_ref: 'chit:' + CHIT.INV });
  return X;
}
const raise = (X, chit, at) => { const row = { dispute_id: 'd-' + chit.slice(-3), entity_id: SHOP, chit_id: chit, role: 'raiser', raised_by_entity_id: SHOP, status: 'open', created_at: at || '2026-12-23T22:00:00Z', resolved_at: null }; X.T.disputes.push(row); return row; };
const ask = (X, amount) => X.dbStub.withEntity(SHOP, (db) => X.B.proposeFor(db, SHOP, { party: SUPPLIER, direction: 'out', amount_minor: amount, currency: 'AUD' }));
const settledOf = (prop) => prop.proposal.filter((row) => row.apply_minor > 0).map((row) => row.bill_no || row.against_ref);
const pay = (X, more) => X.dbStub.withEntity(SHOP, (db) => X.B.recordPayment(db, SHOP, Object.assign({ party_id: SUPPLIER, direction: 'out', currency: 'AUD', mode: 'bank', received_at: '2026-12-24', by: SHOP, strict_date: false }, more)));
const openBills = (byRef) => Object.keys(byRef).filter((ref) => byRef[ref].kind === 'bill' && byRef[ref].outstanding_minor > 0);

(async () => {
  console.log('\n== dishold-1224 · a dispute on a bill we owe holds it from payment ==\n');
  if (!H.enginesSrc().dir) { console.log('   SKIP: ' + H.enginesSrc().why + '\n\n0 checks'); process.exit(1); }

  const X = await shop();
  const before = await ask(X, 88000);
  ok('P1 no dispute: 880.00 settles 3 bills', before.apply_minor === 88000 && settledOf(before).length === 3 && before.open_minor === 88000, JSON.stringify([before.apply_minor, settledOf(before), before.open_minor]));
  const refOf201 = (before.proposal.find((row) => row.open_minor === 44000) || {}).against_ref;
  const itemsBefore = X.T.items.length;

  raise(X, CHIT[201]);
  const held = await ask(X, 88000);
  const row201 = held.proposal.find((row) => row.against_ref === refOf201);
  ok('P2 open dispute on FB-201: 880.00 offered settles 2 bills = 440.00', held.apply_minor === 44000 && settledOf(held).length === 2, JSON.stringify([held.apply_minor, settledOf(held)]));
  ok('P2 FB-201 reads disputed, apply 0, still open 440.00 (the owed figure does not move: 880.00)', !!row201 && row201.disputed === true && row201.apply_minor === 0 && row201.open_minor === 44000 && held.open_minor === 88000, JSON.stringify([row201, held.open_minor]));
  ok('P2 the other 440.00 stays on account, never on the held bill', held.on_account_minor === 44000, String(held.on_account_minor));
  const exact = await ask(X, 44000);
  ok('P2 440.00 offered settles FB-202 + FB-203 and nothing stays on account', exact.apply_minor === 44000 && exact.on_account_minor === 0 && settledOf(exact).length === 2, JSON.stringify([exact.apply_minor, exact.on_account_minor]));

  ok('P6 the hold wrote nothing (read before any payment): no status row, no derived row, the item count as before the dispute', X.T.items.length === itemsBefore && !X.T.items.some((item) => item.ref_kind === 'status' || item.derived), String(X.T.items.length) + ' vs ' + itemsBefore);
  const refused = await pay(X, { amount_minor: 44000, client_ref: 'dishold-named', allocations: [{ against_ref: refOf201, amount_minor: 44000 }] }).then(() => null, (e) => e);
  ok('P3 a payment that NAMES the held bill is refused in words (in dispute)', !!refused && /in dispute/i.test(String(refused.message)), String(refused && refused.message)); /* the database rolls the refused payment back with its transaction; the twin has no rollback, so its row stays here and the counts below read the bills only */
  const BankOpen = require(path.join(H.API, 'lib', 'bank-open'));
  const names = new Map([[SUPPLIER, { party_id: SUPPLIER, name: 'Fig & Barrel', supplier: true }], [CUSTOMER, { party_id: CUSTOMER, name: 'Corner Cafe', customer: true }]]);
  raise(X, CHIT.INV); /* P5: the customer's invoice is in an open rail dispute too */
  const sheet = await X.dbStub.withEntity(SHOP, (db) => BankOpen.openDocuments(db, SHOP, { names, currency: 'AUD' }));
  const supplierOpen = sheet.open_items.filter((doc) => doc.side === 'supplier');
  ok('P3 the bank sheet offers FB-202 and FB-203 to match, never the held FB-201 (440.00 open, not 880.00)', supplierOpen.length === 2 && supplierOpen.reduce((sum, doc) => sum + doc.open_minor, 0) === 44000 && !supplierOpen.some((doc) => doc.ref === refOf201), JSON.stringify(supplierOpen.map((doc) => [doc.bill_no, doc.open_minor])));

  const receipt = await X.dbStub.withEntity(SHOP, (db) => X.B.proposeFor(db, SHOP, { party: CUSTOMER, direction: 'in', amount_minor: 33000, currency: 'AUD' }));
  ok('P5 payables only: the customer\'s disputed invoice still takes its receipt (330.00 applied)', receipt.apply_minor === 33000 && receipt.proposal.length === 1 && receipt.proposal[0].disputed === false, JSON.stringify([receipt.apply_minor, receipt.proposal]));
  ok('P5 …and the bank sheet still offers it to match', sheet.open_items.filter((doc) => doc.side === 'customer').length === 1, JSON.stringify(sheet.open_items.map((doc) => doc.side)));

  const oldest = await pay(X, { amount_minor: 44000, client_ref: 'dishold-oldest', allocate: 'oldest_first' }).then((out) => out, (e) => e);
  const after = X.E.receivables().outstanding(await X.dbStub.withEntity(SHOP, (db) => X.B.partyItems(db, SHOP, SUPPLIER, null))).by_ref;
  ok('P6 paying 440.00 oldest-first settles FB-202 + FB-203: only FB-201 stays open (440.00, disputed) and no hold row is stored',
    !(oldest instanceof Error) && openBills(after).length === 1 && openBills(after)[0] === refOf201 && after[refOf201].outstanding_minor === 44000 && after[refOf201].disputed === true && !X.T.items.some((item) => item.derived || item.status === 'disputed'),
    (oldest && oldest.message) || JSON.stringify(Object.keys(after).map((ref) => [after[ref].kind, after[ref].outstanding_minor, !!after[ref].disputed])));

  /* P4: resolve on the rail releases it (a fresh shop, so the three bills are all open again) */
  const Y = await shop();
  const open = raise(Y, CHIT[201]);
  const heldY = await ask(Y, 88000);
  ok('P4 held while open: 440.00', heldY.apply_minor === 44000, String(heldY.apply_minor));
  open.status = 'resolved'; open.resolved_at = '2026-12-24T02:30:00Z'; /* resolved the same day: it ends on its own day */
  const released = await ask(Y, 88000);
  ok('P4 resolved on the rail: 880.00 settles 3 bills again, nothing disputed', released.apply_minor === 88000 && settledOf(released).length === 3 && !released.proposal.some((row) => row.disputed), JSON.stringify([released.apply_minor, settledOf(released)]));
  raise(Y, CHIT[202], '2026-12-25T09:00:00Z');
  const ahead = await ask(Y, 88000);
  ok('P4 a dispute dated after now holds nothing yet', ahead.apply_minor === 88000, String(ahead.apply_minor));

  /* R: the books' own Hold / Release beside the rail hold (cb-critic, 24 Dec). The database rolls a refused write back; the twin keeps the row, so each case reads its own fresh shop. */
  const status = (S, word, date) => S.dbStub.withEntity(SHOP, (db) => S.B.postEntry(db, SHOP, { type: 'party_status', party: SUPPLIER, side: 'supplier', against_ref: CHIT[201] /* the id the bill is held under: the twin has no bill numbers */, status: word, currency: 'AUD', by: SHOP, date })).then((out) => out, (e) => e);
  const R = await shop();
  raise(R, CHIT[201]);
  const lifted = await status(R, 'undisputed');
  ok('R1 a hand Release under an open rail dispute is refused 409 in words (resolve the dispute), never "Released"', lifted instanceof Error && lifted.status === 409 && lifted.code === 'BOOKS_CONFLICT' && /open dispute/.test(lifted.message) && /Resolve the dispute/.test(lifted.message) && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(lifted.message), String(lifted && (lifted.message || JSON.stringify(lifted))));
  const Q = await shop();
  const handHeld = await status(Q, 'disputed');
  const heldQ = await ask(Q, 88000);
  const handFree = await status(Q, 'undisputed');
  const freeQ = await ask(Q, 88000);
  ok('R2 the books\' own Hold and Release still work with no rail dispute: 440.00 while held, 880.00 once released', handHeld.ok === true && heldQ.apply_minor === 44000 && handFree.ok === true && freeQ.apply_minor === 88000, JSON.stringify([handHeld.ok, heldQ.apply_minor, handFree.ok || handFree.message, freeQ.apply_minor]));
  /* R3 the Sydney morning: a stored Release dated the SHOP's day (25 Dec in Sydney) while the clock's UTC day is still 24 Dec; the rail dispute raised after it must still hold */
  const M = await shop();
  await status(M, 'disputed', '2026-12-24');
  await status(M, 'undisputed', '2026-12-25');
  raise(M, CHIT[201], '2026-12-24T02:00:00Z');
  const morning = await ask(M, 88000);
  ok('R3 a stored Release dated a day AHEAD of the clock never hides an open rail dispute: still 440.00', morning.apply_minor === 44000, String(morning.apply_minor));

  /* an unreadable dispute table: the books' own flag only, no hold invented, no payment refused */
  const Z = await shop();
  raise(Z, CHIT[201]);
  Z.db.disputesUnreadable = true;
  const blind = await ask(Z, 88000).then((out) => out, (e) => e);
  Z.db.disputesUnreadable = false;
  ok('P6 an unreadable dispute table refuses nothing and invents no hold (logged; the books flag only)', !!blind && blind.apply_minor === 88000, String(blind && (blind.message || blind.apply_minor)));

  console.log('\n' + (fail ? '  FAIL ' + fail + ' failed' : '  ok ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
