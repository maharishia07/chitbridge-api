#!/usr/bin/env node
// @type: contract
/**
 * api-problem-small.test.cjs — API-4 sweep for two small routers that had none: every answer of routes/adopt.js (2 routes), routes/people.js and the hours-worked routes of routes/people-attendance.js (5 routes).
 *
 * OWNS      the proof that each refusal of the adoption doors and the people list is a Problem body AND keeps the keys it answered before (docs/contracts/api-legacy.json, frozen
 *           at this sweep's first run: Lane B2, 4 Nov 2026), that no answer says a failure's cause, this file's rows of docs/contracts/api-error-tests.json (the statuses each
 *           route is tested for, which the register's error_tests column reads), and that no answer is outside the statuses the contracts declare
 *           (lib/adopt-contract.js · lib/people-contract.js). The handler-made refusals the generic worlds cannot reach are the named extras below.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real route files over a stand-in db and auth (tests/lib/problem-world.cjs).
 * FLOW      route list (read from each router) x world (signed out, staff, a bad id, a failing db, nothing found) + the named extras → real route → body →
 *           Problem fields present · frozen legacy keys equal · no leak on a 5xx · statuses tested → manifest
 * CARD      06-catalogue-pim/adopt-a-supplier-s-delivery-into-my-catalogue
 *
 *   node tests/api-problem-small.test.cjs                    check
 *   node tests/api-problem-small.test.cjs --write            rewrite this file's rows of docs/contracts/api-error-tests.json
 *   node tests/api-problem-small.test.cjs --capture F        record each answer to file F
 *   node tests/api-problem-small.test.cjs --freeze F         merge a capture F into docs/contracts/api-legacy.json (the frozen answers)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { harness, STAFF, SECRET_SQL, sameValue } = require('./lib/problem-world.cjs');
const allowlistWorld = require('./lib/allowlist-world.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const MOUNTS = [
  { mount: '/api/adopt', file: 'routes/adopt.js', contract: 'lib/adopt-contract.js' },
  { mount: '/api/people/attendance', file: 'routes/people-attendance.js', contract: 'lib/attendance-contract.js' }, /* before /api/people, as server.js mounts it */
  { mount: '/api/people', file: 'routes/people.js', contract: 'lib/people-contract.js' }
];
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const CALC_ROUTE = 'POST /api/people/pay-calc';
const proves = (route) => route === CALC_ROUTE || route.includes('/api/people/attendance/'); /* the routes whose output_allowlist this test proves from its own live answers */ /* the one route here whose 200 sits behind a flag: the generator's stand-in world has the door off, so its 200 is proved from the scenes below */
const TESTED_FILE = path.join(HERE, 'docs', 'contracts', 'api-error-tests.json');
const REGISTER_FILE = path.join(HERE, 'docs', 'error-codes.json');
const CHIT = '33333333-3333-4333-8333-333333333333';
const lab = harness({
  here: HERE,
  mounts: MOUNTS.map((one) => one.mount),
  routeFiles: Object.fromEntries(MOUNTS.map((one) => [one.mount, one.file])),
  legacyFile: path.join(HERE, 'docs', 'contracts', 'api-legacy.json'),
  before: (scenario) => {
    require('../lib/country-setup')._reset(); /* the books gate's country answer is kept a minute: each scenario asks again */
    require('../lib/schema')._reset(); /* the table probe is cached (a no for a minute): each scenario starts with it empty, as a fresh process */
    require('../data/pay-door-register.json').packs.AU['1.0.17'] = scenario.live ? 'live' : 'draft'; /* PPL-61: the pack's register row is live for the scenarios that say so, in this process only; the file is never written */
  },
  inherited: (scenario, answer) => answer.status === 401 && scenario.id === 'signed-out',
  notFrozen: (one, scenario) => (one.status === 401 && scenario === 'signed-out') || scenario === 'pay-items-bad-query' /* a refusal the ?with= argument added: nothing answered it before */
});
const { check } = lab;
const WORLDS = [
  { id: 'signed-out', setup: { realAuth: true } },
  { id: 'staff-asks', setup: { who: STAFF } },
  { id: 'bad-id', setup: {}, badId: true },
  { id: 'db-fails', setup: { db: 'fail' } },
  { id: 'nothing-found', setup: {} }
];
const X = (id, route, status, extra) => Object.assign({ id, route, expect: status, setup: {} }, extra);
const PERSON = (n, more) => Object.assign({ identity_id: '66666666-6666-4666-8666-' + String(n).padStart(12, '0'), display_name: 'Person ' + n, actor_key: 'p' + n, user_id: null, actor_role: 'Counter', phone: '98765', hat: null, break_status: null, can_see_costs: false, current_task_count: 2, last_active_at: '2026-11-01T10:00:00.000Z', delegate_actor_id: null, access_level: 'editor', whole_entity: false, email: 'p' + n + '@example.com', has_email: true, entity_handle: 'shop', entity_country: 'IN', code_at: '2026-10-30T10:00:00.000Z', code_by: 'Owner', code_channel: 'email' }, more);
/** the shop's people as the one read answers them: one on, one away with a cover, one switched off, one with no e-mail (the success shapes of GET /api/people, recorded for its answer allow-list) */
const PEOPLE_ROWS = (sql) => (/FROM identities e/.test(sql) ? { rows: [PERSON(1), PERSON(2, { break_status: 'leave', delegate_actor_id: '66666666-6666-4666-8666-000000000001', email: null, has_email: false, code_at: null }), PERSON(3, { break_status: 'deactivated' })], rowCount: 3 } : null);
/** more people than one page holds (the pager's cap is 200), so the answer says it was cut */
const MANY_PEOPLE = (sql) => (/FROM identities e/.test(sql) ? { rows: Array.from({ length: 205 }, (one, at) => PERSON(at + 1)), rowCount: 205 } : null);
/** a delivery this shop holds: two lines of a medicine trade (so one is offered, one has no name of its own to give) */
const DELIVERY = (sql) =>
  /FROM chit_header h/.test(sql)
    ? { rows: [{ chit_id: CHIT, purpose: 'delivery', business_json: { source: { name: 'Acme Pharma', sectors: ['pharma'] }, party: { name: 'Acme Pharma' } }, created_at: '2026-11-01T10:00:00.000Z', sender_entity_id: null, line_items: [{ particulars: 'Paracetamol 500 strip', unit: 'strip', qty: 10, rate: 12 }, { particulars: 'Tea 250g', unit: 'pack', qty: 3, rate: 90 }] }], rowCount: 1 }
    : /^s*INSERT INTO catalogue_items/.test(sql)
      ? { rows: [{ item_id: '77777777-7777-4777-8777-777777777777' }], rowCount: 1 }
      : null;
