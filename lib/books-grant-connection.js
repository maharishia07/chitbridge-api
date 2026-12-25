'use strict';
/**
 * lib/books-grant-connection.js — WHAT AN ENDED CONNECTION DOES TO THE ACCESS IT CARRIED (NET-114).
 * OWNER     cb-network
 * OWNS      cutAtSql (when a grant's connection was ended: the one read rule) · endedSql / endedReasonSql (an ended grant and its words) · endingConnection (the one door a connection is ended through) · holdConnections (give() against a disconnect in flight).
 * CALLED BY lib/books-grant.js (every test of a live or ended grant) · src/services/network.js disconnect.
 * FLOW      disconnect -> endingConnection(pairs read, change, each giver bound, what lost its parent ended) · every grant read -> cutAtSql
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * RISK      security
 * ⭐ SUSPEND IS A PAUSE (the access sleeps and comes back with resume); DISCONNECT IS AN END: connecting again starts with nothing and the owner gives access anew. A connection that was never ended keeps its access.
 */
const { isGrantParentSql } = require('./network-membership');

/** covers(edge) → SQL: that edge is part of "gc is above hc" (the grantee's node, the grantor's node): a commercial or agency edge between the two, or a tree edge on the way between them (read on the paths as they are now) */
const covers = (x) => `((${x}.type <> 'governance' AND ${x}.parent_id = gc.id AND ${x}.child_id = hc.id)
          OR (${x}.type = 'governance' AND EXISTS (SELECT 1 FROM cb_entity xp, cb_entity xc WHERE xp.id = ${x}.parent_id AND xc.id = ${x}.child_id AND hc.path <@ xc.path AND xp.path <@ gc.path)))`;

/**
 * cutAtSql(alias) → the moment the connection of this grant was ENDED, or NULL. An edge of the pair was disconnected after the grant was given, and no other edge of the pair was there at that moment to carry on
 * (approved by then, not yet ended then; a paused one counts). A tree link is never "another" edge: a business has one live parent. A store built under a brand, still on its path, is not cut by the ending of a commercial or agency edge beside it. This rule also shuts the grants that
 * were already asleep on the day it shipped, with no data change. No alias = the table's own name (a statement on books_access_grant without one).
 */
function cutAtSql(alias) {
  const g = alias || 'books_access_grant';
  return `(SELECT max(e.archived_at) FROM identities gi JOIN cb_entity gc ON gc.bridge_id = gi.bridge_id, identities hi JOIN cb_entity hc ON hc.bridge_id = hi.bridge_id, cb_edge e
      WHERE gi.identity_id = ${g}.grantee_entity AND hi.identity_id = ${g}.grantor_entity AND e.state = 'disconnected' AND e.archived_at > ${g}.granted_at AND ${covers('e')}
        AND NOT EXISTS (SELECT 1 FROM cb_edge f WHERE f.id <> e.id AND f.type <> 'governance' AND f.state IN ('active', 'suspended', 'disconnected') AND ${covers('f')}
                          AND COALESCE(f.decided_at, f.created_at) <= e.archived_at AND (f.archived_at IS NULL OR f.archived_at > e.archived_at))
        AND NOT (e.type <> 'governance' AND hc.path <@ gc.path AND hc.id <> gc.id
                 AND NOT EXISTS (SELECT 1 FROM cb_edge t WHERE t.type = 'governance' AND ((t.state = 'disconnected' AND t.archived_at > ${g}.granted_at)
                                   OR (t.state IN ('active', 'suspended') AND COALESCE(t.decided_at, t.created_at) > e.archived_at)) AND ${covers('t')})))`;
}

