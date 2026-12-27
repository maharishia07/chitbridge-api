/*
 * lib/shop-days-contract.js — the contract of /api/shop-days (REQ-SHOP-HOLIDAYS).
 * OWNER     cb-api
 * RISK      plain
 * OWNS      the contract of routes/shop-days.js: the list, one add, one removal.
 * CALLED BY routes/shop-days.js (checked) · tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const { contractOf, object, array, any, text } = require('./contract-kit');
const { SEATS } = require('./role-matrix');

const yesNo = { type: 'boolean' };
const ENTRY = object({ id: text, date: text, name: text, kind: text, every_year: yesNo });
const ROUTES = {
  'GET /': { seats: SEATS.EVERYONE_SIGNED_IN, summary: "The shop's own holidays, closed, busy and special days; kept: false while the list cannot be stored", gates: ['noKey'], out: object({ kept: yesNo, entries: array(ENTRY) }) },
  'POST /': { seats: SEATS.OWNER_ONLY, summary: 'Add one day to the list (owner only); the same day, kind and name answers the entry already there', gates: ['noKey', 'owner'], inline: [409, 503], bodySchema: { type: 'object', additionalProperties: false, properties: { date: any, name: any, kind: any, every_year: { type: 'boolean' } } }, out: object({ entry: ENTRY, added: yesNo }) },
  'DELETE /:id': { seats: SEATS.OWNER_ONLY, summary: 'Take one day off the list (owner only)', gates: ['noKey', 'owner'], out: object({ removed: yesNo }) }
};

module.exports = Object.assign({ ROUTES }, contractOf({ mount: '/api/shop-days', routes: ROUTES, gateStatus: { noKey: 403, owner: 403 } }));
