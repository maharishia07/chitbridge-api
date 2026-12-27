/**
 * lib/books-journal-approve.js — ACC-676: a second person for every manual journal, while the switch CB_JOURNALS is on.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      waits(kind) · atOnce · firmMayPost · postOwn · refuseOwnWriter(store, first, approver) · approveByFirm(store, actor, actionId, input) → { action, entry }
 * CALLED BY lib/books-action.js (prepareAction: a firm that may post waits too; acceptAction: the writer never accepts their own) · routes/books-actions.js (POST /:id/approve)
 * FLOW      written → one `prepared` step, nothing posted → a SECOND person: of the firm where the client's grant says the firm may post (role delegated), else the client's owner (as before) → the existing
 *           settle posts it through the one writer and compares the carried and the written totals.
 *           The client's owner with NO outside firm that may post: the owner's own journal posts by the owner, as before (a default behind the switch, not yet decided by Athi).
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

/** does an outside firm hold a live access that lets it post in this client's books */
async function firmMayPost(handle, store) {
  if (!(await require('./schema').hasColumn('books_access_grant', 'posting'))) return false;
  const found = await handle.query("SELECT 1 FROM books_access_grant WHERE grantor_entity = $1 AND preset = 'adviser' AND posting = 'adviser_posts' AND revoked_at IS NULL AND expires_at > now() LIMIT 1", [store]);
  return found.rows.length > 0;
}
/** the owner alone: the owner's own journal is posted by the owner in the same transaction that wrote its first step */
async function postOwn(handle, store, actionId, owner, books) {
  const bookActions = actions();
  const first = (await bookActions.stepsOf(handle, store, actionId))[0];
  const posted = await bookActions.settle(handle, store, first, books, 'owner', owner, 'posted by the owner: no outside firm may post');
  return Object.assign(bookActions.viewOf(await bookActions.stepsOf(handle, store, actionId), true), { entry: posted });
}

/** straight after the first step, in the same transaction: the draft it came from goes; an owner with no firm that may post posts it now (the view) · else null, it waits or takes its usual road */
async function atOnce(handle, store, actionId, actor, books, draftId) {
  if (draftId) await require('./books-journal-draft').consume(handle, store, draftId, actor);
  if (!actor.ownerWriter || (await firmMayPost(handle, store))) return null;
  return postOwn(handle, store, actionId, actor, books);
}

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
  if (first.role === 'owner' && !approver.firm_entity && !(await withEntity(store, (handle) => firmMayPost(handle, store)))) return; /* the firm that could approve is gone: the owner is not left stuck */
  let same = String(first.actor_identity_id) === String(approver.identity_id);
  if (!same) {
    const [writer, other] = [await personOf(await writerEntity(store, first), first.actor_identity_id), await personOf(approver.firm_entity || store, approver.identity_id)];
    same = KEYS.some((key) => !!writer[key] && writer[key] === other[key]);
  }
  if (same) throw actions().refusal('ACTION_SELF_APPROVE', 403, 'You wrote this journal, so another person has to approve it. Nothing was posted.');
}

/** a second named person of the firm posts a waiting journal, only where the client's grant says the firm may post (and within its cap) */
async function approveByFirm(store, actor, actionId, input) {
  const bookActions = actions();
  if (!on()) throw bookActions.refusal('NOT_FOUND', 404, 'Not found');
  if (!actor.named) throw bookActions.refusal('ACTION_REVIEWER_NOT_NAMED', 403, "An approval needs a named person of the firm, not the firm's own sign-in.");
  return withEntity(store, async (handle) => {
    await bookActions.lockAction(handle, actionId);
    const steps = await bookActions.stepsOf(handle, store, actionId);
    const first = steps[0];
    if (!first || first.kind !== 'journal' || (first.grant_id != null && String(first.grant_id) !== String(actor.grant_id))) throw bookActions.refusal('NOT_FOUND', 404, 'There is no such journal.');
    await bookActions.acceptableFirst(handle, store, steps, input);
    if (!(await bookActions.delegatedFor(handle, store, actor.grant_id, first))) throw bookActions.refusal('ACTION_OWNER_ACCEPTS', 403, "This client's owner approves. The access does not let the firm post it.");
    await refuseOwnWriter(store, first, actor);
    const books = await require('./books').settingOf(handle, store);
    if (!books || !books.enabled) throw await bookActions.ledgerOffRefusal(handle, store);
    await bookActions.alertOwner(handle, store, first, actor);
    const posted = await bookActions.settle(handle, store, first, books, 'delegated', actor, 'approved by a second person of the firm');
    return { action: bookActions.viewOf(await bookActions.stepsOf(handle, store, actionId), true), entry: posted };
  });
}
module.exports = { waits, atOnce, firmMayPost, postOwn, refuseOwnWriter, approveByFirm };
