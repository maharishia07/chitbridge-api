/*
 * lib/leave-contract.js — the contract of the leave routes: their OpenAPI operations and the one wording of a fault (people; b968, PAY-SUITE S13a).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      the contract of routes/people-leave.js (/api/people/leave, 10 routes): its OpenAPI operations (S9) and the one way its fault is worded (failed).
 * CALLED BY routes/people-leave.js (contract.checked on each route, router.openapi, problem(req, res, failed(e, req)))
 *           → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      17-people-employees-hr-and-payroll/leave
 * Seats: asking, taking back and reading are any plain seat of the shop for their OWN leave (the owner and in-house accountant may read and ask for anyone); every decision, adjustment and type change is the OWNER only (lib/leave.js mayDecideLeave).
 * The bodies are checked by lib/leave.js (a key outside the list is refused by it, no value echoed); the schema here is the closed outer shape.
 */
'use strict';
const { contractOf, object, any } = require('./contract-kit');
const bounds = require('./bounds');
const { internalSpec } = require('./problem');
const { SEATS } = require('./role-matrix');
const { SAFE_SENTENCE } = require('./respond');

/** a fault of ours: words, nothing of the cause */
const failed = (e, req) => internalSpec(req, e, { error: 'Failed to work with leave', message: SAFE_SENTENCE });

const OWN_SEATS = SEATS.ANY_NO_GRANT;
const GATE = SEATS.OWNER_MANAGER_ONLY;
const OWNER = SEATS.OWNER_ONLY;
const CLOSED = { additionalProperties: false };
const ID = '66666666-6666-4666-8666-000000000009';
const REQUEST_ID = '66666666-6666-4666-8666-000000000021';

const ROUTES = {
  'GET /types': {
    seats: OWN_SEATS, inline: [409],
    summary: "The shop's leave types: the neutral defaults with the shop's own changes and additions; no entitlement is stated",
    out: object(['types'])
  },
  'PUT /types/:key': {
    seats: OWNER, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Change a leave type (its label, whether it is in use, whether it keeps a balance) or add one of your own; owner only',
    body: { label: any, enabled: any, tracks_balance: any },
    bodyExample: { label: 'Annual leave', enabled: true },
    out: object(['type'])
  },
  'GET /': {
    seats: OWN_SEATS, query: ['person_id', 'page', 'limit'], queryBounds: { limit: bounds.limit() }, inline: [403, 404, 409],
    summary: "A person's leave: the balance of each type in whole minutes, what is waiting and what would be left after it, their requests, and whether this seat may decide (own for a plain seat; any person for the owner or the shop's bookkeeper)",
    out: object(['person_id', 'as_of', 'may', 'balances', 'requests'])
  },
  'POST /request': {
    seats: OWN_SEATS, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Ask for leave from one day to another, in whole minutes; a person asks for themself, the owner or the shop\'s bookkeeper for anyone; refused when a day is already asked for or approved',
    body: { person_id: any, type_key: any, from_day: any, to_day: any, minutes: any },
    bodyExample: { type_key: 'annual', from_day: '2026-12-29', to_day: '2026-12-29', minutes: 456 },
    ok: 201, out: object(['request'])
  },
  'POST /withdraw': {
    seats: OWN_SEATS, rules: CLOSED, inline: [400, 404, 409],
    summary: 'Take back your own request while it is still waiting',
    body: { request_id: any }, bodyExample: { request_id: REQUEST_ID },
    out: object(['request'])
  },
  'GET /requests': {
    seats: GATE, query: ['page', 'limit'], queryBounds: { limit: bounds.limit() }, inline: [403, 409],
    summary: "The requests still waiting for a decision, the oldest first, and whether this seat may decide; the owner and the shop's bookkeeper",
    out: object(['may', 'requests'])
  },
  'POST /approve': {
    seats: OWNER, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Approve a waiting request: the minutes leave the balance now; refused when the balance would go below zero unless accept_short is true; says how many open jobs the person holds and moves none; owner only, never for yourself',
    body: { request_id: any, accept_short: any }, bodyExample: { request_id: REQUEST_ID },
    out: object(['request', 'balance_minutes', 'open_jobs'])
  },
  'POST /decline': {
    seats: OWNER, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Decline a waiting request with a short note saying why; owner only, never for yourself',
    body: { request_id: any, note: any }, bodyExample: { request_id: REQUEST_ID, note: 'Two people are already away' },
    out: object(['request'])
  },
  'POST /cancel': {
    seats: OWNER, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Cancel approved leave, before or after its days: the minutes go back to the balance and the history is kept; owner only, never for yourself',
    body: { request_id: any }, bodyExample: { request_id: REQUEST_ID },
    out: object(['request', 'balance_minutes'])
  },
  'POST /adjust': {
    seats: OWNER, rules: CLOSED, inline: [400, 403, 404, 409],
    summary: 'Set an opening balance or correct one: signed whole minutes with a note and a reference, saved once per reference; owner only, never for yourself',
    body: { person_id: any, type_key: any, minutes: any, effective_on: any, note: any, client_ref: any },
    bodyExample: { person_id: ID, type_key: 'annual', minutes: 1053, effective_on: '2026-12-15', note: 'Opening balance', client_ref: 'opening-ana-2026' },
    ok: 201, out: object(['entry'])
  }
};
const contract = contractOf({ mount: '/api/people/leave', routes: ROUTES, gateStatus: {} });

module.exports = { failed, contract, ROUTES };
