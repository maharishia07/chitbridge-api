'use strict';
/**
 * @stage tested
 * lib/client-access.js — what a client lets the firm do, as one of three choices: the ONE place that turns the choice on the client's page into the grant's input (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      CHOICES · grantInput(firmId, choices) → the input of lib/books-grant.giveTerms
 * CALLED BY lib/client-draft-press.js (the client's yes). Access by part (lib/delegation, another lane) replaces this file, not its callers.
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */

/** post = the firm posts for the client · prepare = the firm prepares and the client approves · look = only look */
const CHOICES = {
  post: { preset: 'adviser', posting: 'adviser_posts' },
  prepare: { preset: 'adviser', posting: 'owner_approves' },
  look: { preset: 'auditor' }
};

/** grantInput(firmId, { may, costs, until }) → the grant's input; a choice that was not made is refused (nothing is pre-selected, Athi: never default an unasked fact) */
function grantInput(firmId, { may, costs, until } = {}) {
  const chosen = Object.prototype.hasOwnProperty.call(CHOICES, may) ? CHOICES[may] : null;
  if (!chosen) throw Object.assign(new Error('Say what your accountant may do.'), { status: 422, code: 'CLIENT_ACCESS_NEEDED', words: 'Say what your accountant may do.' });
  if (costs !== true && costs !== false) throw Object.assign(new Error('Say whether your accountant sees your costs and margins.'), { status: 422, code: 'CLIENT_COSTS_NEEDED', words: 'Say whether your accountant sees your costs and margins.' });
  return Object.assign({ grantee: firmId, can_see_costs: costs, expires_at: until || null, purpose: 'keep the books' }, chosen);
}

module.exports = { CHOICES, grantInput };
