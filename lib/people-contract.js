/*
 * OWNS      the contract of routes/people.js (/api/people): its OpenAPI operation (S9) and the one way its fault is worded (failed).
 * CALLED BY routes/people.js (contract.checked on the route, router.openapi, problem(req, res, failed(e, req)))
 *           → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json · tests/api-problem-small.test.cjs.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a thrown error → failed(e, req) → the old { error, message } at 500, the cause logged with the request id and never sent
 * CARD      17-people-employees-hr-and-payroll/people-list-with-may-why
 * This file shapes NO answer: the list is lib/people.view, as before. Split from nothing: routes/actors.js has its own contract (lib/actors-contract.js) for the people's actions.
 *
 * ⚠️ BEHAVIOUR FROZEN. `for`, `page` and `limit` are declared as plain text, the way the handler reads them (an unknown `for` is the full list, a page that is not a number is the first):
 *    a schema that refused "abc" would turn a fallback into a refusal no caller has ever had. A value given twice is no text, and is the schema's 422.
 */
'use strict';
const { contractOf, object, any } = require('./contract-kit');
const { internalSpec } = require('./problem');
const { SEATS } = require('./role-matrix');
const { SAFE_SENTENCE } = require('./respond');

/** a fault of ours: the screen's old words, nothing of the cause */
const failed = (e, req) => internalSpec(req, e, { error: 'Failed to list people', message: SAFE_SENTENCE });

/* PPL-51: the owner and the in-house accountant (a manager who can edit) only; GET says available:false (200) before b957 runs, PUT refuses 409: a read is told "not yet", a write is refused */
const PAY_SEATS = SEATS.OWNER_MANAGER_ONLY;
const CLOSED = { additionalProperties: false };
/* the item body: either key alone is a change; the example is what a generated case sends (an empty body is refused by the handler's own rule) */
const ITEM_BODY = { type: 'object', additionalProperties: false, properties: { enabled: any, label: any }, examples: [{ enabled: false }] };

/* PPL-61 part 2: the pay run's body. The people, the day and the answer to 'an extra pay period?' are checked by lib/pay-calc-body.js (a key outside the list, a TFN-shaped one by its own code, no echo of a value); the schema is the closed outer shape (no required list: a missing pay date or lines is the check's own 400 PAY_CALC_INPUT_INVALID, as the critic asked, not the schema's 422) so an unknown key is refused naming only the key */
const CALC_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: { pay_date: { type: 'string' }, extra_pay_period: { type: 'boolean' }, lines: { type: 'array' } },
  examples: [{ pay_date: '2026-12-18', extra_pay_period: false, lines: [{ person_id: '66666666-6666-4666-8666-000000000009', hours: '10' }] }]
};

/* S05: the calculated run to post; every figure is worked out again on the server, the basis is what Preview answered (lib/pay-run-post.js) */
const RUN_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['pay_date', 'lines', 'period_from', 'period_to', 'basis'],
  properties: { pay_date: { type: 'string' }, extra_pay_period: { type: 'boolean' }, lines: { type: 'array' }, period_from: { type: 'string' }, period_to: { type: 'string' }, basis: { type: 'string' } },
  examples: [{ pay_date: '2026-12-18', lines: [{ person_id: '66666666-6666-4666-8666-000000000009', hours: '10' }], period_from: '2026-12-08', period_to: '2026-12-14', basis: '00000000000000000000000000000000' }]
};

