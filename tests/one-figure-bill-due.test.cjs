/**
 * one-figure-bill-due.test.cjs - ONE-FIGURE drift 8 (28 Nov 2026): "is anything still owed on this bill" has ONE reader (lib/books-bill-due.liveDueByRef over books-engines.netOpen).
 * The Bills folder (bill-steps facts: `owed`, `money.settled`) summed party_item per bill - gross of a receipt left on account - while Remind and the party bills page read netOpen (net of it).
 * HAND CASES (minor units; one party per case, because netOpen pools a party's receipts; the figures are worked out here, then compared with the code):
 *   A  B1 1000.00 with 300.00 allocated and a 200.00 receipt on account: raw open 700.00, LIVE 1000-300-200 = 500.00 -> owed; the stored step text still says 700.00 (history, not netted)
 *   B  B2 1000.00 with 300.00 allocated and 700.00 on account: raw 700.00, LIVE 0.00 -> settled, not owed
 *   C  B3 400.00 (older) and B4 500.00, one 600.00 receipt on account: oldest first -> B3 0.00 settled, B4 500-200 = 300.00 owed (raw: both owed in full)
 *   D  B5 300.00 with a 500.00 receipt on account: LIVE 0.00 settled; the 200.00 left over is an advance, never a negative due
 *   E  Anand (another customer) B6 300.00; Ravi's receipts on account must NOT cover it: LIVE 300.00 owed
 *   F  payable side: supplier Mill, bill 700.00 (the shop owes) with a 200.00 advance paid on account: LIVE 500.00 owed
 * Run: node tests/one-figure-bill-due.test.cjs   (offline: a fake db answers the reads; the real engines run)
 */
'use strict';
process.env.DATABASE_URL = '';
const path = require('path'), cp = require('child_process');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', RAVI = '77777777-7777-4777-8777-777777777777', ANAND = '88888888-8888-4888-8888-888888888888', MILL = '99999999-9999-4999-8999-999999999999', BEENA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', CHARU = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', DEEP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHIT = (n) => 'c0000000-0000-4000-8000-00000000000' + n;

const rows = [];
let seq = 0;
const add = (party, side, account, ref, against, kind, amount, date, due) => rows.push({ item_id: ++seq, party_id: party, account_id: account, side, ref, against_ref: against, ref_kind: kind, kind: null, amount_minor: amount, pending_minor: null, currency: 'INR', due_date: due || null, doc_date: date, status: null, reverses: null, reverses_kind: null, entry_id: null, payment_id: null, note: null, created_at: '2026-11-0' + (1 + (seq % 8)) + 'T06:00:00Z' });
const bill = (party, ref, amount, date, due) => add(party, 'receivable', 'AR', ref, ref, 'bill', amount, date, due);
const allocated = (party, pay, ref, amount, date) => { add(party, 'receivable', 'AR', pay, pay, 'on_account', -amount, date); add(party, 'receivable', 'AR', pay, ref, 'allocation', -amount, date); add(party, 'receivable', 'AR', pay, pay, 'allocation', amount, date); };
const onAccount = (party, pay, amount, date) => add(party, 'receivable', 'AR', pay, pay, 'on_account', -amount, date);
bill(RAVI, CHIT(1), 100000, '2026-10-01', '2026-10-31'); allocated(RAVI, 'pay:1', CHIT(1), 30000, '2026-10-05'); onAccount(RAVI, 'pay:2', 20000, '2026-10-06'); // A
bill(BEENA, CHIT(2), 100000, '2026-10-02', '2026-11-01'); allocated(BEENA, 'pay:3', CHIT(2), 30000, '2026-10-07'); onAccount(BEENA, 'pay:4', 70000, '2026-10-08'); // B
bill(CHARU, CHIT(3), 40000, '2026-10-03', '2026-11-02'); bill(CHARU, CHIT(4), 50000, '2026-10-04', '2026-11-03'); onAccount(CHARU, 'pay:5', 60000, '2026-10-09'); // C
bill(DEEP, CHIT(5), 30000, '2026-10-05', '2026-11-04'); onAccount(DEEP, 'pay:6', 50000, '2026-10-10'); // D
bill(ANAND, CHIT(6), 30000, '2026-10-06', '2026-11-05'); // E (Deep's 200.00 left over on account is Deep's, it must not cover Anand's bill)
add(MILL, 'payable', 'AP', CHIT(7), CHIT(7), 'bill', 70000, '2026-10-07', '2026-11-06'); add(MILL, 'payable', 'AP', 'pay:7', 'pay:7', 'on_account', -20000, '2026-10-11'); // F

