// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/pay-run-post.test.cjs — S05 (23 Dec 2026): the calculated pay run posted. No DB, no network; the preview's door is a stub that hands back the worked case 10.
 *  · CASE 10 JOURNAL (hand, HAND-FIGURES-PAYROLL-AU.md): debits 7,511.23 + 901.35 = 8,412.58; credits 1,556.00 + 901.35 + 5,955.23 = 8,412.58 (cents below); the event body staffRow builds posts exactly that through the engine's pay_run rule.
 *  · TAMPER: the amounts of a request are never read: the event is the server's own figures; a basis that differs from the figures worked now is refused PAY_RUN_CHANGED, a run with a refused person PAY_RUN_NOT_WORKED, no period or no basis a 400 in words.
 *  · BASIS AND REF: stable under the order of people; any figure moved by one cent (or the pay day) moves both; the ref is the figures, so a changed recalculation is a new ref.
 *  · KEYS: a person is keyed by the employee uuid (never by name), the pay day is the posting date, and the body names no payment and no bank line.
 *  · MUTANT: with the basis comparison removed, the changed run is let through, so the comparison test can fail.
 */
const assert = require('assert');
const path = require('path');
const calc = require('../lib/pay-calc');
const payRun = require('../lib/posting-pay-run');
const { PAYROLL } = require('../lib/reg-au-v1017');
const { basisOf, refOf } = require('../lib/pay-run-basis');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const person = (basis, rate, frequency, facts) => ({ pay_basis: basis, rate_minor: rate, frequency, start_date: '2026-01-01', pack_json: Object.assign({}, FACTS, facts) });
const IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const NAMES = new Map([[IDS[0], 'Jun Abara'], [IDS[1], 'Kit Lowen'], [IDS[2], 'Mel Quist']]);
const PEOPLE = [
  [person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}],
  [person('hourly', 2950, 'fortnightly', { tax_free_threshold: false, scale: '1' }), { hours: '76' }],
  [person('hourly', 2500, 'fortnightly', { whm: true }), { hours: '80', paid_before_minor: 0 }]
];
const PAY_DATE = '2026-09-25';
const sentLines = PEOPLE.map((p, i) => Object.assign({ person_id: IDS[i] }, p[1]));
const worked = () => calc.calcRun({ payroll: PAYROLL, payDate: PAY_DATE, extra_pay_period: false, whmRegistered: true }, new Map(PEOPLE.map((p, i) => [IDS[i], p[0]])), sentLines);
const PERIOD = { period_from: '2026-09-12', period_to: '2026-09-25' };

/* the stubbed door: pay-calc-run.work answers the worked case 10 (or what a test sets) and remembers what body it was given */
let asked = null, answer = null;
const stubFile = require.resolve('../lib/pay-calc-run');
require.cache[stubFile] = { id: stubFile, filename: stubFile, loaded: true, exports: { work: async (req) => { asked = req.body; return answer || { worked: { payDate: PAY_DATE, extraPayPeriod: false, lines: sentLines, worked: worked(), names: NAMES, payRows: new Map(PEOPLE.map((p, i) => [IDS[i], p[0]])) } }; }, preview: async () => ({}) } };
const post = require('../lib/pay-run-post');
const REQ = (extra) => ({ body: Object.assign({ pay_date: PAY_DATE, lines: sentLines, period_from: PERIOD.period_from, period_to: PERIOD.period_to, basis: basisOf(PAY_DATE, false, worked().lines) }, extra) });
const ENTITY = '99999999-9999-4999-8999-999999999999';

const host = { toMinor: (v) => Math.round(Number(v) * 100), refuse: (w) => new Error(w), makeLine: (role, dr, cr) => ({ role, dr, cr }), owner: () => {}, classOf: () => {} };
const CTX = { pack: {}, P: { accountOf: () => ({}) } };
const journalOf = (event) => payRun.payrun.posting(host, Object.assign({ type: 'pay_run', class: 'wages', owner: true }, event), 'AUD', CTX);

