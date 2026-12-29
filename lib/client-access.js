'use strict';
/**
 * @stage tested
 * lib/client-access.js — a firm asks a business for access to its books, and the owner's one yes connects and gives it (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      CHOICES · accessAsk(ask) and askedOf(input, typed) → what is stored on the ask · asSeenBy(row, nodeId) · shownAccess(asked, askedAt) → what both ends are shown · refuseUnlessFirmAsks(query, ends) · shownTo(edge) → the answer the asker may see · yesWithAccess(owner, by, askId, body) → the grant
 * CALLED BY src/services/network.js requestConnect (accessAsk) and connections (asSeenBy) · lib/connect-asks.js (shownAccess) · src/routes/network.js (shownTo) · routes/books-grants.js POST / with ask_id (yesWithAccess)
 * FLOW      the firm sends access {may, costs} with its ask → stored once on the edge (cb_edge.asked, b983), never updated → the owner reads it on the ask → Give access, filled → one press: ONE transaction bound to the owner:
 *           the connection is approved (approveOn) and the grant written (giveOn) with exactly what the owner's page sent; any refusal leaves the ask waiting and no grant
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * ⚠️ Approving an ask never gives access: access is only what the owner sends to the grant door, so a button that shows no access cannot grant any.
 */

const { firmEnds } = require('./firm-direction');
const { boundRead } = require('./bound-read');

/** post = the firm posts for the business · prepare = the firm prepares and the owner approves · look = only look */
const CHOICES = {
  post: { preset: 'adviser', posting: 'adviser_posts' },
  prepare: { preset: 'adviser', posting: 'owner_approves' },
  look: { preset: 'auditor' }
};
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

/** askedOf(input, typed) → { may, costs, typed }: the two choices, each made by the firm (nothing is filled in for it), and the name it typed (all it is shown of the business before the yes) */
function askedOf(input, typed) {
  const { may, costs, ...other } = input && typeof input === 'object' ? input : {};
  if (Object.keys(other).length || !Object.prototype.hasOwnProperty.call(CHOICES, may)) throw fail(422, 'Say what you want to do in their books.', 'CLIENT_ACCESS_NEEDED');
  if (typeof costs !== 'boolean') throw fail(422, 'Say whether you need to see their costs and margins.', 'CLIENT_COSTS_NEEDED');
  return { may, costs, typed: String(typed || '').trim() };
}
/** shownAccess(asked, askedAt) → the access in the grant door's own fields; it ends the usual number of months after the ask, shown as a date */
function shownAccess(asked, askedAt) {
  if (!asked) return undefined;
  const until = new Date(askedAt);
  until.setMonth(until.getMonth() + require('./books-grant').DEFAULT_MONTHS);
  return Object.assign({ may: asked.may, can_see_costs: asked.costs, expires_at: until.toISOString() }, CHOICES[asked.may]);
}
/** refuseUnlessFirmAsks(query, { actor, parent, child }) → only an accountant firm, asking as the firm, of a business that is not a firm */
async function refuseUnlessFirmAsks(query, { actor, parent, child }) {
  const firms = await firmEnds(query, [parent, child]);
  const isFirm = (node) => firms.has(String(node.bridge_id || '').toUpperCase());
  if (String(actor.id) !== String(parent.id) || !isFirm(parent) || isFirm(child)) throw fail(403, 'Only an accountant firm can ask for access, and only to a business that is not one. Nothing was sent.', 'CLIENT_ACCESS_FIRM_ONLY');
}
/** accessAsk(ask) → what an access ask stores on its edge: an agency ask, the firm asking, a business named as typed; refused in words before anything is written */
async function accessAsk({ parent, child, type, actor, access, typed }) {
  if (type !== 'agency' || !typed) throw fail(400, 'Access is asked by an accountant, of a business named by its ChitBridge name.', 'BAD_TYPE');
  if (!(await require('./schema').hasColumn('cb_edge', 'asked'))) throw fail(503, 'Asking for access arrives after the next update. Nothing was sent.', 'CLIENT_ACCESS_NOT_SWITCHED_ON');
  const asked = askedOf(access, typed);
  await refuseUnlessFirmAsks(require('../db').query, { actor, parent, child });
  return asked;
}
/** asSeenBy(row, nodeId) → an access ask not yet answered, seen from the firm's side: the name the firm typed, never the business's own record */
function asSeenBy({ typed, ...row }, nodeId) {
  return typed && row.state === 'requested' && String(row.child_id) !== String(nodeId) ? { ...row, child_id: null, child_name: typed } : row;
}
/** shownTo(edge) → the edge as the firm that asked may see it: until the owner says yes, not which record the name it typed belongs to */
function shownTo(edge) {
  return edge && edge.asked && edge.state !== 'active' && edge.state !== 'suspended' ? { ...edge, child_id: null } : edge;
}
const IDENTITY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** the bridge id of a business, by its identity id, upper case; null for anything that is not one (the id is checked first: it becomes the read's binding) */
async function ownBridgeOf(identity) {
  if (!IDENTITY_ID.test(identity)) return null;
  const found = await boundRead(require('../db').query, identity, "SELECT bridge_id FROM identities WHERE identity_id = $1 AND identity_type = 'entity'", [identity]);
  return found.rows[0] ? String(found.rows[0].bridge_id).toUpperCase() : null;
}

/** yesWithAccess(owner, by, askId, body) → the grant: the owner's yes to a firm's ask and the access, all or nothing */
async function yesWithAccess(owner, by, askId, body) {
  const grants = require('./books-grant');
  const network = require('../src/services/network');
  if (typeof body.can_see_costs !== 'boolean') throw grants.refusal('CLIENT_COSTS_NEEDED', 422, 'Say whether they may see your costs and margins.');
  /* the grantee's own row, read under ITS binding (SEC-185): the asking firm's row is hidden from the owner until the two are connected. Compared below with the business of THIS ask */
  const granteeBridge = await ownBridgeOf(String(body.grantee));
  const yes = grants.asEntity(owner, async (transaction) => {
    const actor = await network.nodeOf(owner, {}, transaction); /* read under the owner's own binding, so it holds when identities take row security */
    const edge = (await transaction.query('SELECT parent_id, child_id, type FROM cb_edge WHERE id = $1', [askId])).rows[0];
    if (!actor || !edge || edge.type !== 'agency' || String(edge.child_id) !== String(actor.id)) throw fail(404, 'There is no such request to your business.', 'EDGE_NOT_FOUND');
    await network.approveOn(transaction, askId, actor);
    const firm = (await transaction.query('SELECT bridge_id FROM cb_entity WHERE id = $1', [edge.parent_id])).rows[0];
    if (!firm || !granteeBridge || String(firm.bridge_id).toUpperCase() !== granteeBridge) throw grants.refusal('BOOKS_GRANT_NO_PARENT', 422, 'This request is from another business.');
    const terms = await grants.giveTerms(owner, body);
    return grants.giveOn(transaction, owner, by, terms);
  });
  /* the grant door answers a refusal from its words: the connection's refusals say theirs in message */
  return yes.catch((error) => {
    if (error && error.status && !error.words) error.words = error.message;
    throw error;
  });
}

module.exports = { CHOICES, accessAsk, asSeenBy, askedOf, shownAccess, refuseUnlessFirmAsks, shownTo, yesWithAccess };
