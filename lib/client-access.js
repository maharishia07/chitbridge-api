'use strict';
/**
 * @stage tested
 * lib/client-access.js — what a firm may do for a business, as one of three choices: the ONE place that turns the choice into the grant's input (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      CHOICES · grantInput(firmId, choices) → the input of lib/books-grant.giveTerms
 * CALLED BY nothing yet: the owner's yes on a firm's ask (src/services/network.js, the next commit). Access by part (lib/delegation, another lane) replaces this file, not its callers.
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */

const { refusal } = require('./books-grant');
const MOST_MONTHS = 36; /* the same ceiling as books-grant, said here so the client's page gets words */

/** post = the firm posts for the client · prepare = the firm prepares and the client approves · look = only look */
const CHOICES = {
  post: { preset: 'adviser', posting: 'adviser_posts' },
  prepare: { preset: 'adviser', posting: 'owner_approves' },
  look: { preset: 'auditor' }
};

/** grantInput(firmId, { may, costs, until }) → the grant's input; a choice that was not made is refused (nothing is pre-selected, Athi: never default an unasked fact) */
function grantInput(firmId, { may, costs, until } = {}) {
  const chosen = Object.prototype.hasOwnProperty.call(CHOICES, may) ? CHOICES[may] : null;
  if (!chosen) throw refusal('CLIENT_ACCESS_NEEDED', 422, 'Say what your accountant may do.');
  if (costs !== true && costs !== false) throw refusal('CLIENT_COSTS_NEEDED', 422, 'Say whether your accountant sees your costs and margins.');
  if (until && !(Date.parse(until) > Date.now() && Date.parse(until) < Date.now() + MOST_MONTHS * 30.4375 * 864e5)) throw refusal('CLIENT_UNTIL_WRONG', 422, 'Pick an end date in the future, at most ' + MOST_MONTHS + ' months away.');
  return Object.assign({ grantee: firmId, can_see_costs: costs, expires_at: until || null, purpose: 'keep the books' }, chosen);
}

module.exports = { CHOICES, grantInput };
