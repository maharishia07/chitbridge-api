// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/attendance-shifts
 * OWNER cb-people · RISK privacy
 * tests/attendance.test.cjs — hours worked (b961): the pure rules, the store against an in-memory stand-in for the database, the route's seat rules, the migrations' grants.
 *  · MINUTES: typed hours become whole minutes ("7.5" is 450, "7.25" is 435); "7.333", "7.33" and text are refused; no float.
 *  · SHIFTS: times or hours, never both and never neither; a finish before the start, a break as long as the shift, a day passing 24 hours, two overlapping shifts are each refused.
 *  · WEEKS: an unapproved/empty week cannot be approved; overtime is TYPED by the approver, needs a note, and cannot pass the worked total; an approved week refuses record and cancel until reopened with a note; a casual with no agreed ordinary hours has all minutes ordinary.
 *  · ACCESS: person A cannot name, cancel or read person B (ATT_SEAT / not found); the gate seat can; approve and reopen sit behind the one seat check.
 *  · MIGRATIONS: RLS forced, no DELETE, no table-wide UPDATE, a one-way trigger.
 *  · MUTANT: with the clash check removed the overlap case fails; with the sealed-week check removed the approved-week case fails.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

const world = { client: null };
const dbFile = require.resolve('../db');
const stub = { query: async () => { throw new Error('no database'); }, queryAs: async () => { throw new Error('no database'); }, queryFor: async () => { throw new Error('no database'); }, withTransaction: async () => { throw new Error('no database'); }, readBatch: async () => { throw new Error('no database'); }, withEntity: async (entity, fn) => fn(world.client) };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: stub };
const schema = require('../lib/schema');
schema.hasTables = async () => ({ attendance_shift: true, attendance_week: true });
schema.hasColumns = async () => ({});
const att = require('../lib/attendance');
const store = require('../lib/attendance-store');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const A = '66666666-6666-4666-8666-00000000000a';
const B = '66666666-6666-4666-8666-00000000000b';
const MONDAY = '2026-12-14';

