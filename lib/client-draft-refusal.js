'use strict';
/**
 * @stage tested
 * lib/client-draft-refusal.js — a refusal of the "add a client" feature, in words, with a code (NET-131).
 * OWNER     cb-network
 * RISK      plain
 * OWNS      refusal(code, status, words) · notReady()
 * CALLED BY lib/client-draft*.js, routes/client-drafts.js, routes/client-invite.js
 * CARD      04-network/connections-and-invitations
 */

/** refusal(code, status, words) → the error a route answers as a Problem: { code, status, words } */
function refusal(code, status, words) {
  return Object.assign(new Error(words), { code, status, words, refused: true });
}
/** before b983 (or without its secret) every door says so in words, never a 500 */
const notReady = () => refusal('CLIENT_DRAFT_NOT_MIGRATED', 503, 'Adding a new client arrives after the next update. Your client can sign up and connect today.');

module.exports = { refusal, notReady };
