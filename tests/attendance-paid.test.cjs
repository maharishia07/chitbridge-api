// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/attendance-shifts
 * OWNER cb-people · RISK money, privacy
 * tests/attendance-paid.test.cjs — S02 (23 Dec 2026): an approved attendance week is paid in ONE posted run. No database, no network: the handle, the flag and the schema probe are spies.
 *  · C2 (cb-critic): pay-run-staff store() runs for EVERY Pay run. With the flag off (or no week named, or b964 not run) it issues EXACTLY the three statements develop issues (advisory lock, overlap read, pay_run_line insert), and attendance-paid adds none and reads no flag when no week is named.
 *  · HAND CASE 10, Kit Lowen: two approved weeks of 38 h = 2,280 minutes each, 4,560 in all; 4,560 x 2,950 minor / 60 = 224,200 minor = 2,242.00 (76 h x 29.50), read through the one rounder.
 *  · THE LINK: flag on and the table there: lock, check, insert, in that order; a taken week refuses 409 ATTENDANCE_WEEK_PAID naming the Monday; fewer links written than weeks named refuses 409 ATTENDANCE_WEEK_NOT_APPROVED.
 *  · THE SQL: the check carries the not-reversed join (the real-database proof is tests/attendance-paid-fresh-db.test.cjs, with a mutant).
 *  · DOOR: the circle's contract still refuses attendance_weeks as a body key, so a client cannot name a week by hand; no circle file mentions the table.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const policy = require('../lib/policy');
const schema = require('../lib/schema');
const MoneyOps = require('../lib/books-money-ops');
const paid = require('../lib/attendance-paid');
const staff = require('../lib/pay-run-staff');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const KIT = '66666666-6666-4666-8666-000000000010';
const W1 = '2026-09-07', W2 = '2026-09-14';
const WEEKS = [{ person_id: KIT, week_start: W1 }, { person_id: KIT, week_start: W2 }];
const EVENT = (more) => Object.assign({ employees: [{ id: 'kit', name: 'Row 1', person: 'Kit Lowen', employee_id: KIT, gross: 2242, withheld: 574, super: 269.04 }], period_from: '2026-09-07', period_to: '2026-09-20', class: 'wages' }, more);

/** a handle that records every statement; `rows` answers the check read, `wrote` the insert's rowCount */
function handle(answers) {
  const seen = [];
  return { seen, query: async (text, params) => {
    seen.push(String(text).replace(/\s+/g, ' ').trim());
    if (/FROM attendance_week w JOIN attendance_week_paid/.test(text)) return { rows: answers.taken ? [{ week_start: answers.taken }] : [] };
    if (/INSERT INTO attendance_week_paid/.test(text)) return { rowCount: answers.wrote === undefined ? params[2].length : answers.wrote, rows: [] };
    if (/FROM pay_run_line l/.test(text)) return { rows: [] };
    return { rowCount: 1, rows: [] };
  } };
}
async function withWorld({ flags, table }, work) {
  const keep = { get: policy.get, hasTable: schema.hasTable };
  const reads = { flags: 0 };
  policy.get = async () => { reads.flags++; return flags; };
  schema.hasTable = async () => table;
  try { return await work(reads); } finally { Object.assign(policy, { get: keep.get }); schema.hasTable = keep.hasTable; }
}
const codeOf = async (work) => { try { await work(); return null; } catch (err) { return err.code; } };