const ACCEPT = { accept: [{ line: 0, name: 'Tea 250g', sku: 'TEA-250' }] };
/** PPL-51 pay routes over the stand-in: both tables there, the person this shop's, a pay row with a sealed bank (the vault key is a test one) */
process.env.VAULT_ENC_KEY = process.env.VAULT_ENC_KEY || Buffer.alloc(32, 7).toString('base64');
const PAY_PERSON = '66666666-6666-4666-8666-000000000009';
const PAY_URL = '/api/people/' + PAY_PERSON + '/pay';
const PAY_TABLES = { rows: [{ table_name: 'employee_pay' }, { table_name: 'pay_item' }], rowCount: 2 };
const payRow = (more) => Object.assign({ person_id: PAY_PERSON, pay_basis: 'salary', rate_minor: '7800000', rate_currency: 'AUD', frequency: 'fortnightly', start_date: '2026-07-01', end_date: null, bank_enc: require('../lib/pay-details').sealBank({ routing: '062000', account: '40817654' }), fund_name: 'Example Super Fund', fund_ref: '123456782', pack_json: { tax_free_threshold: true, scale: '2' }, updated_at: '2026-12-01T10:00:00.000Z' }, more);
const payRows = (more) => (sql) =>
  /information_schema\.tables/.test(sql) ? PAY_TABLES
    : /JOIN identities i/.test(sql) ? { rows: [{ identity_id: PAY_PERSON, country: 'AU' }], rowCount: 1 }
      : /employee_pay/.test(sql) ? { rows: [payRow(more)], rowCount: 1 }
        : /pay_item/.test(sql) ? { rows: [{ item_key: 'overtime', label: 'Penalty rates', enabled: false }], rowCount: 1 }
          : null;