/** endedSql(alias) → 'revoked, past its end, or its connection was ended' (a suspended edge is a PAUSE, not an end): the owner's queue withdraws actions prepared under it */
const endedSql = (alias) => '(' + alias + '.revoked_at IS NOT NULL OR ' + alias + '.expires_at <= now() OR ' + cutAtSql(alias) + ' IS NOT NULL)';
/** endedReasonSql(alias) → the words an action withdrawn under an ended grant carries (revoked first, else ran out) */
const endedReasonSql = (alias) => "CASE WHEN " + alias + ".revoked_at IS NOT NULL AND " + alias + ".revoked_at < " + alias + ".expires_at THEN 'withdrawn: grant revoked' WHEN " + cutAtSql(alias) + " IS NOT NULL THEN 'withdrawn: grant revoked' ELSE 'withdrawn: grant expired' END";
/** the day of a business is read in its zone, or its country's */
const zoneOf = (business) => business && (business.timezone || business.country);
/** the sentence of an access whose connection was ended with no row written on it (asleep before NET-114) */
const cutWords = (what, day) => what + ' ended on ' + day + ', when the connection ended.';

/** this giver's grants to any of these that were never ended, locked (the caller has bound the giver) */
async function openBetween(client, grantor, grantees) {
  return (await client.query('SELECT * FROM books_access_grant WHERE grantor_entity = $1 AND grantee_entity = ANY($2::uuid[]) AND revoked_at IS NULL FOR UPDATE', [grantor, grantees])).rows;
}

/** the edges a grant of this business can stand on (its own, and those of every node above it), held until the grant is written: a disconnect in flight is waited for, a later one waits for the grant and then sees it */
async function holdConnections(transaction, grantor) {
  await transaction.query(
    `SELECT e.id FROM identities gi JOIN cb_entity g ON g.bridge_id = gi.bridge_id JOIN cb_entity c ON c.path @> g.path JOIN cb_edge e ON e.child_id = c.id AND e.state IN ('active', 'suspended')
      WHERE gi.identity_id = $1 FOR SHARE OF e`,
    [grantor]
  );
}

/** the (giver, holder) pairs a connection can carry, read BEFORE it changes: a tree edge takes the whole branch below against every business above; a commercial or agency edge is its own two ends */
async function pairsOf(client, edge) {
  const tree = edge.type === 'governance';
  const found = await client.query(
    `SELECT hi.identity_id::text AS grantor, array_agg(DISTINCT gi.identity_id::text) AS grantees
       FROM cb_entity xp, cb_entity xc, cb_entity hc JOIN identities hi ON hi.bridge_id = hc.bridge_id AND hi.identity_type = 'entity',
            cb_entity gc JOIN identities gi ON gi.bridge_id = gc.bridge_id AND gi.identity_type = 'entity'
      WHERE xp.id = $1 AND xc.id = $2 AND ${tree ? 'hc.path <@ xc.path AND gc.path @> xp.path' : 'hc.id = xc.id AND gc.id = xp.id'}
      GROUP BY hi.identity_id`,
    [edge.parent_id, edge.child_id]
  );
  return found.rows;
}

/**
 * endingConnection(client, edge, by, change) → what change() answers. THE ONE DOOR a connection is ended through: change() disconnects the edge (and moves the branch), inside the caller's transaction;
 * then every open access the pair no longer has a parent for (a pause does not count against it) is ended with its record. Either both happen or nothing does. `by` = the business that disconnected.
 * ⚠️ Row security: only the giver's binding sees or changes a grant, and the caller's transaction binds nobody - so each giver is bound in turn; unbound, an update changes 0 rows and says nothing.
 */
async function endingConnection(client, edge, by, change) {
  const grants = require('./books-grant');
  const on = await require('./schema').hasTable('books_access_grant');
  const carried = on ? await pairsOf(client, edge) : [];
  const answer = await change();
  if (!carried.length) return answer;
  const held = (await client.query("SELECT current_setting('app.current_entity', true) AS entity")).rows[0];
  const bind = (entity) => client.query("SELECT set_config('app.current_entity', $1, true)", [entity]);
  for (const { grantor, grantees } of carried) {
    await bind(grantor);
    for (const row of await openBetween(client, grantor, grantees)) {
      const still = await client.query(`SELECT ${isGrantParentSql('$1::text', '$2::text', { pauseBlind: true })} AS parent`, [String(row.grantee_entity), grantor]);
      if (still.rows[0].parent !== true) await grants.endGrant(client, row, by, { queue: String(by) === grantor });
    }
  }
  await bind((held && held.entity) || '');
  return answer;
}

module.exports = { cutAtSql, endedSql, endedReasonSql, zoneOf, cutWords, holdConnections, endingConnection };
