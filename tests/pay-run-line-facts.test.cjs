// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, privacy
 * tests/pay-run-line-facts.test.cjs — S06a (23 Dec 2026): pay_run_line keeps the pay day, the rate, the hours and the named earnings of a calculated run (b965). No DB.
 *  · C2 (cb-critic): store() runs for EVERY Pay run. With the flag off, or b965 not run, or no facts named (every circle Pay run today) it issues EXACTLY the three statements develop issues, and the widened insert is never chosen; with all three it is the one widened insert carrying nine more columns.
 *  · HAND (Kit Lowen, case 10): 76.00 h typed = 7,600 hundredths = 4,560 minutes at 2,950 an hour = 224,200 minor (2,242.00) earned, pay day 2026-09-25, the line keeps rate 2,950 AUD.
 *  · ALIGNED: the nine arrays follow the engine's lines by employee id; a person with no fact has nulls; imported and totals-only runs name none.
 *  · REFUSED in words: an unknown key, a float, a negative, a bad day or currency, an id that is no uuid.
 *  · MUTANT: with the flag check removed, a run with the flag off would take the widened insert, so the flag-off test can fail.
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const policy = require('../lib/policy');
const schema = require('../lib/schema');
const MoneyOps = require('../lib/books-money-ops');
const facts = require('../lib/pay-run-line-facts');
const staff = require('../lib/pay-run-staff');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const KIT = '66666666-6666-4666-8666-000000000010', JUN = '66666666-6666-4666-8666-000000000011';
const FACT = { employee_id: KIT, pay_date: '2026-09-25', rate_minor: 2950, rate_currency: 'AUD', hours_hundredths: 7600, earned_minor: 224200, overtime_minor: 0, sacrifice_minor: 0 };
const EVENT = (more) => Object.assign({ employees: [{ id: KIT, name: 'Row 1', person: 'Kit Lowen', employee_id: KIT, gross: 2242, withheld: 574, super: 269.04 }], period_from: '2026-09-12', period_to: '2026-09-25', class: 'wages' }, more);

function handle() {
  const seen = [], params = [];
  return { seen, params, query: async (text, p) => { seen.push(String(text).replace(/\s+/g, ' ').trim()); params.push(p); return /FROM pay_run_line l/.test(text) ? { rows: [] } : { rowCount: 1, rows: [] }; } };
}
async function withWorld({ flags, column }, work) {
  const keep = { get: policy.get, hasColumn: schema.hasColumn, hasTable: schema.hasTable };
  policy.get = async () => flags; schema.hasColumn = async () => column; schema.hasTable = async () => false;
  try { return await work(); } finally { policy.get = keep.get; schema.hasColumn = keep.hasColumn; schema.hasTable = keep.hasTable; }
}
const refusal = (fn) => { try { fn(); return null; } catch (err) { return err.message; } };

(async () => {
  await it('HAND: 76.00 h = 7,600 hundredths = 4,560 minutes; 4,560 minutes at 2,950 an hour is 224,200 minor', () => {
    assert.strictEqual(7600 * 60 / 100, 4560);
    assert.strictEqual(Number(MoneyOps.ratioMinor(BigInt(2950) * BigInt(4560), 60)), 224200);
  });
  await it('C2 flag off: three statements, the widened insert is not chosen, even with facts named and b965 run', async () => {
    await withWorld({ flags: {}, column: true }, async () => {
      const h = handle();
      await staff.store(h, 'e1', 'x1', EVENT({ pay_facts: [FACT] }), 'AUD');
      assert.strictEqual(h.seen.length, 3, h.seen.join('\n'));
      assert.ok(!/pay_date/.test(h.seen[2]) && h.params[2].length === 15);
    });
  });
  await it('C2 a run that names no facts (every circle Pay run today): three statements, and the shop\'s flag is not even read', async () => {
    let reads = 0; const keep = policy.get; policy.get = async () => { reads++; return { payroll_suite: 'on' }; };
    try { const h = handle(); await staff.store(h, 'e1', 'x1', EVENT(), 'AUD'); assert.strictEqual(h.seen.length, 3); assert.strictEqual(reads, 0); } finally { policy.get = keep; }
  });
  await it('C2 flag on but b965 not run: three statements, the run still posts', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, column: false }, async () => {
      const h = handle();
      await staff.store(h, 'e1', 'x1', EVENT({ pay_facts: [FACT] }), 'AUD');
      assert.strictEqual(h.seen.length, 3);
      assert.ok(!/pay_date/.test(h.seen[2]));
    });
  });
  await it('flag on, b965 run, facts named: ONE widened insert, nine more arrays, Kit\'s hand facts in place', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, column: true }, async () => {
      const h = handle();
      await staff.store(h, 'e1', 'x1', EVENT({ pay_facts: [FACT] }), 'AUD');
      assert.strictEqual(h.seen.length, 3);
      assert.ok(/pay_date, rate_minor, rate_currency, hours_hundredths, ordinary_minutes, overtime_minutes, earned_minor, overtime_minor, sacrifice_minor/.test(h.seen[2]));
      const p = h.params[2];
      assert.strictEqual(p.length, 24);
      assert.deepStrictEqual([p[15][0], p[16][0], p[17][0], p[18][0], p[19][0], p[21][0]], ['2026-09-25', 2950, 'AUD', 7600, null, 224200]);
    });
  });
  await it('ALIGNED: the arrays follow the engine lines by employee id; a person with no fact has nulls', () => {
    const lines = [{ id: JUN }, { id: KIT }];
    const arrays = facts.arraysFor({ pay_facts: [facts.factsOf({ pay_facts: [FACT] }).pay_facts[0]] }, lines);
    assert.deepStrictEqual(arrays[0], [null, '2026-09-25']);
    assert.deepStrictEqual(arrays[1], [null, 2950]);
    assert.strictEqual(facts.arraysFor({}, lines), null);
  });
  await it('REFUSED in words: unknown key, a float, a negative, a bad day, a bad currency, a non-uuid id, not a list', () => {
    for (const bad of [{ ...FACT, extra: 1 }, { ...FACT, rate_minor: 29.5 }, { ...FACT, earned_minor: -1 }, { ...FACT, pay_date: '25/09/2026' }, { ...FACT, rate_currency: 'aud' }, { ...FACT, employee_id: 'kit' }]) {
      assert.ok(/pay facts/.test(refusal(() => facts.factsOf({ pay_facts: [bad] })) || ''), JSON.stringify(bad));
    }
    assert.ok(/pay facts/.test(refusal(() => facts.factsOf({ pay_facts: 'x' }))));
    assert.deepStrictEqual(facts.factsOf({}), {});
  });
  await it('MUTANT: the flag check is the only thing between a flag-off run and the widened insert', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'pay-run-line-facts.js'), 'utf8');
    assert.ok(/payroll\.suiteOn\(await require\('\.\/policy'\)\.get\(entity\)\)\) return false/.test(src));
  });
  console.log(pass + ' checks, ' + (process.exitCode ? 'FAILED' : 'all passed'));
})();
