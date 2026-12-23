// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/pay-calc.test.cjs — PPL-61: the AU pay calculation door. No DB, no network.
 *  · HAND CASES 1 to 12 of docs/17-people-employees-hr-and-payroll/HAND-FIGURES-PAYROLL-AU.md, to the cent (wages paid, PAYG, super, net); the figures below are typed from that file, never from the code.
 *  · OFF: the door refuses with PAY_CALC_DOOR_OFF while the shop flag is off, with PAY_CALC_PACK_DRAFT while the register row is draft (both are needed), and PAY_CALC_NO_RULES for a pack without the pay rows.
 *  · REFUSED BY CODE, never guessed: offsets, Medicare adjustment, the 27th fortnight, an answer not given, scale 4 with a student loan, outside 2026-27, the working holiday band gap, an unregistered employer, facts that disagree, pay above the super bound.
 *  · KEY CHECK: an imported run equals a calculated run: case 10 worked out here, sent to the existing pay_run posting rule as staff lines, gives the same summary journal, W1 and W2 as the same totals keyed as one totals-only run.
 *  · MUTANT: with the gate removed the off door would work a pay out, so the off test can fail.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const API = path.join(__dirname, '..');
const calc = require('../lib/pay-calc');
const payRun = require('../lib/posting-pay-run');
const { PAYROLL } = require('../lib/reg-au-v1017');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const person = (basis, rate, frequency, facts) => ({ pay_basis: basis, rate_minor: rate, frequency, start_date: '2026-01-01', pack_json: Object.assign({}, FACTS, facts) });
const rulesOn = (payDate) => ({ payroll: PAYROLL, payDate, extra_pay_period: false, whmRegistered: true });
const work = (payDate, pay, line) => calc.calcLine(rulesOn(payDate), pay, Object.assign({ person_id: 'p' }, line));
const cents = (r) => [r.gross_minor, r.withheld_minor, r.super_minor, r.net_minor];

/* the 12 hand cases: [name, pay day, pay row, line, [wages paid, PAYG, super, net] in cents] */
const CASES = [
  ['1 weekly salary, threshold', '2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, scale: '2' }), {}, [120000, 20200, 14400, 99800]],
  ['2 fortnightly salary, threshold', '2026-07-17', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}, [326923, 68200, 39231, 258723]],
  ['3 monthly salary, 33 cents', '2026-07-31', person('salary', 10000000, 'monthly', { tax_free_threshold: true }), {}, [833333, 188100, 100000, 645233]],
  ['4 weekly hourly, no threshold', '2026-07-24', person('hourly', 3200, 'weekly', { tax_free_threshold: false }), { hours: '28' }, [89600, 21500, 10752, 68100]],
  ['5 fortnightly hourly, no TFN', '2026-08-14', person('hourly', 2500, 'fortnightly', { tfn_declaration_held: false }), { hours: '72.5' }, [181250, 85100, 21750, 96150]],
  ['6 fortnightly, student loan', '2026-08-28', person('salary', 11465350, 'fortnightly', { tax_free_threshold: true, student_loan: true }), {}, [440975, 130800, 52917, 310175]],
  ['7 working holiday maker', '2026-08-07', person('hourly', 2269, 'weekly', { whm: true }), { hours: '30', paid_before_minor: 0 }, [68070, 10200, 8168, 57870]],
  ['8 casual with overtime', '2026-08-21', person('hourly', 3750, 'weekly', { tax_free_threshold: true }), { hours: '30', overtime_minor: 33750 }, [146250, 28600, 13500, 117650]],
  ['9 salary sacrifice', '2026-09-11', person('salary', 7280000, 'fortnightly', { tax_free_threshold: true }), { sacrifice_minor: 40000 }, [240000, 40400, 73600, 199600]],
  ['11 monthly, student loan', '2026-09-30', person('salary', 12753456, 'monthly', { tax_free_threshold: false, student_loan: true }), {}, [1062788, 413400, 127535, 649388]],
  ['12 nil withholding', '2026-12-18', person('hourly', 2600, 'weekly', { tax_free_threshold: true }), { hours: '14' }, [36400, 0, 4368, 36400]]
];
CASES.forEach((c) => it('hand case ' + c[0] + ' to the cent', () => assert.deepStrictEqual(cents(work(c[1], c[2], c[3])), c[4])));

