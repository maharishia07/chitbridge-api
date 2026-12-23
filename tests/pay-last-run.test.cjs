// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, privacy
 * tests/pay-last-run.test.cjs — S04 variance (23 Dec 2026): lib/pay-last-run.js, no DB. The statement is proven on a real database by tests/pay-run-post.realstack.cjs (PR-05 and PR-06, hand figures).
 *  · HAND: Kit 2,280.00 this run against the last 2,242.00 is +38.00 gross (3,800 minor) and net +X by the books' one subtraction; Jun the same pay is 0 change; a person with no earlier line carries neither last nor change.
 *  · REFUSED LINE: a refused line carries no change; ANOTHER currency in the last line carries no change (never a cross-currency difference); the figures of the line itself are never touched.
 *  · THE STATEMENT: newest posted line before the pay date, a reversed run left out, one row per person (DISTINCT ON), no ids no read.
 *  · NOT THE BASIS: the decorated lines add only last and change; lib/pay-run-basis.js over them gives the same stamp as over the bare lines.
 *  · MUTANT: with the not-reversed clause removed the guard on the statement fails.
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const asked = [];
const reads = { rows: [] };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: async () => ({ rows: [] }), readBatch: async (entity, identity, statements) => { asked.push(statements); return [{ rows: reads.rows }]; }, withEntity: async () => { throw new Error('no'); }, withTransaction: async () => { throw new Error('no'); }, queryAs: async () => ({ rows: [] }), queryFor: async () => ({ rows: [] }) } };
const schema = require('../lib/schema');
let tableThere = true;
schema.hasTable = async () => tableThere;
const last = require('../lib/pay-last-run');
const { basisOf } = require('../lib/pay-run-basis');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const KIT = '22222222-2222-4222-8222-222222222222', JUN = '11111111-1111-4111-8111-111111111111', NEW = '33333333-3333-4333-8333-333333333333';
const line = (id, gross, net) => ({ person_id: id, gross_minor: gross, withheld_minor: 0, super_minor: 0, net_minor: net });
const row = (id, gross, net, currency) => ({ person: id, pay_date: '2026-09-25', currency: currency || 'AUD', gross_minor: String(gross), net_minor: String(net) });

(async () => {
  await it('HAND: Kit +38.00 gross, Jun no change, a new person neither last nor change; the figures are untouched', async () => {
    reads.rows = [row(KIT, 224200, 166800), row(JUN, 326923, 258723)];
    const previous = await last.read('e1', 'i1', [KIT, JUN, NEW], '2026-10-09');
    const lines = [line(KIT, 228000, 170600), line(JUN, 326923, 258723), line(NEW, 100000, 80000)];
    const out = last.decorate(lines, previous, () => 'AUD');
    assert.deepStrictEqual(out[0].change, { gross_minor: 3800, net_minor: 3800 });
    assert.deepStrictEqual(out[0].last, { pay_date: '2026-09-25', currency: 'AUD', gross_minor: 224200, net_minor: 166800 });
    assert.deepStrictEqual(out[1].change, { gross_minor: 0, net_minor: 0 });
    assert.ok(out[2].last === undefined && out[2].change === undefined, 'a first run says nothing');
    assert.strictEqual(out[0].gross_minor, 228000, 'the line figures are never touched');
    assert.deepStrictEqual(asked[0][0].params, ['e1', [KIT, JUN, NEW], '2026-10-09']);
  });
  await it('REFUSED and ANOTHER currency: no change, never a cross-currency difference', async () => {
    const previous = new Map([[KIT, { pay_date: '2026-09-25', currency: 'AUD', gross_minor: 224200, net_minor: 166800 }], [JUN, { pay_date: '2026-09-25', currency: 'NZD', gross_minor: 1, net_minor: 1 }]]);
    const out = last.decorate([{ person_id: KIT, refused: { code: 'PAY_CALC_NO_PAY', reason: 'x' } }, line(JUN, 100, 100)], previous, () => 'AUD');
    assert.ok(out[0].last && out[0].change === undefined, 'a refused line keeps the last, shows no change');
    assert.ok(out[1].last && out[1].change === undefined, 'another currency: no change');
  });
  await it('FAIL CLOSED: before b935 (no table) there is no read and no variance', async () => {
    tableThere = false; asked.length = 0;
    assert.strictEqual((await last.read('e1', 'i1', [KIT], '2026-10-09')).size, 0);
    assert.strictEqual(asked.length, 0);
    tableThere = true;
  });
  await it('NO IDS, NO READ', async () => {
    asked.length = 0;
    assert.strictEqual((await last.read('e1', 'i1', [], '2026-10-09')).size, 0);
    assert.strictEqual(asked.length, 0);
  });
  await it('NOT THE BASIS: the stamp over the decorated lines is the stamp over the bare lines', () => {
    const bare = [line(KIT, 228000, 170600)];
    const decorated = last.decorate(bare, new Map([[KIT, { pay_date: '2026-09-25', currency: 'AUD', gross_minor: 224200, net_minor: 166800 }]]), () => 'AUD');
    assert.strictEqual(basisOf('2026-10-09', false, decorated), basisOf('2026-10-09', false, bare));
  });
  await it('THE STATEMENT: before the pay date, newest per person, a reversed run left out', () => {
    assert.ok(/h\.posting_date < \$3::date/.test(last.SQL) && /DISTINCT ON \(l\.employee_id\)/.test(last.SQL) && /ORDER BY l\.employee_id, h\.posting_date DESC/.test(last.SQL));
    assert.ok(/NOT EXISTS \(SELECT 1 FROM journal_entry r WHERE r\.entity_id = l\.entity_id AND r\.reverses_entry_id = l\.entry_id\)/.test(last.SQL));
    const without = last.SQL.replace(/AND NOT EXISTS[\s\S]*?\n ORDER BY/, '\n ORDER BY');
    assert.ok(!/reverses_entry_id/.test(without), 'MUTANT: dropping the clause is what the check above would catch');
  });
  console.log(pass + ' checks, ' + (process.exitCode ? 'FAILED' : 'all passed'));
})();