(async () => {
  await it('HAND CASE 10: 2 x 2,280 = 4,560 minutes at 2,950 an hour is 224,200 minor (2,242.00), once rounded', () => {
    assert.strictEqual(2280 + 2280, 4560);
    assert.strictEqual(Number(MoneyOps.ratioMinor(BigInt(2950) * BigInt(4560), 60)), 224200);
  });
  await it('C2 flag off: store issues exactly develop\'s three statements for a run, even when the event names weeks; nothing about a week is asked', async () => {
    await withWorld({ flags: {}, table: true }, async () => {
      const h = handle({});
      await staff.store(h, 'e1', 'x1', EVENT({ attendance_weeks: WEEKS }), 'AUD');
      assert.strictEqual(h.seen.length, 3, h.seen.join('\n'));
      assert.ok(/pg_advisory_xact_lock/.test(h.seen[0]) && /FROM pay_run_line l/.test(h.seen[1]) && /^INSERT INTO pay_run_line/.test(h.seen[2]));
      assert.ok(!h.seen.some((text) => /attendance/.test(text)));
    });
  });
  await it('C2 a run that names no week (every circle Pay run today): three statements, and the shop\'s flag is not even read', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: true }, async (reads) => {
      const h = handle({});
      await staff.store(h, 'e1', 'x1', EVENT(), 'AUD');
      assert.strictEqual(h.seen.length, 3);
      assert.strictEqual(reads.flags, 0);
    });
  });
  await it('C2 flag on but b964 not run: the run still posts (three statements, no refusal)', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: false }, async () => {
      const h = handle({});
      await staff.store(h, 'e1', 'x1', EVENT({ attendance_weeks: WEEKS }), 'AUD');
      assert.strictEqual(h.seen.length, 3);
    });
  });
  await it('a totals-only run (no people) writes nothing, flag or no flag', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: true }, async () => {
      const h = handle({});
      await staff.store(h, 'e1', 'x1', { type: 'pay_run', gross: 2000, withheld: 400, attendance_weeks: WEEKS }, 'AUD');
      assert.strictEqual(h.seen.length, 0);
    });
  });
  await it('flag on and b964 there: lock, check, insert, in that order, after the three of the run', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: true }, async () => {
      const h = handle({});
      await staff.store(h, 'e1', 'x1', EVENT({ attendance_weeks: WEEKS }), 'AUD');
      assert.strictEqual(h.seen.length, 6, h.seen.join('\n'));
      assert.ok(/pg_advisory_xact_lock/.test(h.seen[3]));
      assert.ok(/FROM attendance_week w JOIN attendance_week_paid/.test(h.seen[4]));
      assert.ok(/^INSERT INTO attendance_week_paid/.test(h.seen[5]));
    });
  });
  await it('run B naming a week a standing run holds is refused 409 ATTENDANCE_WEEK_PAID, naming the Monday, before any link is written', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: true }, async () => {
      const h = handle({ taken: W2 });
      const err = await paid.link(h, 'e1', 'x2', { attendance_weeks: [WEEKS[1]] }).then(() => null, (e) => e);
      assert.ok(err && err.code === 'ATTENDANCE_WEEK_PAID' && err.status === 409);
      assert.ok(err.message.indexOf(W2) >= 0 && /Nothing was posted/.test(err.message));
      assert.ok(!h.seen.some((text) => /^INSERT/.test(text)));
    });
  });
  await it('a week no longer approved (fewer links written than named) refuses 409 ATTENDANCE_WEEK_NOT_APPROVED', async () => {
    await withWorld({ flags: { payroll_suite: 'on' }, table: true }, async () => {
      assert.strictEqual(await codeOf(() => paid.link(handle({ wrote: 1 }), 'e1', 'x2', { attendance_weeks: WEEKS })), 'ATTENDANCE_WEEK_NOT_APPROVED');
    });
  });
  await it('the same week named twice in one run is one link, and a malformed pair is ignored', () => {
    assert.deepStrictEqual(paid.pairsOf({ attendance_weeks: [WEEKS[0], WEEKS[0], { person_id: KIT }, null, WEEKS[1]] }), WEEKS);
    assert.deepStrictEqual(paid.pairsOf({}), []);
  });
  await it('the check ignores a link whose run was reversed (the not-reversed join), and the register codes exist', () => {
    const src = fs.readFileSync(path.join(API, 'lib', 'attendance-paid.js'), 'utf8');
    assert.ok(/NOT EXISTS \(SELECT 1 FROM journal_entry r WHERE r\.entity_id = p\.entity_id AND r\.reverses_entry_id = p\.entry_id\)/.test(src));
    const codes = require('../docs/error-codes.json').codes;
    for (const code of ['ATTENDANCE_WEEK_PAID', 'ATTENDANCE_WEEK_NOT_APPROVED']) assert.ok(codes.some((row) => row.code === code && row.status === '409' && row.shopkeeper !== 'PENDING'), code);
  });
  await it('DOOR: attendance_weeks is not a key of the circle\'s events contract, and no circle file mentions the table', () => {
    const contract = fs.readFileSync(path.join(API, 'lib', 'books-contract.js'), 'utf8');
    assert.ok(!/attendance_weeks/.test(contract));
    for (const file of ['lib/books.js', 'lib/books-pay-run.js', 'lib/books-staff-payment.js', 'lib/books-contract.js']) assert.ok(!/attendance_week_paid|attendance-paid/.test(fs.readFileSync(path.join(API, file), 'utf8')), file);
  });
  console.log(pass + ' passed');
})();