it('cases 6 and 11 split for the payslip: tax part plus loan part equals the combined scale', () => {
  assert.deepStrictEqual(work(CASES[5][1], CASES[5][2], {}).split, { tax_minor: 104800, student_loan_minor: 26000 });
  assert.deepStrictEqual(work(CASES[9][1], CASES[9][2], {}).split, { tax_minor: 315500, student_loan_minor: 97900 });
});

/* case 10: three people on one fortnightly run */
const RUN10 = '2026-09-25';
const PEOPLE10 = [
  ['Jun', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}],
  ['Kit', person('hourly', 2950, 'fortnightly', { tax_free_threshold: false, scale: '1' }), { hours: '76' }],
  ['Mel', person('hourly', 2500, 'fortnightly', { whm: true }), { hours: '80', paid_before_minor: 0 }]
];
const run10 = () => {
  const rows = new Map(PEOPLE10.map((p, i) => ['id' + i, p[1]]));
  return calc.calcRun(rulesOn(RUN10), rows, PEOPLE10.map((p, i) => Object.assign({ person_id: 'id' + i }, p[2])));
};
it('hand case 10: three people, each line and the run totals to the cent', () => {
  const run = run10();
  assert.deepStrictEqual(run.lines.map(cents), [[326923, 68200, 39231, 258723], [224200, 57400, 26904, 166800], [200000, 30000, 24000, 170000]]);
  assert.deepStrictEqual(run.totals, { by_currency: [{ currency: 'AUD', n: 3, gross_minor: 751123, withheld_minor: 155600, super_minor: 90135, net_minor: 595523 }] });
});

/* the key check */
const host = { toMinor: (v) => Math.round(Number(v) * 100), refuse: (w) => new Error(w), makeLine: (role, dr, cr) => ({ role, dr, cr }), owner: () => {}, classOf: () => {} };
const CTX = { pack: {}, P: { accountOf: () => ({}) } };
const journalOf = (event) => payRun.payrun.posting(host, Object.assign({ type: 'pay_run', class: 'wages', owner: true }, event), 'AUD', CTX);
it('KEY CHECK: an imported run equals a calculated run: same journal, W1 and W2', () => {
  const run = run10();
  const staffEvent = { employees: run.lines.map((line, i) => calc.staffRow(line, PEOPLE10[i][0])) };
  const keyed = { gross: 7511.23, withheld: 1556, super: 901.35 };
  const calculated = journalOf(staffEvent), imported = journalOf(keyed);
  assert.deepStrictEqual(calculated, imported);
  const wages = calculated.filter((l) => l.role === 'wages').reduce((a, l) => a + l.dr, 0), payg = calculated.filter((l) => l.role === 'payg_withholding_payable').reduce((a, l) => a + l.cr, 0);
  assert.deepStrictEqual([wages, payg], [751123, 155600]); /* W1 and W2 */
});

