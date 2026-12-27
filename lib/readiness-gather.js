'use strict';
/*
 * lib/readiness-gather.js - the one write of a gathered clearance (entity_compliance), with its history.
 * OWNS      gatherDocument(entity_id, paper) → { dropped } (a reference was given that could not be kept)
 * CALLED BY lib/readiness (which re-exports it)
 * FLOW      a gathered paper ──▶ its reference proved as the shop's own ──▶ the earlier record kept ──▶ one upsert
 * OWNER     cb-compliance
 * RISK      trust: a check stays only on the number it was made on (CMP-62)
 * CARD      23-compliance-trade-and-attestation/trade-readiness
 */
const { withEntity } = require('../db');
const log = require('./logger'); /* a missing history table is said once per save */

/** the evidence reference as it may be kept (SEC-102): a UUID-shaped one must be a chit this shop holds, else it is dropped. A read that fails refuses the save: nothing is changed */
async function ownedRef(entity_id, evidence_ref) {
  // T4 (reviewer 2026-07-13) — `documented` must mean a REAL evidence chit owned by this entity, not just a UUID-shaped string.
  const ref = evidence_ref || null;
  if (!ref || !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(ref))) return ref;
  try {
    const statusCheck = await withEntity(entity_id, (handle) => handle.query('SELECT 1 FROM chit_status WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [ref, entity_id])); /* SEC-102: owned = THIS shop's copy, said in the query, not left to RLS */
    return statusCheck.rows.length ? ref : null; // no owned chit behind it → not a document on the rail
  } catch (e) {
    throw require('./paper-history').notRead(e); /* SEC-102: FAIL CLOSED - a check that could not run proves nothing, so nothing is written */
  }
}
/** the statuses readiness counts as met (lib/readiness summarize) */
const MET_STATUSES = ['gathered', 'expiring'];
/** the row to write. CMP-64: a reference that was given and could not be kept leaves no standing - no met status, no check */
function rowOf({ status, evidence_ref, valid_until }, ref, checked) {
  const dropped = Boolean(evidence_ref) && !ref;
  const asked = status || 'gathered';
  return { dropped, status: dropped && MET_STATUSES.includes(asked) ? 'pending' : asked, evidence_ref: ref, valid_until: valid_until || null, verification: dropped ? {} : checked };
}
// gatherDocument — record/refresh a gathered clearance for the acting entity.
async function gatherDocument(entity_id, { standard_key, doc_key, evidence_ref, valid_until, status, verification, trusted, seen }) {
  if (!standard_key || !doc_key) {
    const e = new Error('standard_key and doc_key required');
    e.status = 400;
    throw e;
  }
  // T1 (reviewer 2026-07-13) — defense in depth: the verification stamp is the PLATFORM's attestation. Only a TRUSTED
  // caller (the /verify path) may assert 'registry'/'attested'. Any untrusted verification claiming those is dropped,
  // so rungOf() can never mint 'verified'/'attested' from an entity's own write, even if a future caller forgets.
  let checked = verification || {};
  if (!trusted && (checked.method === 'registry' || checked.method === 'attested')) checked = {};
  const ref = await ownedRef(entity_id, evidence_ref);
  const History = require('./paper-history');
  const kept = await History.there();
  if (!kept) log.warn('readiness: no history could be kept of this paper, the history table is not in this database (b974)', { entity_id });
  const next = rowOf({ status, evidence_ref, valid_until }, ref, checked);
  await withEntity(entity_id, async (handle) => {
    /* `seen`: only paper-history's put-back gives it */
    if (seen !== undefined) await History.unmoved(handle, entity_id, { standard_key, doc_key }, seen);
    if (kept) await History.keep(handle, entity_id, { standard_key, doc_key }, next); /* CMP-62: the row as it stands, in the same transaction */
    return handle.query(
      `INSERT INTO entity_compliance (entity_id, standard_key, doc_key, status, evidence_ref, valid_until, verification)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT (entity_id, standard_key, doc_key)
       DO UPDATE SET status = EXCLUDED.status, evidence_ref = EXCLUDED.evidence_ref, valid_until = EXCLUDED.valid_until,
         /* CMP-62: a check belongs to the number or document it was made on. A new one with no check of its own drops it; the same one saved again keeps it */
         verification = CASE WHEN EXCLUDED.verification <> '{}'::jsonb THEN EXCLUDED.verification
           WHEN EXCLUDED.evidence_ref IS NOT DISTINCT FROM entity_compliance.evidence_ref THEN entity_compliance.verification ELSE '{}'::jsonb END,
         gathered_at = now()`,
      [entity_id, standard_key, doc_key, next.status, next.evidence_ref, next.valid_until, JSON.stringify(next.verification)]
    );
  });
  return { dropped: next.dropped };
}

module.exports = { gatherDocument };
