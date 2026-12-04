/**
 * party-key.js — ONE KEY FOR A PARTY ON AN EDIT, AND THE SHOP'S OWN NAME FOR A CUSTOMER (BW-05 / BW-06)
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      listIdOf (the list id or the party_id, shop-scoped) · ownNameOf (a customer's `name`, stored as the nickname)
 * CALLED BY lib/party-fields.js patch · saveOwn · clean
 * FLOW      patch / saveOwn ──▶ listIdOf · clean ──▶ ownNameOf
 * CARD      04-crm/crm-party-list
 */
'use strict';
/** the two list sides: table, list-row id column and party id column (one definition; lib/party-fields re-exports it) */
const SIDES = {
  customer: { table: 'customer_list', idCol: 'customer_list_id', partyCol: 'customer_identity_id' },
  supplier: { table: 'supplier_list', idCol: 'supplier_list_id', partyCol: 'supplier_entity_id' }
};
/** the SQL test "this row is that party" for a bind placeholder: its list-row id OR its party_id (the ONE key rule; listIdOf and the groups UPDATE both use it) */
const keyIs = (sideDef, placeholder) => `(${sideDef.idCol} = ${placeholder} OR ${sideDef.partyCol} = ${placeholder})`;
/**
 * BW-06 · ONE key for a party: the list-row id OR the party_id every screen hands around (customer_identity_id / supplier_entity_id), scoped to the shop.
 * → the list-row id, or the id as given when it names nothing (the caller then answers 404 as before).
 */
async function listIdOf(db, owner, sideDef, id) {
  const found = await db.query(`SELECT ${sideDef.idCol} AS list_id FROM ${sideDef.table} WHERE owner_entity_id = $1 AND ${keyIs(sideDef, '$2')} ORDER BY (${sideDef.idCol} = $2) DESC LIMIT 1`, [owner, id]);
  return (found.rows[0] && found.rows[0].list_id) || id;
}
/** BW-05: a customer's `name` is the shop's own name for them — kept as the nickname (shown first on every screen, never touching the identity's display_name, which is the other business's own); a `name` may not be empty */
function ownNameOf(body, storedText, badRequest) {
  const typed = 'name' in body ? body.name : body.nickname;
  if ('name' in body && !String(typed == null ? '' : typed).trim()) throw badRequest('A customer needs a name.');
  return storedText(typed, 80, 'name' in body ? 'The name' : 'The nickname'); /* the nickname's own words stay as they were (frozen answers) */
}
/**
 * ⭐ ONE name for a party row, two rules (BW-04; Athi 4 Dec): on a SCREEN the shop's own name leads — nickname, else name, else display_name (web `partyNameOf`, same order);
 * on a DOCUMENT that goes out (payment advice, party statement) the registered name leads — name, else display_name, else nickname (`{ for: 'document' }`). null when none.
 */
const partyName = (row, opt) => {
  if (!row) return null;
  const order = opt && opt.for === 'document' ? [row.name, row.display_name, row.nickname] : [row.nickname, row.name, row.display_name];
  return order.find(Boolean) || null;
};
module.exports = { SIDES, keyIs, listIdOf, ownNameOf, partyName };
