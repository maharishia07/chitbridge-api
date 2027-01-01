'use strict';
/**
 * lib/token-claims.js — WHAT A TOKEN SAYS ABOUT A PERSON WHO ACTS FOR A PARENT SHOP: the parent's name and, for a co-assist, the access level.
 * OWNS      parentClaims (the parent claims of a sign-in token) · readOwnLevel (hat and access_level, when the sign-in lookup did not carry them)
 * CALLED BY lib/identity-auth.js issueToken
 * FLOW      issueToken ──▶ parentClaims ──▶ (a co-assist without a level) readOwnLevel ──▶ parent's name ──▶ claims added to the token
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      security
 */
const { boundRead } = require('./bound-read');
const access = require('./access');
const log = require('./logger');

const FELL_BACK = 'identity-auth issueToken: the read failed — carried on without it';

/* ⚠️ THE SIGN-IN LOOKUP (IDENTITY_COLS) CARRIES NO hat / access_level — so the claim read "editor" for every co-assist (the real
   walk FX-L2C saw a viewer's page live while the server refused). One guarded read, actors only, only when the row lacks the level;
   pre-b173 the column is absent and the hat alone decides (lib/access.FROM_HAT). The identity row is widened in place, so
   personShape() after this says the same level. A failed read still issues the token: the claim falls back to the hat, the server decides on the row. */
async function readOwnLevel(query, identity) {
  try {
    const hasLevel = await require('./schema').hasColumn('identities', 'access_level');
    const ownRow = await boundRead(query, identity.identity_id, `SELECT hat${hasLevel ? ', access_level' : ''} FROM identities WHERE identity_id = $1`, [identity.identity_id]);
    if (!ownRow.rows[0]) return;
    identity.hat = ownRow.rows[0].hat;
    if (hasLevel) identity.access_level = ownRow.rows[0].access_level;
  } catch (e) {
    log.fellBack(FELL_BACK, e);
  }
}

/** the parent's name and bridge id; unknown when the read fails (the screen cannot NAME the shop until the next read) */
async function parentNames(query, identity) {
  try {
    const parent = await boundRead(query, identity.parent_entity_id, 'SELECT display_name, bridge_id FROM identities WHERE identity_id = $1', [identity.parent_entity_id]);
    if (parent.rows[0]) return parent.rows[0];
  } catch (e) {
    log.fellBack(FELL_BACK, e);
  }
  return { display_name: null, bridge_id: null };
}

/* ⭐ access_level IN THE TOKEN (FX-L2C): CB CRM greys + Add lead / Move to… / Log from this claim; the server still decides each
   write on the ROW (middleware/auth.js re-reads it per request), so a stale claim after a PATCH can only grey too little, never allow */
const actorClaims = (identity) => ({ actor_key: identity.actor_key, actor_role: identity.actor_role, actor_type: identity.actor_type, access_level: access.levelOf(identity) });

/** the claims of a person who acts for a parent shop */
async function parentClaims(query, identity) {
  const isActor = identity.identity_type === 'actor';
  if (isActor && identity.access_level === undefined) await readOwnLevel(query, identity);
  const parent = await parentNames(query, identity);
  return Object.assign(isActor ? actorClaims(identity) : {}, {
    parent_entity_id: identity.parent_entity_id,
    parent_entity_name: parent.display_name,
    parent_bridge_id: parent.bridge_id
  });
}

module.exports = { parentClaims, readOwnLevel };
