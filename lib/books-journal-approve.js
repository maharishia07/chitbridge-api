/**
 * lib/books-journal-approve.js — ACC-676: a second person for every manual journal, while the switch CB_JOURNALS is on.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      waits(kind) · refuseOwnWriter(store, first, approver) · approveByFirm(store, actor, actionId, input) → { action, entry }
 * CALLED BY lib/books-action.js (prepareAction: a firm that may post waits too; acceptAction: the writer never accepts their own) · routes/books-actions.js (POST /:id/approve)
 * FLOW      written → one `prepared` step, nothing posted → a SECOND person: of the firm where the client's grant says the firm may post (role delegated), else the client's owner (as before) → the existing
 *           settle posts it through the one writer and compares the carried and the written totals.
 *           The writer never approves their own, also with two seats: the same identity, or two identities with one e-mail, sign-in id or phone, each read in the entity it belongs to.
 *           An amount limit is the grant's posting cap (books-action.delegatedFor): above it the owner accepts.
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
'use strict';
const { withEntity, queryAs } = require('../db');

const actions = () => require('./books-action'); /* the one set of steps, totals and writer */
const on = () => require('./books-journal-list').on();
/** does this kind wait for a second person, whoever writes it */
const waits = (kind) => on() && kind === 'journal';

const KEYS = ['email', 'user_id', 'phone'];
async function personOf(entity, identityId) {
  const found = await queryAs(entity, 'SELECT lower(btrim(email)) AS email, lower(user_id) AS user_id, phone FROM identities WHERE identity_id = $1', [identityId]);
  return found.rows[0] || {};
}
/** where the writer's identity lives: the firm of the grant it was written under, else the client itself */
async function writerEntity(store, first) {
  if (first.grant_id == null) return store;
  const found = await withEntity(store, (handle) => handle.query('SELECT grantee_entity FROM books_access_grant WHERE grant_id = $1 AND grantor_entity = $2', [first.grant_id, store]));
  return found.rows[0] ? found.rows[0].grantee_entity : store;
}

/** refused when the one approving is the one who wrote it. approver = { identity_id, firm_entity? } */
async function refuseOwnWriter(store, first, approver) {
  if (!waits(first.kind)) return;
  let same = String(first.actor_identity_id) === String(approver.identity_id);
  if (!same) {
    const [writer, other] = [await personOf(await writerEntity(store, first), first.actor_identity_id), await personOf(approver.firm_entity || store, approver.identity_id)];
    same = KEYS.some((key) => !!writer[key] && writer[key] === other[key]);
  }
  if (same) throw actions().refusal('ACTION_SELF_APPROVE', 403, 'You wrote this journal, so another person has to approve it. Nothing was posted.');
}

/** a second named person of the firm posts a waiting journal, only where the client's grant says the firm may post (and within its cap) */
async function approveByFirm(store, actor, actionId, input) {
  const A = actions();
  if (!on()) throw A.refusal('NOT_FOUND', 404, 'Not found');
  if (!actor.named) throw A.refusal('ACTION_REVIEWER_NOT_NAMED', 403, "An approval needs a named person of the firm, not the firm's own sign-in.");
  return withEntity(store, async (handle) => {
    await A.lockAction(handle, actionId);
    const steps = await A.stepsOf(handle, store, actionId);
    const first = steps[0];
    if (!first || first.kind !== 'journal' || (first.grant_id != null && String(first.grant_id) !== String(actor.grant_id))) throw A.refusal('NOT_FOUND', 404, 'There is no such journal.');
    await A.acceptableFirst(handle, store, steps, input);
    if (!(await A.delegatedFor(handle, store, actor.grant_id, first))) throw A.refusal('ACTION_OWNER_ACCEPTS', 403, "This client's owner approves. The access does not let the firm post it.");
    await refuseOwnWriter(store, first, actor);
    const books = await require('./books').settingOf(handle, store);
    if (!books || !books.enabled) throw await A.ledgerOffRefusal(handle, store);
    await A.alertOwner(handle, store, first, actor);
    const posted = await A.settle(handle, store, first, books, 'delegated', actor, 'approved by a second person of the firm');
    return { action: A.viewOf(await A.stepsOf(handle, store, actionId), true), entry: posted };
  });
}
module.exports = { waits, refuseOwnWriter, approveByFirm };
