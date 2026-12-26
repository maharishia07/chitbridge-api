'use strict';
// CALLED BY lib/books-todo todo() (the rows of kind paper_renew)
// @stage-note [COMPLIANCE] a paper to renew, on the To do
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/books-todo-papers.js - one To do row for each paper the shop holds that is expired or to be renewed soon (lib/days-left decides).
 * OWNS      addPapers(addRow, entity, shopDay, owner)
 * FLOW      entity_compliance rows of a met or expired paper with a last valid day ──▶ lib/days-left paperState ──▶ a row per paper, its button opening the upload box for that paper
 * OWNER     cb-compliance
 * RISK      a reminder that does not show lets a licence lapse
 */
const { withEntity } = require('../db');
const { paperState } = require('./days-left');
const Engines = require('./books-engines');
const log = require('./logger');

const RENEW_ON = false; /* Renew stays off until a paper's earlier record is kept (CMP-62): saving the upload box replaces it */

/** adds the rows; a seat that is not the owner gets none; a failed read is logged and adds none */
async function addPapers(addRow, entity, shopDay, owner) {
  if (owner === false) return;
  let rows = [];
  try {
    const found = await withEntity(entity, (handle) => handle.query(
      `SELECT held.standard_key, held.doc_key, held.valid_until, doc.title
         FROM entity_compliance held LEFT JOIN standard_document doc ON doc.standard_key = held.standard_key AND doc.doc_key = held.doc_key
        WHERE held.entity_id = $1 AND held.valid_until IS NOT NULL AND held.status IN ('gathered', 'expiring', 'expired') ORDER BY held.valid_until`, [entity]
    ));
    rows = found.rows;
  } catch (e) {
    log.fellBack('books-todo papers: the read failed — no paper row', e);
  }
  for (const one of rows) {
    const { paper } = paperState(one.valid_until, shopDay);
    if (paper !== 'expired' && paper !== 'renew_soon') continue;
    const title = one.title || one.doc_key;
    addRow('paper_renew', 1, (paper === 'expired' ? 'Expired, renew it: ' : 'Renew soon: ') + title, RENEW_ON ? { label: 'Renew', screen: 'readiness', call: 'POST /api/governance/compliance' } : { label: 'Open', screen: 'readiness', call: 'GET /api/governance/readiness' }, [{ due: Engines.ymd(one.valid_until), renew: [one.standard_key, one.doc_key, title].join('|') }]);
  }
}

module.exports = { addPapers };