const ROUTES = {
  'GET /': {
    summary: "The shop's people, and what this login may do to each (?for=add: only the Add-a-person picker)",
    query: ['for', 'page', 'limit'],
    out: object(['may', 'access_choices'])
  },
  /* PPL-51: a person's pay details and the shop's pay items; the owner and the in-house accountant only (lib/pay-details.js payDetailsGate): 403 PAY_DETAILS_SEAT, 400 a refused value (PAY_TFN_REFUSED, PAY_DETAILS_INVALID), 409 the tables are not there yet */
  'GET /pay-items': { seats: PAY_SEATS, summary: "The shop's pay items: the pack's list with what the shop changed; ?with=basis also says how each person with pay details is paid, salary or hourly (owner and in-house accountant only)", query: ['with'], invalid: 422, inline: [403], out: object(['items']) },
  'PUT /pay-items/:key': { seats: PAY_SEATS, rules: CLOSED, params: { key: { type: 'string', minLength: 1, examples: ['overtime'] } }, bodySchema: ITEM_BODY, summary: 'Switch a pay item on or off or rename it (owner and in-house accountant only)', invalid: 400, inline: [400, 403, 404, 409], out: object(['item']) },
  /* PPL-61 part 2: a pay run worked out and NOT saved; the same seats; 409 PAY_CALC_DOOR_OFF / PAY_CALC_PACK_DRAFT / PAY_CALC_NO_RULES while the door is shut (before any person or pay row is read), PAY_DETAILS_UNAVAILABLE before b957; 404 for the whole request when any person is not this shop's */
  'POST /pay-calc': {
    seats: PAY_SEATS,
    bodySchema: CALC_BODY,
    summary: 'Work out a pay run for the people named and the pay date: gross, tax withheld, super and net per person; nothing is saved (owner and in-house accountant only; every person worked is logged by field names)',
    invalid: 400,
    inline: [400, 403, 404, 409],
    out: object(['pay_date', 'lines', 'totals', 'basis'])
  },
  'GET /payroll/ytd': {
    seats: PAY_SEATS,
    query: ['as_at'],
    summary: "Each person's pay for the pack's income year to a day, from the people lines of posted pay runs that were not reversed (owner and in-house accountant only; every read is logged by field names). Not W1 or W2: a run entered as totals only and moved-in payroll have no people lines and are not here",
    invalid: 400,
    inline: [400, 403, 409],
    out: object(['available', 'year', 'people', 'totals'])
  },
  'GET /payroll/calendar': {
    seats: PAY_SEATS,
    query: ['from', 'to'],
    summary: "The pay calendar for up to 13 months: each pay day, its period and each person's pay from posted pay runs that were not reversed, the super and return dates that follow, and days no run covers or runs paid late, judged from the pay periods (owner and in-house accountant only; every read is logged by field names)",
    invalid: 422,
    inline: [403, 409, 422],
    out: object(['available', 'from', 'to', 'today', 'pay_days', 'due', 'flags'])
  },
  'POST /pay-run': {
    seats: PAY_SEATS,
    bodySchema: RUN_BODY,
    summary: 'Post the pay run you worked out: the server works the pay out again, refuses if it changed since you saw it, and posts one Pay run entry dated the pay day (held for the owner when the shop asks for that; owner and in-house accountant only)',
    invalid: 400,
    inline: [400, 403, 404, 409, 422],
    out: object(['ok'])
  },
  'GET /:id/pay': { seats: PAY_SEATS, summary: "A person's pay details, the bank shown as its last four (owner and in-house accountant only; every read is logged)", inline: [403, 404], out: object(['available']) },
  'PUT /:id/pay': {
    seats: PAY_SEATS,
    rules: CLOSED,
    summary: "Save a person's pay details: basis, rate in minor units, frequency, dates, bank, fund and the country's own facts; a tax file number is refused (owner and in-house accountant only; logged)",
    invalid: 400,
    inline: [400, 403, 404, 409],
    body: { pay_basis: any, rate_minor: any, rate_currency: any, frequency: any, start_date: any, end_date: any, bank: any, fund_name: any, fund_ref: any, pack: any, hours_basis: any, engagement: any, ordinary_week_minutes: any, fund_chosen_on: any, change_note: any },
    out: object(['pay'])
  }
};
const contract = contractOf({ mount: '/api/people', routes: ROUTES, gateStatus: {} });

module.exports = { failed, contract, ROUTES };