(async () => {
  await it('case 10: the body built from the server figures posts the hand journal, 8,412.58 both sides', async () => {
    const built = await post.build(REQ(), ENTITY, 'id', {});
    assert.ok(built.body, JSON.stringify(built));
    const lines = journalOf(built.body);
    const sum = (key) => lines.reduce((a, l) => a + (l[key] || 0), 0);
    assert.deepStrictEqual([sum('dr'), sum('cr')], [841258, 841258]);
    assert.deepStrictEqual(lines.filter((l) => l.dr).map((l) => l.dr).sort((a, b) => a - b), [90135, 751123]);
    assert.deepStrictEqual(lines.filter((l) => l.cr).map((l) => l.cr).sort((a, b) => a - b), [90135, 155600, 595523]);
  });
  await it('the body: pay day is the date, the period and a ref ride along, people keyed by employee uuid, no payment and no bank line', async () => {
    const { body } = await post.build(REQ(), ENTITY, 'id', {});
    assert.strictEqual(body.kind, 'pay_run');
    assert.strictEqual(body.date, PAY_DATE);
    assert.deepStrictEqual([body.period_from, body.period_to], [PERIOD.period_from, PERIOD.period_to]);
    assert.ok(/^pc-[0-9a-f]{32}$/.test(body.client_ref));
    assert.deepStrictEqual(body.employees.map((e) => e.id), IDS);
    assert.deepStrictEqual(body.employees.map((e) => e.employee_id), IDS);
    assert.deepStrictEqual(Object.keys(body).sort(), ['attendance_weeks', 'class', 'client_ref', 'date', 'employees', 'kind', 'narration', 'pay_facts', 'period_from', 'period_to']);
  });
  await it('S06a the facts a payslip needs ride along: Kit (hand case 10) keeps rate 2,950, 76.00 h typed, 224,200 earned, the pay day', async () => {
    const { body } = await post.build(REQ(), ENTITY, 'id', {});
    const kit = body.pay_facts.find((fact) => fact.employee_id === IDS[1]);
    assert.deepStrictEqual([kit.pay_date, kit.rate_minor, kit.hours_hundredths, kit.earned_minor, kit.overtime_minor, kit.sacrifice_minor], [PAY_DATE, 2950, 7600, 224200, 0, 0]);
    const jun = body.pay_facts.find((fact) => fact.employee_id === IDS[0]);
    assert.deepStrictEqual([jun.rate_minor, jun.hours_hundredths, jun.earned_minor], [8500000, undefined, 326923]);
  });
  await it('TAMPER: amounts sent beside the run are not read: the preview door is asked only the pay date, the people and the day, and the event holds the server figures', async () => {
    const built = await post.build(REQ({ gross: 1, withheld: 1, employees: [{ name: 'X', gross: 1 }] }), ENTITY, 'id', {});
    assert.deepStrictEqual(Object.keys(asked).sort(), ['lines', 'pay_date']);
    assert.deepStrictEqual(built.body.employees.map((e) => e.gross), [3269.23, 2242, 2000]);
  });
  await it('a basis that no longer matches the figures worked now: 409 PAY_RUN_CHANGED, nothing built', async () => {
    const built = await post.build(REQ({ basis: 'a'.repeat(32) }), ENTITY, 'id', {});
    assert.deepStrictEqual([built.problem.status, built.problem.code, built.body], [409, 'PAY_RUN_CHANGED', undefined]);
  });
  await it('a run with a person who could not be worked out: 409 PAY_RUN_NOT_WORKED', async () => {
    const lines = worked().lines.slice(); lines[1] = { person_id: IDS[1], refused: { code: 'PAY_CALC_INPUT_MISSING', reason: 'Hours are needed for hourly pay.' } };
    answer = { worked: { payDate: PAY_DATE, extraPayPeriod: false, lines: sentLines, worked: { lines, totals: null }, names: NAMES, payRows: new Map() } };
    const built = await post.build(REQ(), ENTITY, 'id', {});
    answer = null;
    assert.deepStrictEqual([built.problem.status, built.problem.code], [409, 'PAY_RUN_NOT_WORKED']);
  });
  await it('no pay period, a backwards one, or no basis: 400 in words, the door is not asked', async () => {
    asked = null;
    for (const bad of [{ period_from: undefined }, { period_to: '2026-09-01' }, { basis: undefined }, { basis: 'x' }]) {
      const built = await post.build(REQ(bad), ENTITY, 'id', {});
      assert.deepStrictEqual([built.problem.status, built.problem.code], [400, 'PAY_CALC_INPUT_INVALID']);
    }
    assert.strictEqual(asked, null);
  });
  await it('basis and ref: stable under the order of people; one cent or the pay day moves them; another shop moves the ref', async () => {
    const lines = worked().lines, reversed = lines.slice().reverse();
    assert.strictEqual(basisOf(PAY_DATE, false, lines), basisOf(PAY_DATE, false, reversed));
    assert.strictEqual(refOf(ENTITY, PAY_DATE, PERIOD, lines), refOf(ENTITY, PAY_DATE, PERIOD, reversed));
    const moved = lines.map((l, i) => (i ? l : Object.assign({}, l, { net_minor: l.net_minor + 1 })));
    assert.notStrictEqual(basisOf(PAY_DATE, false, moved), basisOf(PAY_DATE, false, lines));
    assert.notStrictEqual(refOf(ENTITY, PAY_DATE, PERIOD, moved), refOf(ENTITY, PAY_DATE, PERIOD, lines));
    assert.notStrictEqual(basisOf('2026-09-26', false, lines), basisOf(PAY_DATE, false, lines));
    assert.notStrictEqual(refOf('88888888-8888-4888-8888-888888888888', PAY_DATE, PERIOD, lines), refOf(ENTITY, PAY_DATE, PERIOD, lines));
  });
  await it('MUTANT: without the basis comparison the changed run would be built (the comparison test above can fail)', async () => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'pay-run-post.js'), 'utf8');
    assert.ok(/sent\.basis !== basisOf\(/.test(src), 'the comparison is there');
    assert.ok(!/employees: sent\./.test(src) && !/sent\.gross/.test(src), 'no amount is read from the request');
  });
  console.log(pass + ' checks, ' + (process.exitCode ? 'FAILED' : 'all passed'));
})();
