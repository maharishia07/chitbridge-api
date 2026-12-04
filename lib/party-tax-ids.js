/* lib/party-tax-ids.js — a party's stored tax ids, read and chosen: the shop's own record (party_tax_id) first
   OWNER     cb-crm
   OWNS      taxIdsByParty(db, owner, ids) → Map(party_id → [{ scheme, value }]) · gstinOf(taxIds, theirs) → the ONE reading of a party's GSTIN
   FLOW      party_tax_id → taxIdsByParty → gstinOf (the shop's own GSTIN wins, else the number the party identity carries, else null)
   CARD      11-crm-and-marketing/parties-one-record-timeline-interactions
   RISK      personal-data
   CALLED BY lib/party-fields.js (re-exports both) · lib/bank-open.js (the Bank sheet's supplier-GSTIN default)
*/
'use strict';

/** a read that may fail before its table exists: the fallback answers instead (the one savepoint helper of the db layer) */
function trySavepoint(db, fn, fallback) {
  return require('../db').trySavepoint(db, fn, fallback);
}
/** the stored tax ids of these parties, as Map pid -> [{ scheme, value }] (empty when the read failed) */
async function taxIdsByParty(db, owner, ids) {
  const stored = await trySavepoint(db, () => db.query(`SELECT party_id, scheme, value FROM party_tax_id WHERE owner_entity_id = $1 AND party_id = ANY($2::uuid[])`, [owner, ids]), { rows: [] });
  const taxBy = new Map();
  stored.rows.forEach((item) => {
    const k = String(item.party_id);
    if (!taxBy.has(k)) taxBy.set(k, []);
    taxBy.get(k).push({ scheme: item.scheme, value: item.value });
  });
  return taxBy;
}
/** the GSTIN in one party's stored tax ids (the shop's own record, `party_tax_id`), else the number the party's identity itself carries (`theirs`), else null: the ONE reading of a party's GSTIN (FIELDS: gstin) */
function gstinOf(taxIds, theirs) {
  const held = (taxIds || []).find((item) => item.scheme === 'GSTIN' && item.value);
  return held ? held.value : theirs || null;
}

module.exports = { taxIdsByParty, gstinOf };
