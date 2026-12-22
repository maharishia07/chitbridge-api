'use strict';
// lib/doc-side.js — WHOSE DOCUMENT A COPY IS: the one side (sent / received) the document counts read.
// OWNS      sideOfDoc(row) → 'sent' | 'received' · partitionBySide(rows) → { received, sent }
// CALLED BY routes/folders-totals.js (GET /api/folders/mis: Finance › Reports Received / Sent)
// FLOW      a lib/select row (doc_kind from lib/folder-inventory docSql, direction) → sideOfDoc → the list it is counted in
// CARD      01-rail-core-the-chit/folders
// OWNER     cb-reports
// RISK      figures
// @stage tested
// @stage-note REPORTS-DOC-DIRECTION-1 (Fable FW3-04): a counter invoice the shop issued is held as a copy sent to its OWN shop, so the copy's direction reads it as received. The document
// @stage-note kind (bill_issued / bill_received, the ONE classification in lib/folder-inventory) says whose it is; every other copy keeps its direction.

/** sideOfDoc(row) — 'sent' for a document the shop issued, 'received' for one it accepted; any other copy by its own direction, and null when that is neither (never guessed) */
function sideOfDoc(row) {
  const kind = row && row.doc_kind;
  if (kind === 'bill_issued') return 'sent';
  if (kind === 'bill_received') return 'received';
  if (row && row.direction === 'sent') return 'sent';
  return row && row.direction === 'received' ? 'received' : null; /* a direction that is neither is not guessed: it counts in All only, as before */
}

/** partitionBySide(rows) — one pass, a row in at most one list, by sideOfDoc; a row with no side is in neither (All still counts it) */
function partitionBySide(rows) {
  const split = { received: [], sent: [] };
  for (const row of rows || []) {
    const side = sideOfDoc(row);
    if (side) split[side].push(row);
  }
  return split;
}

module.exports = { sideOfDoc, partitionBySide };
