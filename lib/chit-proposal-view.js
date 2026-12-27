'use strict';
/**
 * lib/chit-proposal-view.js — what a round reads and shows: my copy of the chit read in one go, one round as the list shows it and the words it is shown under; split out of lib/chit-proposal.js (a file may not pass its size).
 * OWNER     cb-rail
 * RISK      money
 * OWNS      readCopy(entity_id, chit_id, givenDb) → my copy as a round sees it, or null · viewOf(row, entity_id, newest, addressed) · labelOf(row)
 * CALLED BY lib/chit-proposal.js (every round reads its copy here, and exports readCopy on to lib/reprice, lib/cost-write and lib/ctpreturn · list)
 * FLOW      my copy on the caller's transaction, else my own ──▶ the live set (lib/amend) · a chit_proposal row of my copy ──▶ its words from status and kind ──▶ the list row, with whether it waits for me
 * CARD      01-rail-core-the-chit/chits-routes
 */
const { withEntity } = require('../db');
const log = require('./logger');
const amend = require('./amend');
const sameId = (left, right) => String(left) === String(right);

const OPEN_LABELS = { request: 'Re-quote asked', pro_forma: 'Quotation', terms: 'Terms proposed' };
const AGREED_LABELS = { pro_forma: 'Pro-forma agreed', terms: 'Terms agreed' };
const CLOSED_LABELS = { rejected: 'Change rejected', countered: 'Countered' };

/** the words a proposal row is shown under, from its status and kind */
function labelOf(row) {
  if (row.status === 'proposed') return OPEN_LABELS[row.kind] || 'Change proposed';
  if (row.status === 'accepted') return AGREED_LABELS[row.kind] || 'Change accepted';
  return CLOSED_LABELS[row.status] || 'Replaced';
}

/** one proposal as the list shows it, with whether it is waiting for ME */
function viewOf(row, entity_id, newest, addressed, lapsed = false) {
  const fromOther = !sameId(row.from_entity_id, entity_id);
  return {
    proposal_id: row.proposal_id,
    round: row.round,
    kind: row.kind,
    status: row.status,
    label: labelOf(row),
    mine: !fromOther,
    from_name: row.from_name,
    edits: row.edits,
    request: row.request,
    terms: row.terms || null,
    money: row.summary ? row.summary.money : null,
    jurisdiction: row.summary ? row.summary.jurisdiction || null : null,
    currency_code: row.currency_code,
    tax_note: row.tax_note,
    note: row.note,
    created_at: row.created_at,
    decided_at: row.decided_at,
    decided_by: row.decided_by,
    awaiting_me: row.status === 'proposed' && (!row.decided_at || lapsed) && fromOther && newest.proposal_id === row.proposal_id && addressed() /* the screen and the door ask the one rule (R3-05) */
  };
}

/** the line_id of each live line row, in order; [] when the rows cannot be read (lines are then addressed by position) */
async function readLineIds(db, entity_id, chit_id) {
  try {
    const found = await db.query('SELECT line_id FROM chit_line WHERE entity_id = $1 AND chit_id = $2 ORDER BY seq, line_id', [entity_id, chit_id]);
    return found.rows.map((row) => row.line_id);
  } catch (e) {
    log.fellBack('chit-proposal: the live line rows were not read — lines are addressed by position', e);
    return [];
  }
}

/** my copy of a chit as a proposal sees it: header, lines (with their ids), amendments, proposals and the live set; null when I hold no copy */
async function readCopy(entity_id, chit_id, givenDb) {
  /** the copy's reads, on the connection given */
  const read = async (db) => {
    const header = await db.query('SELECT sender_entity_id, purpose, business_json, summary_json, all_recipients FROM chit_header WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id]);
    if (!header.rows.length) return null;
    const detail = (await db.query('SELECT line_items, currency_code FROM chit_detail WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id])).rows[0] || {};
    const amendments = await db.query('SELECT line_index, line_id, seq, line FROM chit_line_amendment WHERE entity_id = $1 AND chit_id = $2 ORDER BY line_index, seq', [entity_id, chit_id]);
    const rowIds = await readLineIds(db, entity_id, chit_id);
    const proposals = await db.query('SELECT * FROM chit_proposal WHERE entity_id = $1 AND chit_id = $2 ORDER BY created_at, round', [entity_id, chit_id]);
    const items = Array.isArray(detail.line_items) ? detail.line_items : [];
    const lines = items.map((line, index) => Object.assign({}, line, { line_id: line.line_id || rowIds[index] || null }));
    return { header: header.rows[0], currency_code: detail.currency_code, lines, amendments: amendments.rows, proposals: proposals.rows, live: amend.liveSet(lines, amendments.rows) };
  };
  /* a caller's transaction is joined; with none, my own tenant transaction, as every other read of this file (the stand-ins answer that one) */
  return givenDb ? read(givenDb) : withEntity(entity_id, read);
}

module.exports = { readCopy, viewOf, labelOf };