const PAY_ROWS = payRows();
const PAY_ENDED = payRows({ end_date: '2027-06-30' }); /* a fixed-term pay row: the end date is a day as text, as the database gives it */
const PAY_NO_PERSON = (sql) => (/JOIN identities i/.test(sql) ? { rows: [], rowCount: 0 } : PAY_ROWS(sql));
const PAY_FIRST_SAVE = (sql) => (/employee_pay/.test(sql) && !/INSERT/.test(sql) ? { rows: [], rowCount: 0 } : PAY_ROWS(sql));
const PAY_FAILS = (sql) => {
  if (/information_schema\.tables/.test(sql)) return PAY_TABLES;
  throw new Error(SECRET_SQL);
};
/** PPL-61 part 2, POST /api/people/pay-calc over the stand-in: the shop's flags, its books setting (AU, pack 1.0.17), the people proved and their pay rows. `live` puts the pack's register row live for that one scenario only (the `before` below restores it) */
const CALC_URL = '/api/people/pay-calc';
const CALC_LINE = { person_id: PAY_PERSON };
const calcBody = (more) => Object.assign({ pay_date: '2026-07-17', extra_pay_period: false, lines: [CALC_LINE] }, more);
const CALC_FLAGS_ON = { pay_calc_door: 'on', whm_employer_registered: 'on' };
const SUITE_ON = Object.assign({ payroll_suite: 'on' }, CALC_FLAGS_ON);
const YTD_URL = '/api/people/payroll/ytd', RUN_URL = '/api/people/pay-run';
const CALENDAR_URL = '/api/people/payroll/calendar';
const runBody = (more) => calcBody(Object.assign({ period_from: '2026-07-04', period_to: '2026-07-17', basis: 'a'.repeat(32) }, more));
const CALC_BOOKS = { entity_id: '66666666-6666-4666-8666-000000000001', enabled: true, walkin_grain: null, fy_start_month: 7, functional_currency: 'AUD', country: 'AU', pack_version: '1.0.17', pack_history: null, enabled_at: '2026-07-01T00:00:00.000Z', live_from: null, moved_in_until: null, last_check: null, timezone: 'Australia/Sydney' };
const CALC_PAY = { person_id: PAY_PERSON, pay_basis: 'salary', rate_minor: '8500000', frequency: 'fortnightly', start_date: '2026-01-01', pack_json: { tax_free_threshold: true, tfn_declaration_held: true, scale: '2', student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false } };
const rowsOf = (rows) => ({ rows, rowCount: rows.length });
const calcRows = (world) => (sql) =>
  /information_schema\.tables/.test(sql) ? PAY_TABLES
    : /FROM identities WHERE identity_id/.test(sql) ? rowsOf([{ country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: world.flags || {} }]) /* the country gate's read (it also carries the flags) */
  : /policy_flags/.test(sql) ? rowsOf([{ policy_flags: world.flags || {} }])
      : /FROM books_setting/.test(sql) ? rowsOf(world.books === false ? [] : [CALC_BOOKS])
        : /JOIN identities i/.test(sql) ? rowsOf(world.people === false ? [] : [{ identity_id: PAY_PERSON }])
          : /FROM employee_pay/.test(sql) ? rowsOf(world.pay === false ? [] : [CALC_PAY])
            : null;
