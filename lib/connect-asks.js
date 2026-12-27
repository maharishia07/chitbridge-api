'use strict';
/**
 * lib/connect-asks.js — the requests to connect that wait, for ONE business
 * OWNER     cb-network
 * RISK      plain
 * OWNS      the one reader of "who asked to connect and waits for me" and "who I asked and I wait for": asksOf(entityId) → { to_me[], by_me[] } and pendingCount(entityId)
 * CALLED BY src/routes/network.js GET /asks · lib/home-facts.js card `network` (the Home Do-first door) · routes/notifications.js (the bell's own until-answered count, in the badge statement)
 * FLOW      identity → its node (cb_entity by bridge id, never made here) → cb_edge in state `requested` where the asker is the OTHER side (to_me) or this side (by_me) → one row each, with the other business's name, bridge id and country
 * CARD      04-network/connections-and-invitations
 *
 * FIRMS ONLY (coordinator ruling 28 Nov, critic item 2): only agency edges are read. A brand's (governance or commercial) invitation is NOT here: accepting a governance edge moves the shop's subtree under the brand and needs its own worded consent (backlog row).
 * DIRECTION IS PINNED: the firm is the PARENT of an agency edge (services/network refuses the reverse, FIRM_DIRECTION). `i_am` says which end this business is on: 'firm' (parent) | 'shop' (child).
 * `kind` is the code the screen branches on (never the words): 'firm' now; 'network' is kept in askView for the brand round.
 * An edge from before requested_by was recorded counts as asked by its parent (the same rule as services/network.mayAct).
 */
const { shownAccess } = require('./client-access');
const { boundRead } = require('./bound-read'); /* the identities read runs under the asking business's own binding (SEC-185): another business's country is only what its row shows to this one, else null */

const FIRM_TYPE = 'agency'; /* declared before ASK_SQL reads it */
const db = require('../db'); /* db.query carries .as: boundRead binds the one statement to the asking business */
const FIRM_EDGE_ON = `e.state = 'requested' AND e.type = '${FIRM_TYPE}' AND (e.parent_id = me.id OR e.child_id = me.id)`; /* the ONE rule of a waiting firm request: asksOf and the bell's count both read it */
/* an access ask of mine that the other side said no to and I have not closed; a take-back of my own is not one (before b983 the row has no `asked`, so none) */
const REFUSED_ON = `e.type = '${FIRM_TYPE}' AND e.state = 'declined' AND e.parent_id = me.id AND e.requested_by = me.id AND e.approved_by IS DISTINCT FROM me.id AND to_jsonb(e) ->> 'asked' IS NOT NULL AND e.archived_at IS NULL`;
/** a refused ask as its list shows it: the name I typed and when */
const refusedView = (row) => ({ edge_id: row.edge_id, name: row.asked.typed, asked_at: row.asked_at, answered_at: row.decided_at });
const ASK_LIMIT = 250; /* above the firm ask cap (200 waiting, lib/connect-caps), so no waiting request is cut from the list or the count */

/** one edge row in the shape the screen draws */
function askView(row) {
  const firmEdge = row.type === FIRM_TYPE;
  const iAm = firmEdge ? (row.i_am_parent ? 'firm' : 'shop') : row.i_am_parent ? 'brand' : 'store';
  const view = { edge_id: row.edge_id, kind: firmEdge ? 'firm' : 'network', i_am: iAm, name: row.name, bridge_id: row.bridge_id, country: row.country || null, asked_at: row.asked_at };
  if (!row.asked) return view;
  view.access = shownAccess(row.asked, row.asked_at);
  /* before the yes the firm that asked is shown the name it typed, and nothing it could look the business up by (NET-131) */
  /* the one asked is told which record to give access to: the grant door's grantee */
  return row.i_am_parent ? Object.assign(view, { name: row.asked.typed, bridge_id: null, country: null }) : Object.assign(view, { grantee: row.other_identity || null });
}
/** asksOf(entityId) → { to_me: the requests waiting for MY answer, by_me: the ones I asked and wait on, reversed: my live connections that run the wrong way }, newest first */
async function asksOf(entityId, { withReversed = true } = {}) {
  const { rows } = await boundRead(db.query, entityId, `
  SELECT e.id AS edge_id, e.type, e.state, e.created_at AS asked_at, e.decided_at, to_jsonb(e) -> 'asked' AS asked, /* b983: read as a key of the row, so the one read answers with or without the column */
         (e.parent_id = me.id) AS i_am_parent,
         (COALESCE(e.requested_by, e.parent_id) = me.id) AS by_me,
         o.name, o.bridge_id, i.country, i.identity_id AS other_identity
    FROM cb_entity me
    JOIN cb_edge e ON (${FIRM_EDGE_ON}) OR (${REFUSED_ON})
    JOIN cb_entity o ON o.id = CASE WHEN e.parent_id = me.id THEN e.child_id ELSE e.parent_id END
    LEFT JOIN identities i ON i.bridge_id = o.bridge_id AND i.identity_type = 'entity'
   WHERE me.bridge_id = (SELECT bridge_id FROM identities WHERE identity_id = $1 AND identity_type = 'entity')
   ORDER BY (e.state = 'requested') DESC, CASE WHEN e.state = 'requested' THEN e.created_at ELSE e.decided_at END DESC
   LIMIT ${ASK_LIMIT}`, [entityId]); /* one read for both lists; a waiting request is never cut for a refused one */
  const views = rows.filter((row) => row.state !== 'declined').map((row) => ({ by_me: row.by_me, view: askView(row) }));
  const reversed = !withReversed ? [] : await require('./firm-direction').reversedOf(db.query, entityId); /* my connections that run the wrong way (the firm is the child): the screen offers Undo */
  const refused = rows.filter((row) => row.state === 'declined').map(refusedView);
  return { to_me: views.filter((item) => !item.by_me).map((item) => item.view), by_me: views.filter((item) => item.by_me).map((item) => item.view), reversed, refused };
}
/**
 * the bell's own count, as ONE scalar column of the badge statement (no extra trip on the busiest poll): the firm requests waiting for this OWNER's answer, counted until they are answered (the "seen" mark never clears them).
 * The SAME edge rule as asksOf (FIRM_EDGE_ON), read through the caller's own identity `$1`. A staff seat and a key get nothing (mayAnswer false): ''.
 */
function badgeAsksSql(mayAnswer) {
  if (!mayAnswer) return '';
  return `, (SELECT count(*)::int FROM cb_entity me JOIN cb_edge e ON ${FIRM_EDGE_ON} WHERE me.bridge_id = (SELECT bridge_id FROM identities WHERE identity_id = $1 AND identity_type = 'entity') AND COALESCE(e.requested_by, e.parent_id) <> me.id) AS asks`;
}
/** how many requests wait for this business's answer (the Home door and the bell's dot): a request is a need until it is answered, so it is never "seen" away */
async function pendingCount(entityId) {
  return (await asksOf(entityId, { withReversed: false })).to_me.length;
}
module.exports = { asksOf, pendingCount, badgeAsksSql, FIRM_TYPE };
