'use strict';
/*
 * lib/folded-clearances.js - ORDER-BINDING: the sender's HELD clearances, copied onto a chit as it is sent (a frozen snapshot; an old chit is never written again).
 * OWNS      foldedClearancesOf(sender_id) → { folded_at, items } | null
 * CALLED BY routes/chits.js (the send steps)
 * FLOW      lib/readiness ──▶ only what it says is held (gathered, or expiring) ──▶ standard, document, title, assurance rung and days ──▶ the buyer's copy
 * OWNER     cb-compliance
 * RISK      trust: a buyer must never be shown a paper as held that has no standing
 * CARD      23-compliance-trade-and-attestation/trade-readiness
 */
const cbLog = require('./logger');

/** the buyer sees, on THIS order, the supplier's clearances met and their rung; best effort, it never blocks the send */
async function foldedClearancesOf(sender_id) {
  let folded_clearances = null;
  try {
    const readiness = await require('./readiness').resolveReadiness(sender_id);
    const held = (readiness.clearances || [])
      .filter((item) => item.status === 'gathered' || item.status === 'expiring')
      .map((item) => ({
        standard: item.standard,
        doc: item.doc,
        title: item.title,
        rung: item.rung,
        valid_until: item.valid_until || null,
        verified_at: item.verified_at || null,
        verified_by: item.verified_by || null
      }));
    if (held.length) folded_clearances = { folded_at: new Date().toISOString(), items: held };
  } catch (e) {
    cbLog.fellBack('chits: the helper failed — carried on without it', e); /* best-effort */
  }
  return folded_clearances;
}
module.exports = foldedClearancesOf;
