'use strict';
/**
 * @stage tested
 * lib/firm-direction.js — a firm and its client are joined by ONE edge, the firm always the parent, whichever of the two starts the ask
 * OWNER     cb-network
 * RISK      access (an agency edge is the door a books grant is given through: lib/network-membership isGrantParentSql reads parent -> child)
 * OWNS      orient(query, { type, parent, child }) → { parent, child, turned } (the two ends of an agency ask, the firm put first) · firmEnds(query, nodes) (which of the nodes are a firm) · reversedOf(entityId) (the edges of mine that run the wrong way)
 * CALLED BY src/services/network.js requestConnect (type agency only) · lib/connect-asks.js asksOf (`reversed`) · tests/firm-direction.test.cjs
 * FLOW      one read of the ONE firm rule (lib/people firmSql) for both ends → exactly one end is a firm and it is the child: the two ends are turned round (the ask is still made by the same actor and the other side still accepts) → anything else is left as sent
 * CARD      04-network/connections-and-invitations
 *
 * WHY       23 Dec rehearsal: a firm owner pressed the Requests page's own "Ask to connect" (written for a shop asking its firm) and the shop became the parent. The shop accepted, could not give access
 *           ("connect your bookkeeper first": it has no parent) and the firm could not ask the other way (FIRM_DIRECTION). The direction is now the server's, not the button's.
 * TWO FIRMS OR NONE: nothing says which is the firm, so the ask stays as sent and lib/connect-caps refuseFirmAsk keeps its own reverse-pair refusal.
 */
const { firmSql } = require('./people');

const { boundEach, boundRead } = require('./bound-read');
const IDENTITY_SQL = "SELECT upper(bridge_id) AS bridge_key, identity_id FROM identities WHERE identity_type = 'entity' AND upper(bridge_id) = ANY($1::text[])";
const FIRM_SQL = `SELECT a.identity_id, ${firmSql('a')} AS firm FROM identities a WHERE a.identity_id = $1`; /* the grants and the constitution are rows of the business itself: read under ITS binding, never the shared pool's (RLS answers nothing there) */
const keyOf = (node) => (node && node.bridge_id ? String(node.bridge_id).toUpperCase() : null);

/** firmEnds(query, nodes) → Set of the nodes' upper-case bridge ids that are a firm (the ONE firm rule, each business read under its own binding; a node with no identity here is no firm) */
async function firmEnds(query, nodes) {
  const { rows = [] } = (await query(IDENTITY_SQL, [nodes.map(keyOf).filter(Boolean)])) || {};
  const ids = rows.map((row) => row.identity_id);
  const answered = ids.length ? await boundEach(query, ids, FIRM_SQL, (id) => [id], [ids[0]]) : null;
  const answers = (answered && answered.rows) || []; /* ONE trip however many ends: each statement under its own binding */
  const firmIds = new Set(answers.filter((answer) => answer.firm === true).map((answer) => String(answer.identity_id)));
  return new Set(rows.filter((row) => firmIds.has(String(row.identity_id))).map((row) => row.bridge_key));
}
/** turnedOf(parentIsFirm, childIsFirm) → true when the ends must be turned: the firm is the child and the other is not a firm; pure */
const turnedOf = (parentIsFirm, childIsFirm) => childIsFirm && !parentIsFirm;

/** orient(query, { type, parent, child }) → { parent, child, turned }: for an agency ask the firm is the parent; both or neither a firm leaves the ask as sent */
async function orient(query, { type, parent, child }) {
  if (type !== 'agency') return { parent, child, turned: false }; /* a brand's invitation keeps the ends it was sent with */
  const firms = await firmEnds(query, [parent, child]);
  if (!turnedOf(firms.has(keyOf(parent)), firms.has(keyOf(child)))) return { parent, child, turned: false };
  return { parent: child, child: parent, turned: true };
}

/**
 * reversedOf(query, entityId) → the agency connections of THIS business that run the wrong way: it is the parent and the other end is a firm while it is not.
 * `query` is the database's own (it carries .as): my edges are read under MY binding, each end's firm test under ITS binding. The other business's name and bridge id only. Rows: { edge_id, state, name, bridge_id }
 */
async function reversedOf(query, entityId) {
  const { rows = [] } = (await boundRead(query, entityId,
    `SELECT e.id AS edge_id, e.state, o.name, o.bridge_id, mi.bridge_id AS my_bridge
       FROM identities mi
       JOIN cb_entity me ON me.bridge_id = mi.bridge_id
       JOIN cb_edge e ON e.parent_id = me.id AND e.type = 'agency' AND e.state IN ('active','suspended')
       JOIN cb_entity o ON o.id = e.child_id
      WHERE mi.identity_id = $1 AND mi.identity_type = 'entity'
      ORDER BY e.created_at DESC LIMIT 50`, [entityId])) || {};
  if (!rows.length) return [];
  const firms = await firmEnds(query, [{ bridge_id: rows[0].my_bridge }].concat(rows)); /* me and every other end, ONE read of the firm rule */
  if (firms.has(keyOf({ bridge_id: rows[0].my_bridge }))) return [];
  return rows.filter((row) => firms.has(keyOf(row))).map((row) => ({ edge_id: row.edge_id, state: row.state, name: row.name, bridge_id: row.bridge_id }));
}
module.exports = { orient, firmEnds, turnedOf, reversedOf };
