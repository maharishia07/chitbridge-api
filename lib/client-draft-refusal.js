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

/** refusal(code, status, words) → the error a route answers as a Problem: { code, status, words }; `ours` marks the only words a public door repeats */
function refusal(code, status, words) {
  return Object.assign(new Error(words), { code, status, words, refused: true, ours: true });
}
/** before b983 (or without its secret) every door says so in words, never a 500 */
const notReady = () => refusal('CLIENT_DRAFT_NOT_MIGRATED', 503, 'Adding a new client arrives after the next update. Your client can sign up and connect today.');

/** a route's answer to a failure: this feature's own refusal in its words; anything else one plain sentence, its cause in our log only (a public door tells a stranger nothing more) */
function answerRefusal(req, res, err) {
  const { problem } = require('./problem');
  const ours = !!(err && err.ours);
  const words = ours ? err.words : 'Something went wrong on our side. Nothing was changed.';
  if (!ours) require('./logger').error('client draft route failed', { code: (err && err.code) || null, why: err && err.message });
  return problem(req, res, { status: ours ? err.status : 500, code: ours ? err.code : 'INTERNAL', detail: words, legacy: { error: words, message: words } });
}

module.exports = { refusal, notReady, answerRefusal };
