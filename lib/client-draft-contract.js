/*
 * OWNS      the contract of routes/client-drafts.js (the firm's doors) and routes/client-invite.js (the client's, with no sign-in): each route's OpenAPI operation.
 * CALLED BY routes/client-drafts.js · routes/client-invite.js · tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json.
 * CARD      04-network/connections-and-invitations
 */
'use strict';
const { contractOf, object, array, text, maybeText } = require('./contract-kit');
const { SEATS } = require('./role-matrix');
const { UUID_TEXT } = require('./chits-input');

const DRAFT = object(['draft_id', 'version', 'state', 'name'], { draft_id: text, version: { type: 'integer' }, state: text, name: text });
const FIELDS = {
  name: text, country: text, tax_no: maybeText, gst: { type: 'string', enum: ['yes', 'no', 'unknown'] }, gst_period: maybeText, gst_basis: maybeText, gst_from: maybeText,
  timezone: text, start_day: text, email: maybeText, opening: array(object([], { code: text, dr_minor: { type: 'integer', minimum: 0 }, cr_minor: { type: 'integer', minimum: 0 } })), permission: { type: 'boolean' }
};
const FIRM_ROUTES = {
  'GET /': { seats: SEATS.OWNER_ONLY, summary: "The firm's own drafts of new clients, newest first, and whether this firm may send letters (owner only)", gates: ['owner'], inline: [500, 503], out: object(['may_send', 'drafts'], { may_send: { type: 'boolean' }, drafts: array() }) },
  'GET /ledgers': { seats: SEATS.OWNER_ONLY, summary: "The accounts an opening balance may be typed against, from the country's chart (owner only)", gates: ['owner'], inline: [422], query: ['country'], out: object(['ledgers'], { ledgers: array() }) },
  'POST /': { seats: SEATS.OWNER_ONLY, summary: "Save a new client as a draft; nothing else is made, and nothing is sent (owner only; written permission ticked)", gates: ['owner'], ok: 201, inline: [409, 422, 429, 503], body: FIELDS, required: ['name', 'permission'], rules: { additionalProperties: false }, out: DRAFT },
  'PUT /:id': { seats: SEATS.OWNER_ONLY, summary: 'Change a draft; a letter already sent stops working (owner only)', gates: ['owner'], inline: [409, 422, 503], params: { id: UUID_TEXT }, body: FIELDS, required: ['name', 'permission'], rules: { additionalProperties: false }, out: DRAFT },
  'POST /:id/send': { seats: SEATS.OWNER_ONLY, summary: 'Send the invitation to the client, for the version the screen shows; the answer reads Sent in every case (owner only, firms switched on, capped)', gates: ['owner'], inline: [403, 409, 422, 429, 503], params: { id: UUID_TEXT }, body: { version: { type: 'integer' } }, required: ['version'], rules: { additionalProperties: false }, out: DRAFT },
  'POST /:id/cancel': { seats: SEATS.OWNER_ONLY, summary: 'Cancel a draft or a sent invitation; its link stops working (owner only)', gates: ['owner'], inline: [503], params: { id: UUID_TEXT }, body: {}, rules: { additionalProperties: false }, out: DRAFT }
};
const TOKEN = { type: 'string', minLength: 20, maxLength: 100 };
const CODE = { type: 'string', maxLength: 10 };
const publicRow = (summary, inline, body, required, out) => ({ public: true, summary, inline, body, required, rules: { additionalProperties: false }, out });
const CLIENT_ROUTES = {
  'POST /open': publicRow('Who prepared what for whom, from the link; nothing is written', [410, 503], { token: TOKEN }, ['token'], object(['firm', 'name'], { firm: text, name: text })),
  'POST /code': publicRow("A code to the invitation's own address (capped)", [410, 429, 503], { token: TOKEN }, ['token'], object(['asked', 'message'], { asked: { type: 'boolean' }, message: text })),
  'POST /look': publicRow('Behind the code: everything that was prepared', [401, 410, 429, 503], { token: TOKEN, code: CODE }, ['token', 'code'], object(['firm', 'seen'], { firm: text, seen: { type: 'integer' } })),
  'POST /yes': publicRow("The client's one yes: sign-in, business, opening balances, connection and access, all or nothing", [400, 401, 409, 410, 422, 429, 503],
    { token: TOKEN, code: CODE, seen: { type: 'integer' }, may: text, costs: { type: 'boolean' }, until: maybeText, user_id: maybeText, agree: { type: 'boolean' } }, ['token', 'code', 'seen'], object(['client_entity', 'user_id'], { client_entity: text, user_id: text, suspense_minor: { type: 'integer' } })),
  'POST /no': publicRow('"I did not ask for this": nothing is set up, the details go, this address gets no more of these letters', [410, 503], { token: TOKEN }, ['token'], object(['refused', 'message'], { refused: { type: 'boolean' }, message: text }))
};

module.exports = {
  firm: Object.assign({ ROUTES: FIRM_ROUTES }, contractOf({ mount: '/api/client-drafts', routes: FIRM_ROUTES, gateStatus: { owner: 403 } })),
  client: Object.assign({ ROUTES: CLIENT_ROUTES }, contractOf({ mount: '/api/client-invite', routes: CLIENT_ROUTES }))
};
