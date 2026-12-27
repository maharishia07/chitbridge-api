'use strict';
/**
 * @stage tested
 * lib/network-tree.js — WHERE A BUSINESS SITS IN A TREE (NET-93): a loop is refused, and a member's branch moves under its new parent.
 * OWNER     cb-network
 * RISK      access
 * OWNS      treeDoor(door) → { refuseCycle, reRootGuard, joinTree }
 * CALLED BY src/services/network.js (the ask, the approval and the disconnect)
 * FLOW      both ends read → is the parent inside the child's own tree (409 CYCLE) → the one consented door through the root-immutable trigger → the child and its subtree moved
 * CARD      04-network/connections-and-invitations
 * The service hands in its own error maker and readers, so there is one reader of a node and no cycle between the two files.
 */
/**
 * NET-93 · the ONE tree-place check, read by the ask (fail early, nothing saved) and by approve (the safety): is the parent already inside the child's own tree
 * (a business cannot become the child of its own member)? Throws 409 CYCLE in a plain sentence; answers { deep }: the child is itself inside another tree.
 */
async function refuseCycle({ err }, client, parent, child) {
  const {
    rows: [{ bad, deep }]
  } = await client.query(`select (($1::ltree) <@ ($2::ltree)) as bad, nlevel($2::ltree) > 1 as deep`, [parent.path, child.path]);
  if (bad) throw err(409, 'That would put a network under one of its own members, which loops. Nothing was saved.', 'CYCLE');
  return { deep };
}
/**
 * NET-93 · the ONE door through b843's root-immutable trigger (opened by b848). Joining a network (approve a governance edge) and leaving it (disconnect)
 * move a whole subtree to another root, which the trigger refuses unless this transaction names the business's OWN root (its label) in cb.net_reroot.
 * Called only after the edge's rule (mayAct: the child consented, or a party disconnects); the setting lasts for this transaction alone.
 * Before b843 and b848 are run the setting is simply never read, so this is safe on a database without the trigger.
 */
async function reRootGuard(dbClient, ownPath) {
  await dbClient.query(`select set_config('cb.net_reroot', subpath($1::ltree, 0, 1)::text, true)`, [ownPath]);
}
/** approve, tree edge: the child (a claimed root with no live parent) and its subtree move under the parent; a cycle or a node already inside a tree is a 409 with its code */
async function joinTree({ err, getById, hasLiveParent }, dbClient, edge) {
  const parent = await getById(edge.parent_id, dbClient);
  const {
    rows: [child]
  } = await dbClient.query(`select * from cb_entity where id=$1 for update`, [edge.child_id]);
  if (!child.claimed) throw err(409, 'child is an unclaimed stub — cannot consent', 'UNCLAIMED');
  if (await hasLiveParent(child.id, dbClient)) throw err(409, 'child already in a network (tree-only)', 'HAS_PARENT');
  const { deep } = await refuseCycle({ err }, dbClient, parent, child);
  // NET-93: only a business that is its own network can join one; a node already inside a tree (a stale edge) never walks out of it by this door
  if (deep) throw err(409, 'child already in a network (tree-only)', 'HAS_PARENT');
  await reRootGuard(dbClient, child.path);
  await dbClient.query(
    `update cb_entity set path = ($1::ltree) || subpath(path, nlevel($2::ltree)-1)
     where path <@ ($2::ltree)`,
    [parent.path, child.path]
  );
}
/** treeDoor({ err, getById, hasLiveParent }) → { refuseCycle, reRootGuard, joinTree }, each bound to the caller's error maker and readers */
function treeDoor(door) {
  return { refuseCycle: refuseCycle.bind(null, door), reRootGuard, joinTree: joinTree.bind(null, door) };
}
module.exports = { treeDoor };
