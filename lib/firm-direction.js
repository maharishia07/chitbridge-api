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

const FIRM_FLAGS_SQL = `SELECT upper(a.bridge_id) AS bridge_key, ${firmSql('a')} AS firm FROM identities a WHERE a.identity_type = 'entity' AND upper(a.bridge_id) = ANY($1::text[])`;
const keyOf = (node) => (node && node.bridge_id ? String(node.bridge_id).toUpperCase() : null);

/** firmEnds(query, nodes) → Set of the nodes' upper-case bridge ids that are a firm (ONE read of the firm rule; a node with no identity here is no firm) */
async function firmEnds(query, nodes) {
  const { rows } = await query(FIRM_FLAGS_SQL, [nodes.map(keyOf).filter(Boolean)]);
  return new Set(rows.filter((row) => row.firm === true).map((row) => row.bridge_key));
}
/** turnedOf(parentIsFirm, childIsFirm) → true when the ends must be turned: the firm is the child and the other is not a firm; pure */
const turnedOf = (parentIsFirm, childIsFirm) => childIsFirm && !parentIsFirm;

/** orient(query, { type, parent, child }) → { parent, child, turned }: for an agency ask the firm is the parent; both or neither a firm leaves the ask as sent */
async function orient(query, { parent, child }) {
  const firms = await firmEnds(query, [parent, child]);
  if (!turnedOf(firms.has(keyOf(parent)), firms.has(keyOf(child)))) return { parent, child, turned: false };
  return { parent: child, child: parent, turned: true };
}

/**
 * reversedOf(query, entityId) → the agency connections of THIS business that run the wrong way: it is the parent and the other end is a firm while it is not.
 * Read through the caller's own binding, the other business's name and bridge id only. Rows: { edge_id, name, bridge_id, state }
 */
async function reversedOf(query, entityId) {
  const { rows } = await query(
    `SELECT e.id AS edge_id, e.state, o.name, o.bridge_id
       FROM identities mi
       JOIN cb_entity me ON me.bridge_id = mi.bridge_id
       JOIN cb_edge e ON e.parent_id = me.id AND e.type = 'agency' AND e.state IN ('active','suspended')
       JOIN cb_entity o ON o.id = e.child_id
       JOIN identities oi ON oi.bridge_id = o.bridge_id AND oi.identity_type = 'entity'
      WHERE mi.identity_id = $1 AND mi.identity_type = 'entity'
        AND NOT ${firmSql('mi')} AND ${firmSql('oi')}
      ORDER BY e.created_at DESC LIMIT 50`,
    [entityId]
  );
  return rows;
}
module.exports = { orient, firmEnds, turnedOf, reversedOf };
