/*
 * lib/attendance-contract.js — the contract of the hours-worked routes: their OpenAPI operations and the one wording of a fault (people; b961).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      the contract of routes/people-attendance.js (/api/people/attendance, 5 routes): its OpenAPI operations (S9) and the one way its fault is worded (failed).
 * CALLED BY routes/people-attendance.js (contract.checked on each route, router.openapi, problem(req, res, failed(e, req)))
 *           → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * Seats: recording, cancelling and reading a week are any plain seat of the shop (a person's OWN_SEATS hours; the handler refuses another person's with ATT_SEAT unless the seat is the owner or in-house accountant); approve and reopen are the owner and the in-house accountant only.
 * The bodies are checked by lib/attendance.js (a key outside the list is refused by it, no value echoed); the schema here is the closed outer shape.
 */
'use strict';
const { contractOf, object, any } = require('./contract-kit');
const { internalSpec } = require('./problem');
const { SEATS } = require('./role-matrix');
const { SAFE_SENTENCE } = require('./respond');

/** a fault of ours: words, nothing of the cause */
const failed = (e, req) => internalSpec(req, e, { error: 'Failed to work with hours', message: SAFE_SENTENCE });

const OWN_SEATS = SEATS.ANY_NO_GRANT;
const GATE = SEATS.OWNER_MANAGER_ONLY;
const CLOSED = { additionalProperties: false };
const ID = '66666666-6666-4666-8666-000000000009';

const ROUTES = {
  'POST /record': {
    seats: OWN_SEATS, rules: CLOSED, invalid: 400, inline: [400, 403, 404, 409],
    summary: "Record hours worked on one day (start and finish, or the hours); a person records their own, the owner or the shop's bookkeeper anyone's; refused in an approved week, on an overlap or past 24 hours",
    body: { person_id: any, work_date: any, start: any, finish: any, break_minutes: any, hours: any, note: any },
    bodyExample: { work_date: '2026-12-15', start: '09:00', finish: '17:30', break_minutes: 30 },
    ok: 201, out: object(['shift'])
  },
  'POST /cancel': {
    seats: OWN_SEATS, rules: CLOSED, invalid: 400, inline: [400, 403, 404, 409],
    summary: 'Cancel a recorded shift with a note (never deleted); a person their own, the owner or the shop\'s bookkeeper anyone\'s; refused in an approved week',
    body: { shift_id: any, note: any },
    bodyExample: { shift_id: ID, note: 'Typed on the wrong day' },
    out: object(['cancelled'])
  },
  'GET /week': {
    seats: OWN_SEATS, query: ['person_id', 'week_start'], invalid: 400, inline: [400, 403, 404],
    summary: "A person's week of hours: the live shifts, the minutes, and the approval if there is one (own week for a plain seat; any person for the owner or the shop's bookkeeper)",
    out: object(['available'])
  },
  'POST /approve': {
    seats: GATE, rules: CLOSED, invalid: 400, inline: [400, 403, 404, 409],
    summary: 'Approve a person\'s week (Monday start): the live shifts are summed in whole minutes and the overtime the approver types is kept; owner and in-house accountant only',
    body: { person_id: any, week_start: any, overtime_minutes: any, overtime_note: any },
    bodyExample: { person_id: ID, week_start: '2026-12-14', overtime_minutes: 0 },
    ok: 201, out: object(['week'])
  },
  'POST /reopen': {
    seats: GATE, rules: CLOSED, invalid: 400, inline: [400, 403, 404, 409],
    summary: 'Reopen an approved week with a note saying why (the approval is kept as history); owner and in-house accountant only',
    body: { person_id: any, week_start: any, note: any },
    bodyExample: { person_id: ID, week_start: '2026-12-14', note: 'A shift was missed' },
    out: object(['reopened'])
  }
};
const contract = contractOf({ mount: '/api/people/attendance', routes: ROUTES, gateStatus: {} });

module.exports = { failed, contract, ROUTES };
