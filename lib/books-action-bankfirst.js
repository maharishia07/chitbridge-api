/**
 * lib/books-action-bankfirst.js — the owner's record of an adviser's first bank write under a grant (moved out of lib/books-action.js, which is at its ceiling).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      alertBankFirst(store, actor): one access_events row per grant; a row that cannot be written refuses the write
 * CALLED BY middleware/books-grant.js, through lib/books-action.js
 * FLOW      a row for this grant exists → nothing · else write it · not written → refused, so nothing is posted unrecorded
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
'use strict';
const { record } = require('./access-events');

/**
 * the owner's record of an adviser's FIRST bank write under a grant (l16 adviser-bank): the same access_events row as the first delegated journal ('books_delegated_first'), once per grant. Called by the bank write doors BEFORE the writer, so a
 * failed record refuses the write (nothing is posted unrecorded); the owner's Who-looked page also shows each call (books_access_log).
 */
async function alertBankFirst(store, actor) {
  return require('./books-action').asStore(store, async (handle) => { /* the same wrap as every action read: a missing table is the typed refusal */
    const prior = await handle.query("SELECT 1 FROM access_events WHERE entity_id = $1 AND action = 'books_delegated_first' AND after_value ->> 'grant_id' = $2 LIMIT 1", [store, String(actor.grant_id)]);
    if (prior.rows.length) return;
    const written = await record((sql, params) => handle.query(sql, params), { entity_id: store, subject_identity_id: actor.identity_id, action: 'books_delegated_first', before: null, after: { kind: 'bank', grant_id: actor.grant_id, posted_by: actor.name || null, firm: actor.firm_name || null }, changed_by: actor.identity_id, reason: 'bank lines added by ' + (actor.name || 'the adviser') + ' under delegation ' + actor.grant_id });
    if (!written) throw require('./books-action').refusal('ACTION_ALERT_NOT_RECORDED', 503, 'We could not record this for the owner, so nothing was posted. Try again.');
  });
}
module.exports = { alertBankFirst };
