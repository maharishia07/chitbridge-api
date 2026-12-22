// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/super-due-payg-1222.test.cjs — B36 super due date (lib/super-due.js) and B12 PAYG paid through the staff_payment door (lib/books-staff-payment.js). No DB, no network.
 *  HAND FIGURES. Pay day Tue 22 Dec 2026: the 7th business day after is Tue 5 Jan 2027 (23, 24, 29, 30, 31 Dec, 4 Jan, 5 Jan; 25, 28 Dec and 1 Jan are holidays, 26-27 Dec and 2-3 Jan weekend).
 *  Two runs of super 10,000 (22 Dec) and 6,000 (15 Dec); 9,000 still owed → the NEWEST run 9,000 only (oldest paid first); 12,000 owed → 10,000 (22 Dec) + 2,000 (15 Dec); 17,000 owed → 16,000 + 1,000 undated.
 *  PAYG: a period already paid is refused (the period judge); ANOTHER owed period is still payable; a shop with no BAS door uses the ledger judge alone; nothing owed on the ledger is refused first.
 *  A mutant that skips the period judge fails the "already paid" case.
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };

const { PAYROLL } = require('../lib/reg-au-v1017');
const superDue = require('../lib/super-due');
const runs = [{ day: '2026-12-22', super_minor: 10000 }, { day: '2026-12-15', super_minor: 6000 }];
const layOf = (owed) => superDue.layBalanceOverRuns(PAYROLL, runs, owed, 'AUD');
const a = layOf(9000), b = layOf(12000), c = layOf(17000);
t('9,000 owed is the newest run only, due Tue 5 Jan 2027', a.parts.length === 1 && a.parts[0].amount_minor === 9000 && a.parts[0].due_date === '2027-01-05' && a.undated === 0, JSON.stringify(a));
t('12,000 owed = 10,000 (22 Dec) + 2,000 (15 Dec)', b.parts.length === 2 && b.parts[0].amount_minor === 10000 && b.parts[1].amount_minor === 2000 && b.parts[1].pay_day === '2026-12-15', JSON.stringify(b));
t('17,000 owed = 16,000 dated + 1,000 undated, never given a date', c.parts.length === 2 && c.undated === 1000);
t('the dates are the engine\'s own (superDue), carried with provisional and the safe date', a.parts[0].provisional === true && typeof a.parts[0].earliest_safe_date === 'string');
t('a run before 1 Jul 2026 gets no date and says not_built', superDue.layBalanceOverRuns(PAYROLL, [{ day: '2026-06-30', super_minor: 500 }], 500, 'AUD').parts[0].not_built === true);
const fakeHandle = (rows) => ({ query: async () => ({ rows: rows.map((r) => ({ entry_id: r.day, day: r.day, cr_minor: r.super_minor, dr_minor: 0 })) }) });
const answer = (owed, pack) => superDue.superDueOf(fakeHandle(runs), 'e1', { payroll: pack, owedMinor: owed, asOf: '2026-12-31', currency: 'AUD' });

const FILE = path.join(API, 'lib', 'books-staff-payment.js');
const SRC = fs.readFileSync(FILE, 'utf8');
const stillByPeriod = { 'P-PAID': 0, 'P-OPEN': 50000 };
/** the staff-payment module loaded from text with its three collaborators swapped for stubs (so a mutant loads the same way) */
function load(source, ledgerOwed, hasBas) {
  const stubs = {
    './books-bs-read': { owedAt: async () => (ledgerOwed === null ? null : { payg_payable_minor: ledgerOwed }) },
    './books-remit-heads': {
      remitHeadsOf: () => (hasBas ? [{ head: 'payg', output: 'payg_withholding_payable' }] : []),
      refuseRemitOverpay: async (handle, entity, shop, span, paid, refuse) => { if (paid.payg > stillByPeriod[span.key]) throw refuse('That is more than the period still owes: ' + stillByPeriod[span.key]); }
    },
    './books': { packOf: () => ({}) }
  };
  let text = source;
  Object.keys(stubs).forEach((id) => { text = text.split("require('" + id + "')").join('global.__stubs[' + JSON.stringify(id) + ']'); });
  global.__stubs = stubs;
  const m = new Module(FILE, null);
  m.filename = FILE;
  m.paths = Module._nodeModulePaths(path.dirname(FILE));
  m._compile(text, FILE);
  return m.exports;
}
const note = (key, minor) => ({ pays: 'payg', minor, day: '2026-12-22', part: false, cur: 'AUD', settings: {}, span: key ? { key } : undefined });
const verdict = async (lib, n) => { try { await lib.checkOwed({}, 'e1', n); return 'posts'; } catch (e) { return /^STAFF_/.test(e.code || '') ? e.code : e.message; } };

(async () => {
  t('nothing owed leaves the key out', JSON.stringify(await answer(0, PAYROLL)) === '{}');
  t('a pack with no pay rows leaves the key out', JSON.stringify(await answer(9000, undefined)) === '{}');
  const out = await answer(9000, PAYROLL);
  t('the answer says the oldest run is assumed paid first', out.super_due.assumes === 'oldest_run_paid_first' && out.super_due.runs.length === 1);

  const real = load(SRC, 80000, true);
  t('PAYG for a period that still owes it posts, a part payment too (the period decides)', (await verdict(real, note('P-OPEN', 50000))) === 'posts' && (await verdict(real, note('P-OPEN', 20000))) === 'posts');
  t('PAYG above what the period still owes is refused', (await verdict(real, note('P-OPEN', 50001))).includes('more than the period'));
  t('PAYG for a period already paid is refused even though the ledger still owes (another period)', (await verdict(real, note('P-PAID', 100))).includes('more than the period'));
  t('another owed period is still payable after that one was paid', (await verdict(real, note('P-OPEN', 30000))) === 'posts');
  t('nothing owed on the ledger is refused before the period is asked', (await verdict(load(SRC, 0, true), note('P-OPEN', 100))) === 'STAFF_PAYMENT_NOTHING_OWED');
  t('above the ledger is refused', (await verdict(load(SRC, 40000, true), note('P-OPEN', 50000))) === 'STAFF_PAYMENT_ABOVE_OWED');
  t('a chart without the PAYG ledger is refused (not 0)', (await verdict(load(SRC, null, true), note('P-OPEN', 100))) === 'STAFF_PAYMENT_NOT_APPLICABLE');
  const noBas = load(SRC, 80000, false);
  t('no BAS door: the ledger judge alone: equal posts', (await verdict(noBas, note(null, 80000))) === 'posts');
  t('no BAS door: above owed refused, below asked', (await verdict(noBas, note(null, 80001))) === 'STAFF_PAYMENT_ABOVE_OWED' && (await verdict(noBas, note(null, 100))) === 'STAFF_PAYMENT_NEEDS_PART');
  const cut = SRC.replace('await remit.refuseRemitOverpay(', 'void (');
  t('the mutant source differs (the period judge cut out)', cut !== SRC);
  t('MUTANT: with the period judge removed a paid period is NOT refused (so the "already paid" case above fails without the fix)', (await verdict(load(cut, 80000, true), note('P-PAID', 100))) === 'posts');
  const shapes = fs.readFileSync(path.join(API, 'docs', 'contracts', 'api-output-shapes.json'), 'utf8');
  t('the closed GET /bs output shape carries super_due (else OUTPUT_ALLOWLIST strips the key)', shapes.indexOf('"wages_owed": {') > 0 && shapes.indexOf('"super_due": {') > shapes.indexOf('"wages_owed": {'));
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
