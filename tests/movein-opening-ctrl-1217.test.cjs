// @guard
'use strict';
/**
 * tests/movein-opening-ctrl-1217.test.cjs — AN OPENING CUSTOMERS / SUPPLIERS BALANCE WITH NO NAMED PARTY LIVES ON THE "OWED, NOT NAMED" LEDGER (lane movein-opening-ctrl-1217; real book xero2: opening Accounts Payable waited in Suspense, the year close refused).
 * Made-up books only (invented names and figures), the adopted AU pack, the in-memory books rig. HAND FIGURES (the fixture xero-tb.csv: A/R 4,400.00 Dr, A/P 2,200.00 Cr, an unknown ledger 3,500.00 Dr):
 *   A  the plan: the A/R and A/P lines are `add` rows on "Trade Receivables" / "Trade Payables" (made at apply), not skipped; a chart that HAS that ledger uses its code and makes none
 *   B  apply: Suspense holds ONLY the unknown ledger's 3,500.00 Dr (was 5,700.00: it held the controls too); both ledgers exist in the controls' own groups; the same file again makes no second ledger
 *   C  a named bills file moves out of it: 1,000.00 of bills on Suppliers → Trade Payables 1,200.00 Cr left, Suppliers 1,000.00 Cr, together 2,200.00 = their trial balance; Suspense unchanged
 *   D  bills beyond what the trial balance held (1,500.00 more, 1,200.00 left): 1,200.00 moves, the 300.00 excess is the books' own difference in Suspense, never a debit balance made up
 *   E  the proof door: their ONE Accounts Payable line (2,200.00 Cr) equals ours (control + not-named ledger); without the fold it shows two differences
 * It goes red when: the control line goes back to a skip (A, B) · the ledger is made twice (B) · the bills stop moving out (C: the books count 3,200.00) · the cap goes (D) · the proof stops folding (E).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const Un = require('../lib/move-in-unnamed');
const Ledger = require('../lib/move-in-ledger');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const FIX = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'move-in', f), 'utf8');
const rowsOf = (kind, csv) => { const p = MI.readFile({ csv }); return MI.cells(kind, p, MI.guess(kind, p.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }))); };
const planAU = (kind, inp) => MI.plan(kind, Object.assign({ country: 'AU', source_country: 'AU' }, inp));
function chartFromPack(pack) {
  const rows = E.chartRows(pack), ids = new Map();
  return rows.map((r, i) => { const id = '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'); ids.set(r.code, id);
    return { account_id: id, code: r.code, name: r.name, parent_id: r.parent ? (ids.get((rows.find((x) => x.key === r.parent && x.is_group) || {}).code) || null) : null, is_group: r.is_group, nature: r.nature, role: r.role, active: true, source_code: null }; });
}
const CTRL = ['debtors', 'creditors'];
const AB = (chart) => chart.map((x) => (CTRL.includes(x.role) ? Object.assign({}, x, { source_code: x.role === 'debtors' ? '610' : '800' }) : x));
/* A · the plan */
{
  const chart = AB(chartFromPack(AU)), world = { pack: AU, chart };
  const pl = planAU('trial_balance', { source: 'xero', currency: 'AUD', as_at: '2026-07-01', rows: rowsOf('trial_balance', FIX('xero-tb.csv')), world });
  const ar = pl.rows.find((r) => r.line === 3), ap = pl.rows.find((r) => r.line === 5);
  eq([ar.action, ar.data.name, ar.data.unnamed_new, ar.data.dr_minor], ['add', 'Trade Receivables', true, 440000], 'A: A/R opens on a new Trade Receivables');
  eq([ap.action, ap.data.name, ap.data.cr_minor], ['add', 'Trade Payables', 220000], 'A: A/P opens on a new Trade Payables');
  const control = chart.find((x) => x.role === 'creditors'), have = Object.assign({}, control, { account_id: 'u-1', code: '2150', name: 'Trade Payables', role: null, source_code: null });
  const again = planAU('trial_balance', { source: 'xero', currency: 'AUD', as_at: '2026-07-01', rows: rowsOf('trial_balance', FIX('xero-tb.csv')), world: { pack: AU, chart: chart.concat([have]) } });
  const ap2 = again.rows.find((r) => r.line === 5);
  eq([ap2.data.code, ap2.data.unnamed_new], ['2150', false], 'A: a chart that has the ledger uses it and makes none');
  eq(Un.tbRow(chart, 'creditors', 0), null, 'a nil line opens nothing');
}
/* E · the proof door */
{
  const chart = AB(chartFromPack(AU)), control = chart.find((x) => x.role === 'creditors');
  const unnamed = { code: '2150', name: 'Trade Payables', role: null, is_group: false, parent_id: control.parent_id, account_id: 'u-1' };
  const theirs = [{ code: String(control.code), net_minor: -220000 }], ours = [{ code: '2150', debit_minor: 0, credit_minor: 220000 }];
  const withChart = chart.concat([unnamed]);
  eq(Ledger.compare(theirs, Un.foldOurRows(ours, theirs, withChart, 'AUD'), null, 'AUD').state, 'matched', 'E: their one A/P line equals control + not-named');
  assert.strictEqual(Ledger.compare(theirs, ours, null, 'AUD').differences.length, 2, 'E: without the fold the two ledgers differ'); n++;
  const own = theirs.concat([{ code: '2150', net_minor: -50000 }]);
  eq(Un.foldOurRows([{ code: '2150', debit_minor: 0, credit_minor: 50000 }, { code: String(control.code), debit_minor: 0, credit_minor: 220000 }], own, withChart, 'AUD').length, 2, 'E: their own Trade Payables line keeps the ledger apart');
}
/* B C D · the write */
const H = require('./support/books-harness.cjs');
const X = H.load();
(async () => {
  if (!X.src.dir) { console.log('  SKIP  ' + X.src.why); return; }
  const SHOP = '11111111-1111-4111-8111-111111111111', SUP = '44444444-4444-4444-8444-444444444444';
  const M = require('./support/books-memory.cjs'); M.fakeDb.countryRow = { country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: {} };
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  await X.B.enable(X.db, SHOP, { country: 'AU', today: '2026-07-05' });
  const setting = await X.B.settingOf(X.db, SHOP), ctx = (w, at) => ({ world: w, setting, by: 'u1', as_at: at || '2026-07-01', currency: 'AUD' });
  const move = async (kind, csv, extra, at) => { const w = await MI.world(X.db, SHOP, kind, setting); const pl = planAU(kind, Object.assign({ source: 'xero', currency: 'AUD', as_at: at || '2026-07-01', rows: rowsOf(kind, csv), world: w }, extra)); return MI.apply(X.db, SHOP, pl, ctx(w, at)); };
  await move('accounts', FIX('xero-accounts.csv'));
  const tb = async (at) => (await X.B.trialBalance(X.db, SHOP, at || '2026-07-01')).rows;
  const net = (rows, pred) => rows.filter(pred).reduce((m, r) => m + (r.debit_minor || 0) - (r.credit_minor || 0), 0);
  const out = await move('trial_balance', FIX('xero-tb.csv'));
  eq(out.entry.suspense_minor, -350000, 'B: Suspense holds only the unknown ledger');
  const chart = await X.store.accounts(X.db, SHOP);
  const tp = chart.find((x) => x.name === 'Trade Payables'), tr = chart.find((x) => x.name === 'Trade Receivables'), cp = chart.find((x) => x.role === 'creditors');
  assert.ok(tp && tr && !tp.role && String(tp.parent_id) === String(cp.parent_id), 'B: both ledgers sit in the controls own group'); n++;
  await move('trial_balance', FIX('xero-tb.csv'));
  eq(chart.length, (await X.store.accounts(X.db, SHOP)).length, 'B: the same file again makes no second ledger');
  let rows = await tb();
  eq([net(rows, (r) => r.name === 'Trade Payables'), net(rows, (r) => r.name === 'Trade Receivables')], [-220000, 440000], 'B: the opening is on the two ledgers');
  /* C */
  X.T.parties.push({ owner: SHOP, party_id: SUP, party_no: 'P-00009', name: 'Kumar Traders', supplier: true });
  const head = 'ContactName,InvoiceNumber,InvoiceDate,DueDate,Total,InvoiceAmountPaid,InvoiceAmountDue\n';
  await move('open_bills', head + 'Kumar Traders,B-1,15 Jun 2026,15 Jul 2026,"1,000.00",0.00,"1,000.00"\n', { side: 'payable' });
  rows = await tb();
  const isCtl = (r) => r.role === 'creditors';
  eq([net(rows, (r) => r.name === 'Trade Payables'), net(rows, isCtl)], [-120000, -100000], 'C: 1,000.00 moved out of the not-named ledger');
  eq(net(rows, (r) => r.name === 'Trade Payables' || isCtl(r)), -220000, 'C: together still their 2,200.00 (no double count)');
  /* D */
  await move('open_bills', head + 'Kumar Traders,B-2,16 Jun 2026,16 Jul 2026,"1,500.00",0.00,"1,500.00"\n', { side: 'payable' }, '2026-07-02');
  rows = await tb('2026-07-02');
  eq(net(rows, (r) => r.role === 'suspense'), 30000 + 350000, 'D: the 300.00 beyond the trial balance is Suspense (with the unknown ledger 3,500.00), the books\' own difference');
  eq(net(rows, (r) => r.name === 'Trade Payables'), 0, 'D: the not-named ledger is emptied, never turned into a debit');
  eq(net(rows, isCtl), -250000, 'D: the control holds both bills');
  console.log(n + ' checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
