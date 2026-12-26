'use strict';
/**
 * lib/chit-proposal-view.js — one round as the list shows it and the words it is shown under, split out of lib/chit-proposal.js (a file may not pass its size).
 * OWNER     cb-rail
 * RISK      money
 * OWNS      viewOf(row, entity_id, newest, addressed) · labelOf(row)
 * CALLED BY lib/chit-proposal.js (list)
 * FLOW      a chit_proposal row of my copy ──▶ its words from status and kind ──▶ the list row, with whether it waits for me
 * CARD      01-rail-core-the-chit/chits-routes
 */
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

module.exports = { viewOf, labelOf };