/* the door */
const FLAGS_ON = { pay_calc_door: 'on' };
const PACK_DRAFT = { country: 'AU', version: '1.0.17', payroll: PAYROLL };
const code = (r) => (r ? r.code : null);
it('the door is OFF by default: no flag, flag off, or an empty flag set refuse with PAY_CALC_DOOR_OFF', () => {
  assert.strictEqual(code(calc.doorRefusal(undefined, PACK_DRAFT)), 'PAY_CALC_DOOR_OFF');
  assert.strictEqual(code(calc.doorRefusal({ pay_calc_door: 'off' }, PACK_DRAFT)), 'PAY_CALC_DOOR_OFF');
  assert.strictEqual(code(calc.doorRefusal({}, PACK_DRAFT)), 'PAY_CALC_DOOR_OFF');
});
it('flag on but the pack register row is draft: PAY_CALC_PACK_DRAFT (both switches are needed)', () => {
  assert.strictEqual(code(calc.doorRefusal(FLAGS_ON, PACK_DRAFT)), 'PAY_CALC_PACK_DRAFT');
  assert.strictEqual(code(calc.doorRefusal(FLAGS_ON, { country: 'AU', version: '9.9.9', payroll: PAYROLL })), 'PAY_CALC_PACK_DRAFT');
  assert.strictEqual(code(calc.doorRefusal(FLAGS_ON, { country: 'NZ', version: '1.0.3' })), 'PAY_CALC_PACK_DRAFT');
});
it('the register in the repo ships every row draft: nothing is live until Athi says', () => {
  const register = JSON.parse(fs.readFileSync(path.join(API, 'data', 'pay-door-register.json'), 'utf8'));
  Object.keys(register.packs).forEach((country) => Object.keys(register.packs[country]).forEach((version) => assert.strictEqual(register.packs[country][version], 'draft')));
});
it('a live row and the flag open the door; a live row without the pack rows is PAY_CALC_NO_RULES', () => {
  const register = require('../data/pay-door-register.json');
  register.packs.AU['1.0.17'] = 'live';
  try {
    assert.strictEqual(calc.doorRefusal(FLAGS_ON, PACK_DRAFT), null);
    assert.strictEqual(code(calc.doorRefusal(FLAGS_ON, { country: 'AU', version: '1.0.17' })), 'PAY_CALC_NO_RULES');
    assert.strictEqual(code(calc.doorRefusal({ pay_calc_door: 'off' }, PACK_DRAFT)), 'PAY_CALC_DOOR_OFF');
  } finally { register.packs.AU['1.0.17'] = 'draft'; }
});
it('MUTANT: with the flag test removed the off door is not refused, so the off test can fail', () => {
  const file = path.join(API, 'lib', 'pay-calc.js');
  const source = fs.readFileSync(file, 'utf8').replace("if (!payCalcOn(flags)) return", "if (false) return");
  assert.notStrictEqual(source, fs.readFileSync(file, 'utf8'));
  const mod = new Module(file, null);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  mod._compile(source, file);
  assert.notStrictEqual(mod.exports.doorRefusal({ pay_calc_door: 'off' }, PACK_DRAFT).code, 'PAY_CALC_DOOR_OFF');
});
it('the door file holds no arithmetic on a rate or a bracket: the withheld figure and the super come only from the reader', () => {
  const source = fs.readFileSync(path.join(API, 'lib', 'pay-calc.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(/payg\.withholding\(/.test(source) && /payg\.noTfn\(/.test(source) && /payg\.workingHoliday\(/.test(source) && /payg\.superFor\(/.test(source));
  assert.ok(!/0\.12|1200|rate_e4|\bscales\b/.test(source));
});

/* refused by code */
const refusedWith = (payDate, pay, line, rules) => {
  const result = calc.calcLine(Object.assign(rulesOn(payDate), rules || {}), pay, Object.assign({ person_id: 'p' }, line));
  return result.refused ? result.refused.code : 'WORKED';
};
const BASE = () => person('salary', 6240000, 'weekly', { tax_free_threshold: true });
it('offsets, a Medicare adjustment and the 27th fortnight are refused AU_PAYG_NOT_COVERED', () => {
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, offsets_claimed: true }), {}), 'AU_PAYG_NOT_COVERED');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, medicare_adjustment: true }), {}), 'AU_PAYG_NOT_COVERED');
  assert.strictEqual(refusedWith('2026-07-10', BASE(), {}, { extra_pay_period: true }), 'AU_PAYG_NOT_COVERED');
});
it('an answer not given is AU_PAYG_INPUT_MISSING, never read as no', () => {
  const noOffsets = BASE();
  delete noOffsets.pack_json.offsets_claimed;
  assert.strictEqual(refusedWith('2026-07-10', noOffsets, {}), 'AU_PAYG_INPUT_MISSING');
  assert.strictEqual(refusedWith('2026-07-10', BASE(), {}, { extra_pay_period: undefined }), 'AU_PAYG_INPUT_MISSING');
  const noDeclaration = BASE();
  delete noDeclaration.pack_json.tfn_declaration_held;
  assert.strictEqual(refusedWith('2026-07-10', noDeclaration, {}), 'AU_PAYG_INPUT_MISSING');
  const noScale = person('salary', 6240000, 'weekly', {});
  assert.strictEqual(refusedWith('2026-07-10', noScale, {}), 'AU_PAYG_INPUT_MISSING');
});
it('scale 4 with a student loan, a day outside 2026-27, the band gap and an unregistered employer are refused with the reader\'s own code', () => {
  assert.strictEqual(refusedWith('2026-08-14', person('hourly', 2500, 'fortnightly', { tfn_declaration_held: false, student_loan: true }), { hours: '72.5' }), 'AU_PAYG_NOT_COVERED');
  assert.strictEqual(refusedWith('2027-07-02', BASE(), {}), 'AU_PAYG_NO_SCHEDULE_FOR_DATE');
  assert.strictEqual(refusedWith('2026-06-30', BASE(), {}), 'AU_PAYG_NO_SCHEDULE_FOR_DATE');
  const holiday = person('hourly', 2269, 'weekly', { whm: true });
  assert.strictEqual(refusedWith('2026-08-07', holiday, { hours: '30', paid_before_minor: 13500050 }), 'AU_PAYG_WHM_BAND_GAP');
  assert.strictEqual(refusedWith('2026-08-07', holiday, { hours: '30', paid_before_minor: 0 }, { whmRegistered: false }), 'AU_PAYG_WHM_UNREGISTERED');
  assert.strictEqual(refusedWith('2026-08-07', holiday, { hours: '30' }), 'AU_PAYG_INPUT_MISSING');
});
it('a working holiday line says what was typed and not checked', () => {
  assert.deepStrictEqual(work('2026-08-07', CASES[6][2], CASES[6][3]).typed_not_checked, ['paid_before_minor']);
  assert.deepStrictEqual(work('2026-07-10', CASES[0][2], {}).typed_not_checked, []);
});
it('facts that disagree are refused PAY_CALC_FACTS_CONFLICT: threshold against scale, a declaration against scale 4, foreign resident against the scale, working holiday with a scale', () => {
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, scale: '1' }), {}), 'PAY_CALC_FACTS_CONFLICT');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: false, scale: '2' }), {}), 'PAY_CALC_FACTS_CONFLICT');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { scale: '4' }), {}), 'PAY_CALC_FACTS_CONFLICT');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tfn_declaration_held: false, scale: '2' }), {}), 'PAY_CALC_FACTS_CONFLICT');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, foreign_resident: true, scale: '2' }), {}), 'PAY_CALC_FACTS_CONFLICT');
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 6240000, 'weekly', { whm: true, scale: '2' }), { paid_before_minor: 0 }), 'PAY_CALC_FACTS_CONFLICT');
});
it('a person with no pay details, a pay day before they started, and bad inputs are refused in words with a code', () => {
  assert.strictEqual(calc.calcLine(rulesOn('2026-07-10'), undefined, { person_id: 'p' }).refused.code, 'PAY_CALC_NO_PAY_DETAILS');
  assert.strictEqual(refusedWith('2025-12-31', BASE(), {}), 'PAY_CALC_BEFORE_START');
  assert.strictEqual(refusedWith('2026-07-10', { ...BASE(), rate_currency: 'NZD' }, {}), 'PAY_CALC_INPUT_INVALID', 'a rate held in another currency is refused, never converted (CUR-1)');
  const hourly = person('hourly', 2500, 'weekly', { tax_free_threshold: true });
  assert.strictEqual(refusedWith('2026-07-10', hourly, {}), 'PAY_CALC_INPUT_MISSING');
  ['0', '-3', '7.123', 'abc', '1001', 12].forEach((hours) => assert.strictEqual(refusedWith('2026-07-10', hourly, { hours }), 'PAY_CALC_INPUT_INVALID'));
  assert.strictEqual(refusedWith('2026-07-10', BASE(), { hours: '10' }), 'PAY_CALC_INPUT_INVALID');
  assert.strictEqual(refusedWith('2026-07-10', BASE(), { sacrifice_minor: 99999999 }), 'PAY_CALC_INPUT_INVALID');
  assert.strictEqual(refusedWith('2026-07-10', BASE(), { overtime_minor: 1.5 }), 'PAY_CALC_INPUT_INVALID');
});
it('pay above the stated super bound is refused PAY_CALC_SUPER_BASE, not computed', () => {
  assert.strictEqual(refusedWith('2026-07-10', person('salary', 30000000, 'weekly', { tax_free_threshold: true }), {}), 'PAY_CALC_SUPER_BASE');
});
it('a run with one refused line has no totals: a half run is never totalled', () => {
  const rows = new Map([['a', BASE()]]);
  const run = calc.calcRun(rulesOn('2026-07-10'), rows, [{ person_id: 'a' }, { person_id: 'missing' }]);
  assert.strictEqual(run.totals, null);
  assert.strictEqual(run.lines[1].refused.code, 'PAY_CALC_NO_PAY_DETAILS');
});

console.log('\n' + pass + ' passed' + (process.exitCode ? ', some FAILED' : ''));
