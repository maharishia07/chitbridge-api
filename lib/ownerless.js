'use strict';
/* lib/ownerless.js — is a shared-table row a platform seed with no owning shop? The one answer.
   OWNER     cb-db
   OWNS      ownerless(row): true when the row exists and names no owner (owner_entity_id empty). No shop, and not the root, changes such a row through the api: b954 drops the claim arms.
   FLOW      row (or none) → ownerless(row) → true | false
   CARD      28-platform-and-operations/rls-census
   RISK      security
   CALLED BY lib/assist-parts.js (sourceRefusal) · lib/container.js (authorContainer)
*/
/** true when the row exists and names no owner; a missing row is not ownerless, it is absent */
const ownerless = (row) => !!row && !row.owner_entity_id;
module.exports = { ownerless };
