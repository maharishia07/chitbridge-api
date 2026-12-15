// lib/screen-lock-contract.js — the contract of the owner's screen-lock routes (/api/session)
// OWNER     cb-security
// RISK      security
/*
 * OWNS      the contract of routes/screen-lock.js (/api/session, five routes): each one's OpenAPI operation (S9) and the sentences the lock answers in.
 * CALLED BY routes/screen-lock.js (schemaValidate on each route, router.openapi) → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json · tests/owner-screen-lock.test.cjs.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      18-identity-sign-in-and-access/sign-in
 * ⚠️ A SCREEN LOCK IS NOT A SIGN-IN. These routes never return a token and never open a session; they only prove the owner's own lock PIN on the session already held.
 */
'use strict';
const { contractOf, object } = require('./contract-kit');
const CLOSED = { additionalProperties: false };
const SESSION = ['session'];
const GATE_STATUS = { session: 403 };
const TEXT = { type: ['string', 'null'], maxLength: 64 };

/** the sentences the lock says (the web shows them as they are) */
const SAID = Object.freeze({
  OWNER_ONLY: 'Only the owner locks the screen with a PIN.',
  NO_PIN: 'There is no lock PIN yet. Set one in Settings, Security.',
  PIN_WRONG: 'That PIN is not right.',
  LIMIT: 'Too many wrong PINs. You have been signed out. Sign in again.',
  PIN_HELD: 'A lock PIN is already set. Change it with your current PIN.',
  PROOF: 'We could not confirm it is you. Check your PIN or code and try again.'
});

const ROUTES = {
  'GET /lock': { summary: "Does this owner hold a lock PIN, how long it is, and the shop's idle minutes (0 = never); a staff seat is told it holds none, the same answer for every shop", gates: SESSION, out: object(['has_pin', 'pin_length', 'idle_minutes']) },
  'POST /pin': { summary: 'The owner sets a first 6-digit lock PIN, typed twice; a lock, never a way to sign in', gates: SESSION, invalid: 400, inline: [400, 409], list: true, body: ['pin', 'confirm_pin'], rules: CLOSED, out: object(['ok']) },
  'PUT /pin': { summary: 'The owner changes the lock PIN, proving it with the current PIN or an e-mailed code', gates: SESSION, invalid: 400, inline: [400, 401, 409], list: true, body: { current_pin: TEXT, otp: TEXT, new_pin: TEXT, confirm_pin: TEXT }, rules: CLOSED, out: object(['ok']) },
  'POST /pin/remove': { summary: 'The owner removes the lock PIN, proving it with the current PIN or an e-mailed code', gates: SESSION, invalid: 400, inline: [400, 401, 409], list: true, body: { current_pin: TEXT, otp: TEXT }, rules: CLOSED, out: object(['ok']) },
  'POST /unlock': { summary: 'The lock PIN uncovers the screen of the session already held; a wrong PIN counts on the one PIN counter, the limit ends the session; no token is returned', gates: SESSION, invalid: 400, inline: [400, 401, 409], list: true, body: { pin: TEXT }, rules: CLOSED, out: object(['ok']) }
};
const contract = contractOf({ mount: '/api/session', routes: ROUTES, gateStatus: GATE_STATUS });
module.exports = { contract, ROUTES, SAID };
