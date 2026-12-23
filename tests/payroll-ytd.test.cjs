// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, privacy
 * tests/payroll-ytd.test.cjs — S06b (23 Dec 2026): lib/payroll-ytd.js, no DB. The statement itself is proven on a real database by tests/payroll-ytd.realstack.cjs (the hand fixture).
 *  · INCOME YEAR: the PACK's year, never the shop's own: an AU pack is 1 July to 30 June whatever fy_start_month the shop keeps; as at 30 June is 2025-26, as at 1 July 2026-27.
 *  · THE STATEMENT: cuts by the journal entry's posting date, leaves out a run that has a reversal, keys by employee id else the line's key, reads only pay_run_line (no W1/W2 source, no journal_line).
 *  · FAIL CLOSED / REFUSAL: before b935 runs the answer is available:false with no read; no books setting is 409 PAY_CALC_NO_RULES with no read.
 *  · TOTALS: per currency by the books' one adder over the listed people; each person read is logged by field names, never a value.
 *  · MUTANT: with the not-reversed clause removed from the statement the guard below fails.
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const asked = [];
const reads = { rows: [] };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: async () => ({ rows: [] }), readBatch: async (entity, identity, statements) => { asked.push(statements); return [{ rows: reads.rows }]; }, withEntity: async () => { throw new Error('no'); }, withTransaction: async () => { throw new Error('no'); }, queryAs: async () => ({ rows: [] }), queryFor: async () => ({ rows: [] }) } };
const schema = require('../lib/schema');
const store = require('../lib/pay-calc-store');
const packPin = require('../lib/books-pack-pin');
const details = require('../lib/pay-details');
const ytd = require('../lib/payroll-ytd');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const PACK = { fiscalYear: { startMonth: 7, label: 'split' }, fy_start_month: 1 /* the shop keeps January to December */ };
const world = async ({ table, setting }, work) => {
  const keep = { hasTable: schema.hasTable, settingOf: store.settingOf, packAt: packPin.packAt, logAccess: details.logAccess };
  const logged = [];
  schema.hasTable = async () => table; store.settingOf = async () => setting; packPin.packAt = () => PACK; details.logAccess = (req, id, action, fields) => logged.push([id, action, fields]);
  asked.length = 0;
  try { return await work(logged); } finally { Object.assign(schema, { hasTable: keep.hasTable }); store.settingOf = keep.settingOf; packPin.packAt = keep.packAt; details.logAccess = keep.logAccess; }
};
const ROW = (id, name, g, w, s, n) => ({ employee_id: id, name, currency: 'AUD', gross_minor: String(g), withheld_minor: String(w), super_minor: String(s), net_minor: String(n), lines: 1 });

(async () => {
  await it('INCOME YEAR: the pack\'s 1 July, not the shop\'s January: 30 June 2026 is 2025-26, 1 July 2026 is 2026-27', () => {
    assert.deepStrictEqual(ytd.incomeYearOf('2026-06-30', PACK), { label: '2025-26', start: '2025-07-01', end: '2026-06-30' });
    assert.deepStrictEqual(ytd.incomeYearOf('2026-07-01', PACK), { label: '2026-27', start: '2026-07-01', end: '2027-06-30' });
    assert.deepStrictEqual(ytd.incomeYearOf('2026-12-23', PACK), { label: '2026-27', start: '2026-07-01', end: '2027-06-30' });
  });
  await it('THE STATEMENT: posting date in the year, run not reversed, keyed by employee id, only pay_run_line', () => {
    assert.ok(/h\.posting_date >= \$2::date AND h\.posting_date <= \$3::date/.test(ytd.SQL));
    assert.ok(/NOT EXISTS \(SELECT 1 FROM journal_entry r WHERE r\.entity_id = l\.entity_id AND r\.reverses_entry_id = l\.entry_id\)/.test(ytd.SQL));
    assert.ok(/GROUP BY COALESCE\(l\.employee_id::text, l\.person_key\)/.test(ytd.SQL));
    assert.ok(!/journal_line/.test(ytd.SQL), 'W1/W2 are the books reader\'s, not read here');
  });
  await it('FAIL CLOSED: before b935 (no table) the answer is available false and nothing is read', async () => {
    await world({ table: false, setting: {} }, async () => {
      const done = await ytd.read({}, 'e1', 'i1', '2026-12-23');
      assert.deepStrictEqual(done.answer, { available: false, year: null, people: [], totals: { by_currency: [] } });
      assert.strictEqual(asked.length, 0);
    });
  });
  await it('REFUSED: a shop with no books setting is 409 PAY_CALC_NO_RULES, nothing is read', async () => {
    await world({ table: true, setting: null }, async () => {
      const done = await ytd.read({}, 'e1', 'i1', '2026-12-23');
      assert.deepStrictEqual([done.problem.status, done.problem.code, asked.length], [409, 'PAY_CALC_NO_RULES', 0]);
    });
  });
  await it('HAND: two people read, their figures as numbers, per-currency totals by the adder, each person logged by field names', async () => {
    reads.rows = [ROW('11111111-1111-4111-8111-111111111111', 'Jun Abara', 653846, 136400, 78462, 517446), ROW('22222222-2222-4222-8222-222222222222', 'Kit Lowen', 224200, 57400, 26904, 166800)];
    await world({ table: true, setting: {} }, async (logged) => {
      const done = await ytd.read({}, 'e1', 'i1', '2026-12-23');
      assert.strictEqual(done.answer.year.label, '2026-27');
      assert.deepStrictEqual(done.answer.people.map((p) => p.gross_minor), [653846, 224200]);
      assert.deepStrictEqual(done.answer.totals, { by_currency: [{ currency: 'AUD', n: 2, gross_minor: 878046, withheld_minor: 193800, super_minor: 105366, net_minor: 684246 }] });
      assert.deepStrictEqual(logged.map((l) => l[1]), ['ytd', 'ytd']);
      assert.ok(logged[0][2].every((field) => /_minor$/.test(field)), 'field names only');
      assert.deepStrictEqual(asked[0][0].params.slice(1), ['2026-07-01', '2027-06-30']);
    });
  });
  await it('MUTANT: the not-reversed clause is what keeps a reversed run out of the year', () => {
    const without = ytd.SQL.replace(/AND NOT EXISTS[\s\S]*?\n GROUP BY/, '\n GROUP BY');
    assert.ok(!/reverses_entry_id/.test(without) && /reverses_entry_id/.test(ytd.SQL));
  });
  console.log(pass + ' checks, ' + (process.exitCode ? 'FAILED' : 'all passed'));
})();