const calc = (world, more) => Object.assign({ setup: { sqlRows: calcRows(world || {}) }, url: CALC_URL, body: calcBody() }, more);
const CALC_MANY = { lines: Array.from({ length: 201 }, (one, at) => ({ person_id: '66666666-6666-4666-8666-' + String(at + 1000).padStart(12, '0') })) };
/** hours worked (b961) over the stand-in: both tables there and the person the shop's unless the world says otherwise; the rows are the columns lib/attendance-store.js selects, timed and typed */
const AT = '/api/people/attendance';
const AT_SHIFT = '66666666-6666-4666-8666-0000000000a1';
const AT_OWNER = '66666666-6666-4666-8666-000000000001';
const shiftRow = (more) => Object.assign({ id: AT_SHIFT, person_id: PAY_PERSON, work_date: '2026-12-15', start_min: 540, finish_min: 1050, break_min: 30, minutes: 480, note: null, recorded_by: AT_OWNER, recorded_at: '2026-12-15T10:00:00.000Z' }, more);
const typedRow = () => shiftRow({ id: '66666666-6666-4666-8666-0000000000a2', work_date: '2026-12-16', start_min: null, finish_min: null, break_min: 0, minutes: 450, note: 'Stocktake' });
const weekRow = (more) => Object.assign({ id: '66666666-6666-4666-8666-0000000000a3', person_id: PAY_PERSON, week_start: '2026-12-14', worked_minutes: 930, overtime_minutes: 60, overtime_note: 'Stocktake', engagement: 'casual', ordinary_week_minutes: 2280, self_approved: false, approved_by: AT_OWNER, approved_at: '2026-12-21T09:00:00.000Z' }, more);
const attRows = (world) => (sql) => {
  if (/information_schema\.tables/.test(sql)) return rowsOf(world.tables === false ? [] : [{ table_name: 'attendance_shift' }, { table_name: 'attendance_week' }]);
  if (/information_schema\.columns/.test(sql)) return rowsOf(world.facts ? [{ column_name: 'engagement' }, { column_name: 'ordinary_week_minutes' }] : []);
  if (world.fails) throw new Error(SECRET_SQL);
  if (/JOIN identities i/.test(sql)) return rowsOf(world.person === false ? [] : [{ identity_id: PAY_PERSON, country: 'AU', currency_code: 'AUD' }]);
  if (/INSERT INTO attendance_shift/.test(sql)) return rowsOf([world.typed ? typedRow() : shiftRow()]);
  if (/INSERT INTO attendance_week/.test(sql)) return rowsOf([weekRow(world.facts ? {} : { engagement: null, ordinary_week_minutes: null })]);
  if (/UPDATE attendance_shift/.test(sql)) return { rows: [], rowCount: 1 };
  if (/UPDATE attendance_week/.test(sql)) return { rows: [], rowCount: world.approved === false ? 0 : 1 };
  if (/SUM\(minutes\)/.test(sql)) return rowsOf([{ worked: world.worked === undefined ? 930 : world.worked }]);
  if (/FOR UPDATE/.test(sql)) return rowsOf(world.shift === false ? [] : [shiftRow()]);
  if (/FROM attendance_week/.test(sql)) return rowsOf(world.sealed ? [weekRow()] : []);
  if (/work_date BETWEEN/.test(sql)) return rowsOf([shiftRow(), typedRow()]);
  if (/FROM attendance_shift/.test(sql)) return rowsOf(world.live || []);
  return null;
};
const att = (world, more) => Object.assign({ setup: { sqlRows: attRows(world || {}) } }, more);
const attAs = (world, who, more) => att(world, Object.assign({ setup: { who, sqlRows: attRows(world || {}) } }, more));
const DAY_TIMED = { person_id: PAY_PERSON, work_date: '2026-12-15', start: '09:00', finish: '17:30', break_minutes: 30 };
const DAY_TYPED = { person_id: PAY_PERSON, work_date: '2026-12-16', hours: '7.5', note: 'Stocktake' };
const WEEK_OF = { person_id: PAY_PERSON, week_start: '2026-12-14' };
const WEEK_URL = AT + '/week?week_start=2026-12-14';
/** hours worked: every answer of the five doors (a shift recorded, cancelled, a week read, approved, reopened) and every refusal, over the stand-in */
const ATTENDANCE = [
  X('att-record-timed', 'POST ' + AT + '/record', 201, att({}, { body: DAY_TIMED })),
  X('att-record-typed', 'POST ' + AT + '/record', 201, att({ typed: true }, { body: DAY_TYPED })),
  X('att-record-names-another', 'POST ' + AT + '/record', 403, attAs({}, STAFF, { body: DAY_TYPED })),
  X('att-record-unknown-person', 'POST ' + AT + '/record', 404, att({ person: false }, { body: DAY_TYPED })),
  X('att-record-not-ready', 'POST ' + AT + '/record', 409, att({ tables: false }, { body: DAY_TYPED })),
  X('att-record-week-approved', 'POST ' + AT + '/record', 409, att({ sealed: true }, { body: DAY_TYPED })),
  X('att-record-overlap', 'POST ' + AT + '/record', 409, att({ live: [{ start_min: 600, finish_min: 700, minutes: 100 }] }, { body: DAY_TIMED })),
  X('att-record-both-kinds', 'POST ' + AT + '/record', 400, att({}, { body: Object.assign({ hours: '8' }, DAY_TIMED) })),
  X('att-record-db-fails', 'POST ' + AT + '/record', 500, att({ fails: true }, { body: DAY_TYPED })),
  X('att-cancel-ok', 'POST ' + AT + '/cancel', 200, att({}, { body: { shift_id: AT_SHIFT, note: 'Typed on the wrong day' } })),
  X('att-cancel-no-note', 'POST ' + AT + '/cancel', 400, att({}, { body: { shift_id: AT_SHIFT } })),
  X('att-cancel-unknown-shift', 'POST ' + AT + '/cancel', 404, att({ shift: false }, { body: { shift_id: AT_SHIFT, note: 'Typed on the wrong day' } })),
  X('att-cancel-not-ready', 'POST ' + AT + '/cancel', 409, att({ tables: false }, { body: { shift_id: AT_SHIFT, note: 'Typed on the wrong day' } })),
  X('att-cancel-week-approved', 'POST ' + AT + '/cancel', 409, att({ sealed: true }, { body: { shift_id: AT_SHIFT, note: 'Typed on the wrong day' } })),
  X('att-cancel-db-fails', 'POST ' + AT + '/cancel', 500, att({ fails: true }, { body: { shift_id: AT_SHIFT, note: 'Typed on the wrong day' } })),
  X('att-week-read', 'GET ' + AT + '/week', 200, att({}, { url: WEEK_URL })),
  X('att-week-approved', 'GET ' + AT + '/week', 200, att({ sealed: true }, { url: WEEK_URL + '&person_id=' + PAY_PERSON })),
  X('att-week-not-ready', 'GET ' + AT + '/week', 200, att({ tables: false }, { url: WEEK_URL })),
  X('att-week-names-another', 'GET ' + AT + '/week', 403, attAs({}, STAFF, { url: WEEK_URL + '&person_id=' + PAY_PERSON })),
  X('att-week-unknown-person', 'GET ' + AT + '/week', 404, att({ person: false }, { url: WEEK_URL })),
  X('att-week-bad-day', 'GET ' + AT + '/week', 400, att({}, { url: AT + '/week?week_start=14/12/2026' })),
  X('att-week-db-fails', 'GET ' + AT + '/week', 500, att({ fails: true }, { url: WEEK_URL })),
  X('att-approve-ok', 'POST ' + AT + '/approve', 201, att({ facts: true }, { body: Object.assign({ overtime_minutes: 60, overtime_note: 'Stocktake' }, WEEK_OF) })),
  X('att-approve-no-facts', 'POST ' + AT + '/approve', 201, att({}, { body: WEEK_OF })),
  X('att-approve-unknown-person', 'POST ' + AT + '/approve', 404, att({ person: false }, { body: WEEK_OF })),
  X('att-approve-not-ready', 'POST ' + AT + '/approve', 409, att({ tables: false }, { body: WEEK_OF })),
  X('att-approve-already', 'POST ' + AT + '/approve', 409, att({ sealed: true }, { body: WEEK_OF })),
  X('att-approve-empty-week', 'POST ' + AT + '/approve', 409, att({ worked: 0 }, { body: WEEK_OF })),
  X('att-approve-overtime-over', 'POST ' + AT + '/approve', 409, att({ worked: 30 }, { body: Object.assign({ overtime_minutes: 60, overtime_note: 'Stocktake' }, WEEK_OF) })),
  X('att-approve-sunday', 'POST ' + AT + '/approve', 400, att({}, { body: { person_id: PAY_PERSON, week_start: '2026-12-20' } })),
  X('att-approve-db-fails', 'POST ' + AT + '/approve', 500, att({ fails: true }, { body: WEEK_OF })),
  X('att-reopen-ok', 'POST ' + AT + '/reopen', 200, att({}, { body: Object.assign({ note: 'A shift was missed' }, WEEK_OF) })),
  X('att-reopen-no-note', 'POST ' + AT + '/reopen', 400, att({}, { body: WEEK_OF })),
  X('att-reopen-unknown-person', 'POST ' + AT + '/reopen', 404, att({ person: false }, { body: Object.assign({ note: 'A shift was missed' }, WEEK_OF) })),
  X('att-reopen-not-ready', 'POST ' + AT + '/reopen', 409, att({ tables: false }, { body: Object.assign({ note: 'A shift was missed' }, WEEK_OF) })),
  X('att-reopen-not-approved', 'POST ' + AT + '/reopen', 409, att({ approved: false }, { body: Object.assign({ note: 'A shift was missed' }, WEEK_OF) })),
  X('att-reopen-db-fails', 'POST ' + AT + '/reopen', 500, att({ fails: true }, { body: Object.assign({ note: 'A shift was missed' }, WEEK_OF) }))
];
/** the extras: a refusal inside a handler the generic worlds cannot reach (they send an empty body, which is itself the handler's 400) */
const EXTRAS = [
  X('delivery-unknown', 'POST /api/adopt/:chit_id', 404, { url: '/api/adopt/' + CHIT, body: ACCEPT }),
  X('db-fails-with-lines', 'POST /api/adopt/:chit_id', 500, { url: '/api/adopt/' + CHIT, body: ACCEPT, setup: { db: 'fail' } }),
  X('no-lines-given-as-a-list', 'POST /api/adopt/:chit_id', 400, { url: '/api/adopt/' + CHIT, body: [] }),
  X('delivery-offered', 'GET /api/adopt/:chit_id', 200, { url: '/api/adopt/' + CHIT, setup: { sqlRows: DELIVERY } }),
  X('delivery-accepted', 'POST /api/adopt/:chit_id', 200, { url: '/api/adopt/' + CHIT, body: { accept: [{ line: 0, name: 'Paracetamol', sku: 'PARA-500' }, { line: 1, name: 'Tea', sku: '' }, { line: 7, name: 'Nothing', sku: 'X' }] }, setup: { sqlRows: DELIVERY } }),
  X('page-given-twice', 'GET /api/people', 422, { url: '/api/people?page=1&page=2' }),
  X('for-given-twice', 'GET /api/people', 422, { url: '/api/people?for=add&for=add' }),
  X('people-owner-reads', 'GET /api/people', 200, { setup: { sqlRows: PEOPLE_ROWS } }),
  X('people-colleague-reads', 'GET /api/people', 200, { setup: { who: STAFF, sqlRows: PEOPLE_ROWS } }),
  X('people-page-too-big', 'GET /api/people', 200, { url: '/api/people?page=1&limit=300', setup: { sqlRows: MANY_PEOPLE } }),
  X('people-add-form', 'GET /api/people', 200, { url: '/api/people?for=add' }),
  X('db-fails-for-people', 'GET /api/people', 500, { setup: { db: 'fail' } }),
  /* PPL-51 pay details: the answers of the four pay routes, recorded for their answer allow-list, with the refusals each declares */
  X('pay-items-read', 'GET /api/people/pay-items', 200, { setup: { sqlRows: PAY_ROWS } }),
  X('pay-items-change', 'PUT /api/people/pay-items/:key', 200, { url: '/api/people/pay-items/overtime', body: { enabled: false, label: 'Penalty rates' }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-items-unknown-key', 'PUT /api/people/pay-items/:key', 404, { url: '/api/people/pay-items/nothing', body: { enabled: false }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-items-bad-label', 'PUT /api/people/pay-items/:key', 400, { url: '/api/people/pay-items/overtime', body: { label: '<b>' }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-items-not-ready', 'PUT /api/people/pay-items/:key', 409, { url: '/api/people/pay-items/overtime', body: { enabled: false }, setup: {} }),
  X('pay-items-bad-query', 'GET /api/people/pay-items', 422, { after: true /* a refusal ?with= added: nothing was frozen */, url: '/api/people/pay-items?with=basis&with=basis', setup: { sqlRows: PAY_ROWS } }),
  X('pay-items-db-fails', 'GET /api/people/pay-items', 500, { setup: { sqlRows: PAY_FAILS } }),
  X('pay-items-change-db-fails', 'PUT /api/people/pay-items/:key', 500, { url: '/api/people/pay-items/overtime', body: { enabled: false }, setup: { sqlRows: PAY_FAILS } }),
  X('pay-read', 'GET /api/people/:id/pay', 200, { url: PAY_URL, setup: { sqlRows: PAY_ROWS } }),
  X('pay-read-not-ready', 'GET /api/people/:id/pay', 200, { url: PAY_URL, setup: {} }),
  X('pay-read-unknown-person', 'GET /api/people/:id/pay', 404, { url: PAY_URL, setup: { sqlRows: PAY_NO_PERSON } }),
  X('pay-read-db-fails', 'GET /api/people/:id/pay', 500, { url: PAY_URL, setup: { sqlRows: PAY_FAILS } }),
  X('pay-keep-same', 'PUT /api/people/:id/pay', 200, { url: PAY_URL, body: {}, setup: { sqlRows: PAY_ENDED } }),
  X('pay-save', 'PUT /api/people/:id/pay', 200, { url: PAY_URL, body: { rate_minor: 7900000 }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-save-fraction-rate', 'PUT /api/people/:id/pay', 400, { url: PAY_URL, body: { rate_minor: 12.5 }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-save-tfn-refused', 'PUT /api/people/:id/pay', 400, { url: PAY_URL, body: { fund_name: 'Fund 123 456 782' }, setup: { sqlRows: PAY_ROWS } }),
  X('pay-save-first-incomplete', 'PUT /api/people/:id/pay', 400, { url: PAY_URL, body: { fund_name: 'Example Fund' }, setup: { sqlRows: PAY_FIRST_SAVE } }),
  X('pay-save-unknown-person', 'PUT /api/people/:id/pay', 404, { url: PAY_URL, body: { rate_minor: 7900000 }, setup: { sqlRows: PAY_NO_PERSON } }),
  X('pay-save-not-ready', 'PUT /api/people/:id/pay', 409, { url: PAY_URL, body: { rate_minor: 7900000 }, setup: {} }),
  X('pay-save-db-fails', 'PUT /api/people/:id/pay', 500, { url: PAY_URL, body: { rate_minor: 7900000 }, setup: { sqlRows: PAY_FAILS } })
,
  /* PPL-61 part 2: a pay run worked out and not saved. The door shut (flag off, register row draft, no books), the tables not there, a body refused, a person that is not this shop's, a fault, and the two answers (a worked line, a refused line) */
  X('calc-ok', 'POST /api/people/pay-calc', 200, calc({ flags: CALC_FLAGS_ON }, { live: true })),
  X('calc-line-refused', 'POST /api/people/pay-calc', 200, calc({ flags: CALC_FLAGS_ON, pay: false }, { live: true })),
  X('calc-door-off', 'POST /api/people/pay-calc', 409, calc({})),
  X('calc-pack-draft', 'POST /api/people/pay-calc', 409, calc({ flags: CALC_FLAGS_ON })),
  X('calc-no-books', 'POST /api/people/pay-calc', 409, calc({ flags: CALC_FLAGS_ON, books: false }, { live: true })),
  X('calc-not-ready', 'POST /api/people/pay-calc', 409, { url: CALC_URL, body: calcBody() }),
  X('calc-no-pay-date', 'POST /api/people/pay-calc', 400, calc({ flags: CALC_FLAGS_ON }, { body: { lines: [CALC_LINE] } })),
  X('calc-bad-pay-date', 'POST /api/people/pay-calc', 400, calc({ flags: CALC_FLAGS_ON }, { body: calcBody({ pay_date: '17/07/2026' }) })),
  X('calc-tfn-key', 'POST /api/people/pay-calc', 400, calc({ flags: CALC_FLAGS_ON }, { body: calcBody({ lines: [{ person_id: PAY_PERSON, tfn: '123 456 782' }] }) })),
  X('calc-person-twice', 'POST /api/people/pay-calc', 400, calc({ flags: CALC_FLAGS_ON }, { body: calcBody({ lines: [CALC_LINE, CALC_LINE] }) })),
  X('calc-too-many-lines', 'POST /api/people/pay-calc', 400, calc({ flags: CALC_FLAGS_ON }, { body: calcBody(CALC_MANY) })),
  X('calc-malformed-person', 'POST /api/people/pay-calc', 404, calc({ flags: CALC_FLAGS_ON }, { body: calcBody({ lines: [{ person_id: 'not-an-id' }] }) })),
  X('calc-other-shops-person', 'POST /api/people/pay-calc', 404, calc({ flags: CALC_FLAGS_ON, people: false }, { live: true })),
  X('calc-db-fails', 'POST /api/people/pay-calc', 500, { url: CALC_URL, body: calcBody(), setup: { sqlRows: PAY_FAILS } }),
  /* S05/S06b: the pay run post and the year to date, with the payroll switch on: the refusals a body or a query can reach in this world (the 202 held and 503 are the books gate's and the approval path's, proven on a real stack by pay-run-post.realstack.cjs PR-06) */
  X('ytd-no-day', 'GET /api/people/payroll/ytd', 400, { url: YTD_URL, setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('ytd-bad-day', 'GET /api/people/payroll/ytd', 400, { url: YTD_URL + '?as_at=17/07/2026', setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('calendar-no-range', 'GET /api/people/payroll/calendar', 422, { url: CALENDAR_URL, setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('calendar-bad-day', 'GET /api/people/payroll/calendar', 422, { url: CALENDAR_URL + '?from=2026-07-01&to=17/07/2026', setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('calendar-too-long', 'GET /api/people/payroll/calendar', 422, { url: CALENDAR_URL + '?from=2026-01-01&to=2027-02-01', setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('pay-run-no-period', 'POST /api/people/pay-run', 422, { url: RUN_URL, body: calcBody(), setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('pay-run-period-backwards', 'POST /api/people/pay-run', 400, { url: RUN_URL, body: runBody({ period_from: '2026-07-17', period_to: '2026-07-04' }), live: true, setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('pay-run-malformed-person', 'POST /api/people/pay-run', 404, { url: RUN_URL, body: runBody({ lines: [{ person_id: 'not-an-id' }] }), live: true, setup: { sqlRows: calcRows({ flags: SUITE_ON }) } }),
  X('pay-run-extra-key', 'POST /api/people/pay-run', 422, { url: RUN_URL, body: runBody({ gross: 1 }), setup: { sqlRows: calcRows({ flags: SUITE_ON }) } })
].concat(ATTENDANCE);
const contractOf = (one) => require(path.join(HERE, one.contract)).contract;

/** the contracts as units: every route has an operation and every operation a route; every refusal an operation declares is a Problem; the words never carry a cause */
function checkContracts(routes) {
  console.log('\n-- the contracts and the routers agree --');
  const operations = MOUNTS.flatMap((one) => Object.keys(contractOf(one).OPERATIONS));
  check('every route the routers hold has an operation, and every operation a route (' + operations.length + ')', sameValue(operations.slice().sort(), Object.keys(routes).sort()), operations.filter((key) => !routes[key]));
  const refusalsAreProblems = MOUNTS.every((one) => Object.values(contractOf(one).OPERATIONS).every((operation) => Object.keys(operation.responses).filter((status) => Number(status) >= 400).every((status) => JSON.stringify(operation.responses[status]).includes('Problem'))));
  check('every refusal an operation declares is a Problem', refusalsAreProblems);
  const { words, failed } = require(path.join(HERE, 'lib', 'adopt-contract.js'));
  const lost = failed(new Error(SECRET_SQL), { id: 'r1' }, 'Could not adopt');
  check('adopt failed(): the screen label and the safe sentence, never the cause', lost.status === 500 && lost.legacy.error === 'Could not adopt' && !JSON.stringify(lost).includes('vault'), lost);
  check('adopt words.notFound: the old one key { error: "Not found" } under the Problem fields', sameValue(Object.keys(words.notFound().legacy), ['error']) && words.notFound().legacy.error === 'Not found', words.notFound());
  const people = require(path.join(HERE, 'lib', 'people-contract.js')).failed(new Error(SECRET_SQL), { id: 'r1' });
  check('people failed(): the old { error, message } and no cause', people.status === 500 && people.legacy.error === 'Failed to list people' && !JSON.stringify(people).includes('vault'), people);
}

/** S34 for the flag-gated preview: its recorded 200s (door live, in calc-ok and calc-line-refused) hold only the keys its closed schema lists; the evidence rows of this one route only */
function checkCalcAllowList(recording) {
  console.log('\n-- the pay-calc 200 answers hold only the keys their schema lists --');
  const attendance = contractOf(MOUNTS.find((one) => one.mount === '/api/people/attendance')).OPERATIONS; /* the five hours routes: their 200 and 201 answers are rows passed through, closed from recordings, so the generated canary case cannot judge them; their own scenes do */
  const operations = Object.assign({ [CALC_ROUTE]: contractOf(MOUNTS.find((one) => one.mount === '/api/people')).OPERATIONS[CALC_ROUTE] }, attendance);
  return allowlistWorld.checkAllowList(recording, operations, check);
}

/** every code the answers carry is a register row with its sentence written */
function checkCodesRegistered(recording) {
  console.log('\n-- the codes these routes answer under are in the register --');
  const known = new Set(JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8')).codes.filter((row) => row.shopkeeper !== 'PENDING').map((row) => row.code));
  const seen = [...new Set(Object.values(recording).filter((one) => one.status >= 400 && one.body && one.body.code).map((one) => one.body.code))].sort();
  const missing = seen.filter((code) => !known.has(code));
  check('every code seen in a refusal (' + seen.length + ': ' + seen.join(' ') + ') is a register row with its sentence written', seen.length > 0 && missing.length === 0, missing);
}

(async () => {
  if (lab.flagValue('--freeze')) return lab.freeze(lab.flagValue('--freeze'));
  lab.installStubs();
  const mounted = MOUNTS.map((one) => ({ mount: one.mount, router: require(path.join(HERE, one.file)) }));
  const routes = Object.assign({}, ...mounted.map((one) => lab.routesOf(one.router, one.mount)));
  const server = lab.appOf(mounted).listen(0);
  const recording = {};
  const capturing = lab.flagValue('--capture');
  const allowedBy = Object.assign({}, ...MOUNTS.map((one) => Object.fromEntries(Object.keys(contractOf(one).OPERATIONS).map((key) => [key, contractOf(one).allowedStatuses()(key)]))));
  const allowed = capturing ? () => [] : (route) => allowedBy[route] || [];
  const scenarios = lab.scenariosOf(routes, WORLDS, EXTRAS, { chit_id: CHIT });
  const tested = await lab.checkRoutes(server.address().port, scenarios, recording, allowed, () => ({}));
  server.close();
  if (capturing) {
    fs.writeFileSync(capturing, JSON.stringify(recording, null, 1));
    console.log('captured ' + Object.keys(recording).length + ' answers over ' + Object.keys(routes).length + ' routes');
    process.exit(0);
  }
  checkContracts(routes);
  checkCodesRegistered(recording);
  const proved = checkCalcAllowList(recording);
  check('a caller who is not signed in is refused with 401 on every route', Object.keys(recording).filter((key) => key.endsWith('|signed-out')).every((key) => recording[key].status === 401));
  const coverage = lab.coverageOf(tested);
  const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
  const mine = Object.fromEntries(Object.keys(onDisk).filter(lab.mine).sort().map((route) => [route, onDisk[route]]));
  if (lab.argv.includes('--write')) {
    const others = Object.fromEntries(Object.keys(onDisk).filter((route) => !lab.mine(route)).map((route) => [route, onDisk[route]]));
    const merged = Object.assign(others, coverage);
    fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(merged).sort().map((route) => [route, merged[route]])), null, 1) + '\n');
    allowlistWorld.writeEvidence(EVIDENCE_FILE, proves, proved);
  } else check('docs/contracts/api-hardening-evidence-areas.json says output_allowlist for the pay-calc route when its live answers held', sameValue(allowlistWorld.evidenceOf(EVIDENCE_FILE, proves), proved), { proved: Object.keys(proved) });
  if (!lab.argv.includes('--write')) check('docs/contracts/api-error-tests.json lists exactly the statuses these scenarios cover for routes/adopt.js and routes/people.js', sameValue(mine, coverage), { onDisk: mine, covered: coverage });
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  process.exit(lab.count.failed ? 1 : 0);
})().catch((failure) => {
  console.log('  FAIL  the test itself failed: ' + (failure && failure.stack ? failure.stack.split('\n').slice(0, 3).join(' | ') : failure));
  process.exit(1);
});