/** an in-memory shop: the people it knows, the shifts and the weeks; answers the statements lib/attendance-store.js sends, by their text */
function shop(people) {
  const shifts = [], weeks = [];
  let n = 0;
  const live = (rows) => rows.filter((row) => !row.voided_at && !row.reversed_at);
  const client = { shifts, weeks, async query(text, params) {
    if (/FROM identities e JOIN/.test(text)) return { rows: people.includes(params[1][0]) ? [{ identity_id: params[1][0] }] : [] };
    if (/FROM attendance_week WHERE entity_id = \$1 AND person_id = \$2 AND week_start = \$3 AND reversed_at IS NULL/.test(text)) return { rows: live(weeks).filter((w) => w.person_id === params[1] && w.week_start === params[2]) };
    if (/SELECT start_min, finish_min, minutes FROM attendance_shift/.test(text)) return { rows: live(shifts).filter((s) => s.person_id === params[1] && s.work_date === params[2]) };
    if (/INSERT INTO attendance_shift/.test(text)) { const row = { id: 's' + (++n), person_id: params[1], work_date: params[2], start_min: params[3], finish_min: params[4], break_min: params[5], minutes: params[6], note: params[7] }; shifts.push(row); return { rows: [row] }; }
    if (/FROM attendance_shift WHERE entity_id = \$1 AND id = \$2/.test(text)) return { rows: live(shifts).filter((s) => s.id === params[1]) };
    if (/UPDATE attendance_shift SET voided_at/.test(text)) { shifts.find((s) => s.id === params[1]).voided_at = 'now'; return { rows: [] }; }
    if (/COALESCE\(SUM\(minutes\)/.test(text)) { const from = params[2], to = new Date(Date.parse(from) + 6 * 864e5).toISOString().slice(0, 10); return { rows: [{ worked: live(shifts).filter((s) => s.person_id === params[1] && s.work_date >= from && s.work_date <= to).reduce((sum, s) => sum + s.minutes, 0) }] }; }
    if (/INSERT INTO attendance_week/.test(text)) { const row = { id: 'w' + (++n), person_id: params[1], week_start: params[2], worked_minutes: params[3], overtime_minutes: params[4], overtime_note: params[5], self_approved: params[8], approved_by: params[9] }; weeks.push(row); return { rows: [row] }; }
    if (/UPDATE attendance_week SET reversed_at/.test(text)) { const w = live(weeks).find((x) => x.person_id === params[1] && x.week_start === params[2]); if (w) { w.reversed_at = 'now'; w.reverse_note = params[4]; } return { rowCount: w ? 1 : 0, rows: [] }; }
    throw new Error('unexpected statement: ' + text.slice(0, 60));
  } };
  world.client = client;
  return client;
}
const timed = (day, start, finish, rest) => att.shiftOf({ work_date: day, start, finish, break_minutes: rest || 0 }).value;
const typed = (day, hours) => att.shiftOf({ work_date: day, hours }).value;
const codeOf = (out) => (out.refused ? out.refused.code : out.known === false ? 'UNKNOWN' : null);

(async () => {
  await it('typed hours are whole minutes: 7.5 = 450, 7.25 = 435, 0.1 = 6; 7.333, 7.33, text, 25 are refused', () => {
    assert.strictEqual(att.minutesOfHours('7.5'), 450);
    assert.strictEqual(att.minutesOfHours('7.25'), 435);
    assert.strictEqual(att.minutesOfHours('8'), 480);
    assert.strictEqual(att.minutesOfHours('0.1'), 6);
    ['7.333', '7.33', 'abc', '', '1e2', '-1', undefined].forEach((bad) => assert.strictEqual(att.minutesOfHours(bad), null, String(bad)));
    assert.ok(att.shiftOf({ work_date: MONDAY, hours: '24.5' }).refuse && att.shiftOf({ work_date: MONDAY, hours: '0' }).refuse);
  });
  await it('a shift is times OR hours: both, neither, a finish before the start, a break as long as the shift, a bad day, a stray key are refused', () => {
    const bad = [{ work_date: MONDAY }, { work_date: MONDAY, start: '09:00', finish: '17:00', hours: '8' }, { work_date: MONDAY, start: '17:00', finish: '09:00' }, { work_date: MONDAY, start: '09:00', finish: '10:00', break_minutes: 60 }, { work_date: '2026-13-40', hours: '8' }, { work_date: MONDAY, hours: '8', rate_minor: 5 }, { work_date: MONDAY, hours: '8', break_minutes: 30 }, { work_date: MONDAY, start: '25:00', finish: '26:00' }];
    bad.forEach((body) => assert.ok(att.shiftOf(body).refuse, JSON.stringify(body)));
    assert.ok(att.shiftOf({ work_date: '2026-02-30', hours: '8' }).refuse, 'a day that does not exist'); assert.ok(!att.shiftOf({ work_date: '2028-02-29', hours: '8' }).refuse, 'a leap day does');
    assert.deepStrictEqual(timed(MONDAY, '09:00', '17:30', 30), { person_id: undefined, work_date: MONDAY, start_min: 540, finish_min: 1050, break_min: 30, minutes: 480, note: null });
    assert.strictEqual(typed(MONDAY, '7.5').minutes, 450);
  });
  await it('the week starts on a Monday: Sunday 20 Dec 2026 belongs to the week of 14 Dec', () => {
    assert.strictEqual(att.weekStartOf('2026-12-20'), '2026-12-14');
    assert.strictEqual(att.weekStartOf('2026-12-14'), '2026-12-14');
    assert.ok(att.isMonday('2026-12-14') && !att.isMonday('2026-12-15'));
  });
  await it('approval: overtime is typed, needs a note, whole minutes, a Monday; a stray key is refused', () => {
    assert.strictEqual(att.approvalOf({ person_id: A, week_start: MONDAY }).value.overtime_minutes, 0);
    assert.ok(att.approvalOf({ person_id: A, week_start: MONDAY, overtime_minutes: 60 }).refuse, 'overtime without a note');
    assert.strictEqual(att.approvalOf({ person_id: A, week_start: MONDAY, overtime_minutes: 60, overtime_note: 'Stocktake' }).value.overtime_minutes, 60);
    [{ week_start: MONDAY }, { person_id: A, week_start: '2026-12-15' }, { person_id: A, week_start: MONDAY, overtime_minutes: 1.5 }, { person_id: A, week_start: MONDAY, overtime_minutes: -1 }, { person_id: A, week_start: MONDAY, derive: true }].forEach((body) => assert.ok(att.approvalOf(body).refuse, JSON.stringify(body)));
  });
  await it('ACCESS: a plain seat names only itself (A asking for B is ATT_SEAT); the gate seat may; a bad id is not found', () => {
    assert.strictEqual(att.whoseOf(A, undefined, false).id, A);
    assert.strictEqual(att.whoseOf(A, A.toUpperCase(), false).id, A);
    assert.strictEqual(att.whoseOf(A, B, false).refuse.code, 'ATT_SEAT');
    assert.strictEqual(att.whoseOf(A, B, true).id, B);
    assert.strictEqual(att.whoseOf(A, 'not-an-id', true).refuse.status, 404);
  });

  await it('RECORD: an overlap is refused, a touching shift is fine, a day past 24 hours is refused, hours beside times count toward the day', async () => {
    shop([A]);
    assert.ok((await store.record('e1', A, A, timed(MONDAY, '09:00', '12:00'))).shift);
    assert.strictEqual(codeOf(await store.record('e1', A, A, timed(MONDAY, '11:00', '13:00'))), 'ATT_SHIFT_OVERLAP');
    assert.ok((await store.record('e1', A, A, timed(MONDAY, '12:00', '13:00'))).shift, 'touching, not overlapping');
    assert.strictEqual(codeOf(await store.record('e1', A, A, typed(MONDAY, '21'))), 'ATT_DAY_TOO_LONG');
    assert.ok((await store.record('e1', A, A, typed(MONDAY, '1'))).shift);
  });
  await it('RECORD: a person who is not the shop\'s is unknown and nothing is written', async () => {
    const client = shop([A]);
    assert.strictEqual(codeOf(await store.record('e1', A, B, typed(MONDAY, '8'))), 'UNKNOWN');
    assert.strictEqual(client.shifts.length, 0);
  });
  await it('APPROVE: an empty week is refused; the live shifts are summed in whole minutes; twice is refused; overtime past the total is refused', async () => {
    const client = shop([A]);
    assert.strictEqual(codeOf(await store.approve('e1', 'boss', { person_id: A, week_start: MONDAY, overtime_minutes: 0, overtime_note: null })), 'ATT_WEEK_EMPTY');
    await store.record('e1', A, A, typed(MONDAY, '7.5'));
    await store.record('e1', A, A, typed('2026-12-16', '8'));
    assert.strictEqual(codeOf(await store.approve('e1', 'boss', { person_id: A, week_start: MONDAY, overtime_minutes: 1000, overtime_note: 'x' })), 'ATT_OVERTIME_OVER');
    const done = await store.approve('e1', 'boss', { person_id: A, week_start: MONDAY, overtime_minutes: 30, overtime_note: 'Stocktake' });
    assert.strictEqual(done.week.worked_minutes, 930);
    assert.strictEqual(done.week.overtime_minutes, 30);
    assert.strictEqual(done.week.self_approved, false);
    assert.strictEqual(codeOf(await store.approve('e1', 'boss', { person_id: A, week_start: MONDAY, overtime_minutes: 0, overtime_note: null })), 'ATT_WEEK_ALREADY');
    assert.strictEqual(client.weeks.length, 1);
  });
  await it('A CASUAL with no agreed ordinary hours: every approved minute is ordinary, nothing is overtime unless the approver types it', async () => {
    shop([A]);
    await store.record('e1', A, A, typed(MONDAY, '6'));
    const done = await store.approve('e1', A, { person_id: A, week_start: MONDAY, overtime_minutes: 0, overtime_note: null });
    assert.strictEqual(done.week.worked_minutes - done.week.overtime_minutes, 360);
    assert.strictEqual(done.week.self_approved, true, 'an owner approving their own week is flagged, not blocked');
  });
  await it('AN APPROVED WEEK is sealed: record and cancel are refused until it is reopened; reopen needs the week approved; then it works again', async () => {
    const client = shop([A]);
    const first = (await store.record('e1', A, A, typed(MONDAY, '8'))).shift;
    await store.approve('e1', 'boss', { person_id: A, week_start: MONDAY, overtime_minutes: 0, overtime_note: null });
    assert.strictEqual(codeOf(await store.record('e1', A, A, typed('2026-12-15', '8'))), 'ATT_WEEK_APPROVED');
    assert.strictEqual(codeOf(await store.cancel('e1', A, first.id, 'wrong day', A)), 'ATT_WEEK_APPROVED');
    assert.strictEqual(codeOf(await store.reopen('e1', 'boss', A, '2026-12-21', 'x')), 'ATT_WEEK_NOT_APPROVED');
    assert.strictEqual((await store.reopen('e1', 'boss', A, MONDAY, 'A shift was missed')).reopened, true);
    assert.strictEqual(client.weeks[0].reverse_note, 'A shift was missed');
    assert.ok((await store.record('e1', A, A, typed('2026-12-15', '8'))).shift);
    assert.ok((await store.cancel('e1', A, first.id, 'wrong day', A)).cancelled);
  });
  await it('ACCESS in the store: person A cannot cancel person B\'s shift (answers like an unknown one); the gate seat (selfId null) can', async () => {
    const client = shop([A, B]);
    const theirs = (await store.record('e1', 'boss', B, typed(MONDAY, '8'))).shift;
    assert.strictEqual(codeOf(await store.cancel('e1', A, theirs.id, 'not mine', A)), 'UNKNOWN');
    assert.ok(!client.shifts[0].voided_at);
    assert.ok((await store.cancel('e1', 'boss', theirs.id, 'wrong person', null)).cancelled);
  });

  await it('ROUTE: approve and reopen sit behind the one seat check; record and week use whoseOf; cancel takes the self rule; no DELETE route exists', () => {
    const src = fs.readFileSync(path.join(API, 'routes', 'people-attendance.js'), 'utf8');
    ['approve', 'reopen'].forEach((name) => assert.ok(new RegExp('async function ' + name + 'Work\\(req\\) \\{\\s+const seat = seatFault\\(req\\)').test(src), name));
    assert.ok(/function shiftFor[\s\S]*?whoseOf\(req/.test(src) && /async function weekWork[\s\S]*?whoseOf\(req/.test(src) && /mayAct\(req\) \? null : selfOf\(req\)/.test(src));
    assert.ok(!/router\.delete\(/.test(src));
    assert.ok(/app\.use\('\/api\/people\/attendance'[^\n]*app\.use\('\/api\/people'/.test(fs.readFileSync(path.join(API, 'server.js'), 'utf8')), 'mounted before /api/people');
  });
  await it('MIGRATIONS: RLS forced with a WITH CHECK, no DELETE, no table-wide UPDATE, a one-way trigger, no money-named column, a Monday check', () => {
    const sql = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
    const a = sql('b961_attendance_hours.sql'), b = sql('b962_employee_facts.sql');
    for (const table of ['attendance_shift', 'attendance_week']) {
      assert.ok(new RegExp('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY').test(a) && new RegExp('ALTER TABLE ' + table + ' FORCE').test(a), table + ' RLS');
      assert.ok(new RegExp('REVOKE UPDATE, DELETE ON ' + table + ' FROM cb_app').test(a), table + ' no table-wide UPDATE');
      assert.ok(new RegExp('CREATE TRIGGER ' + table + '_guard BEFORE UPDATE').test(a), table + ' trigger');
    }
    assert.ok(/GRANT UPDATE \(voided_at, voided_by, void_note\)/.test(a) && /GRANT UPDATE \(reversed_at, reversed_by, reverse_note\)/.test(a));
    assert.ok(!/GRANT[^;]*DELETE/.test(a) && /ISODOW/.test(a) && !/_minor/.test(a) && !/(float|real|double|numeric)/i.test(a), 'whole minutes only');
    assert.ok(/ALTER TABLE employee_pay_change FORCE/.test(b) && /REVOKE UPDATE, DELETE ON employee_pay_change FROM cb_app/.test(b) && /casual' AND hours_basis = 'full_time/.test(b));
  });
  console.log(pass + ' passed');
})();
