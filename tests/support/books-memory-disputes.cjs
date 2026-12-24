/**
 * tests/support/books-memory-disputes.cjs — the in-memory twin's answer to dispute-may.DISPUTES_OF_SQL (dishold-1224, 24 Dec 2026): MY disputes on the chits a list of ledger
 * entries came from, the STATE columns only (never reason or category), read from the twin's own T.entries and T.disputes. Set fakeDb.disputesUnreadable to answer as a missing table.
 * OWNS      disputesAnswer(fakeDb, sql, values) → { rows } for that one statement, else null · CALLED BY tests/support/books-memory.cjs fakeDb.query
 * A dispute row with no created_at (older tests push only { entity_id, chit_id, status }) is answered as stored: dispute-state.stateAt reads it as "not raised", so it holds nothing.
 */
'use strict';
function disputesAnswer(fakeDb, sql, values) {
  if (!/FROM journal_entry j JOIN chit_disputes d/.test(sql)) return null;
  if (fakeDb.disputesUnreadable) throw Object.assign(new Error('relation "chit_disputes" does not exist'), { code: '42P01' });
  const T = fakeDb.T || { entries: [], disputes: [] }, rows = [];
  T.entries.filter((entry) => entry.entity_id === values[0] && entry.source_chit_id && values[1].indexOf(String(entry.entry_id)) >= 0).forEach((entry) => {
    T.disputes.filter((dispute) => dispute.entity_id === values[0] && dispute.chit_id === entry.source_chit_id).forEach((dispute) => rows.push({
      entry_id: entry.entry_id, chit_id: dispute.chit_id, dispute_id: dispute.dispute_id || null, role: dispute.role || null, raised_by_entity_id: dispute.raised_by_entity_id || null,
      status: dispute.status, created_at: dispute.created_at || null, resolved_at: dispute.resolved_at || null
    }));
  });
  return { rows };
}
module.exports = { disputesAnswer };