/* the raw per-bill sums the folder used to read (what the `money` query returns) */
const rawMoney = (ids) => ids.map((id) => {
  const mine = rows.filter((r) => r.against_ref === id), bills = mine.filter((r) => r.ref_kind === 'bill' && r.ref === r.against_ref);
  return { chit_id: id, open_minor: String(mine.reduce((a, r) => a + r.amount_minor, 0)), bill_minor: bills.length ? String(bills.reduce((a, r) => a + r.amount_minor, 0)) : null, at: null };
});
const sqls = [];
const fakeDb = {
  query: async (text, args) => {
    sqls.push(text);
    if (/FROM party_item i LEFT JOIN books_payment/.test(text)) return { rows: rawMoney(args[1]) };
    if (/SUM\(amount_minor\) AS open_minor/.test(text)) { const r = rawMoney([args[1]])[0]; return { rows: [{ open_minor: r.open_minor, bill_minor: r.bill_minor }] }; }
    if (/WITH RECURSIVE net/.test(text)) { const holders = new Set(rows.filter((r) => args[1].includes(r.against_ref)).map((r) => r.party_id)); return { rows: rows.filter((r) => holders.has(r.party_id)) }; }
    return { rows: [] };
  }
};
const dbm = require(path.join(API, 'db'));
dbm.withEntity = async (entity, fn) => fn(fakeDb);
const Due = require(path.join(API, 'lib', 'books-bill-due')), Steps = require(path.join(API, 'lib', 'bill-steps'));
const folderRows = (refs) => refs.map((id) => ({ chit_id: id, doc_kind: id === CHIT(7) ? 'bill_received' : 'bill_issued', current_status: 'accepted', created_at: '2026-10-01T06:00:00Z', all_recipients: [] }));
const ALL = [1, 2, 3, 4, 5, 6, 7].map(CHIT);

(async () => {
  const live = await Due.liveDueByRef(fakeDb, SHOP, ALL);
  const golden = { 1: 50000, 2: 0, 3: 0, 4: 30000, 5: 0, 6: 30000, 7: 50000 };
  Object.keys(golden).forEach((n) => ok('hand case bill ' + n + ': live due ' + (golden[n] / 100).toFixed(2), live.get(CHIT(n)) === golden[n], 'got ' + live.get(CHIT(n))));
  const raw = rawMoney(ALL).map((r) => Math.abs(Number(r.open_minor)));
  ok('the old raw sums differ where a receipt sits on account (A 700.00, B 700.00, C 400.00 and 500.00, D 300.00): that is the drift', raw[0] === 70000 && raw[1] === 70000 && raw[2] === 40000 && raw[3] === 50000 && raw[4] === 30000, JSON.stringify(raw));
  const flagsOf = (facts) => [1, 2, 3, 4, 5, 6, 7].map((n) => { const f = facts.get(CHIT(n)); return f.money && f.money.settled ? 'settled' : f.owed ? 'owed' : 'open'; }).join();
  const GOLDEN_FLAGS = 'owed,settled,settled,owed,settled,owed,owed';
  const facts = await Steps.facts(SHOP, folderRows(ALL));
  ok('the Bills folder flags follow the live due: A owed, B settled, C: B3 settled and B4 owed, D settled, E owed, F owed', flagsOf(facts) === GOLDEN_FLAGS, flagsOf(facts));
  ok('E: another customer\'s receipt on account does not cover this bill (netOpen is per party)', live.get(CHIT(6)) === 30000);
  const stepAmounts = await require(path.join(API, 'lib', 'bill-privacy')).billAmounts(SHOP, CHIT(1));
  ok('A: the STORED step text keeps its own figure, 700.00 due of 1000.00 (history of that payment, never netted)', stepAmounts.due_minor === 70000 && stepAmounts.of_minor === 100000, JSON.stringify(stepAmounts));
  const scoped = sqls.find((s) => /WITH RECURSIVE net/.test(s));
  ok('one party-scoped read of the open items for the whole folder page (never one per bill)', !!scoped && /x\.party_id IN \(SELECT h\.party_id FROM party_item h/.test(scoped) && sqls.filter((s) => /WITH RECURSIVE net/.test(s)).length === 2);
  // MUTATIONS
  const real = Due.liveDueByRef;
  Due.liveDueByRef = async () => new Map(); /* a second computation back: the folder falls to its raw sums */
  const mutated = flagsOf(await Steps.facts(SHOP, folderRows(ALL)));
  Due.liveDueByRef = real;
  ok('MUTATION: the raw per-bill sum back in the folder turns the golden red', mutated !== GOLDEN_FLAGS, mutated);
  const run = (env) => cp.spawnSync(process.execPath, [path.join(__dirname, 'one-figure.test.cjs')], { env: Object.assign({}, process.env, env), encoding: 'utf8', windowsHide: true });
  const clean = run({});
  ok('the guard passes on the code as it is', clean.status === 0, clean.stdout.slice(-400));
  ok('MUTATION: a planted second reader of the party-scoped open items turns the guard red', run({ SCAN_SELFTEST: '1' }).status === 1);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
