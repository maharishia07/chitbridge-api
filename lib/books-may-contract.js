/*
 * lib/books-may-contract.js — the contract of GET /api/books/may (REQ-ACTION-GRANT).
 * OWNER     cb-api
 * RISK      security
 * OWNS      the contract of routes/books-may.js: GET /api/books/may (REQ-ACTION-GRANT, docs PR #170): one read of what the signed-in seat may do on a screen of the circle, the closed answer of lib/books-may.js.
 * CALLED BY routes/books-may.js (checked) · tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      28-platform-and-operations/api-standard
 * The value schema is closed: `screen` is one of the five screens, `keys` a list of the 22 known actions; anything else is 422 INVALID_INPUT. Every seat is answered the same keys (nothing is left out for a seat, so nothing leaks).
 */
'use strict';
const { contractOf, object } = require('./contract-kit');
const { SEATS } = require('./role-matrix');

const ROUTES = {
  'GET /may': { seats: SEATS.EVERYONE_SIGNED_IN, summary: 'What this seat may do on one screen of the books (assets, accruals, access, bas, bank): per action ok, the shopkeeper sentence when not, and whether to draw it; the same predicate the route gate calls, answered for every seat alike (the server still checks every write)', gates: ['noKey'], inline: [403, 422], query: ['screen', 'keys'], out: object(['may'], { may: {} }, true) }
};

module.exports = Object.assign({ ROUTES }, contractOf({ mount: '/api/books', routes: ROUTES, gateStatus: { noKey: 403 } }));
