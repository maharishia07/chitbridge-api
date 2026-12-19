'use strict';
// OWNS      ownerless(row): is this shared-table row a platform seed with no owning shop (owner_entity_id empty)? The ONE answer; no shop may change such a row (b954 drops the claim arms).
// CALLED BY lib/assist-parts.js (sourceRefusal) · lib/container.js (authorContainer)
// FLOW      row → ownerless(row) → true | false
// CARD      28-platform-and-operations/rls-census
/** true when the row exists and names no owner */
const ownerless = (row) => !!row && !row.owner_entity_id;
module.exports = { ownerless };
