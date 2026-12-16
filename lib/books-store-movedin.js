/**
 * books-store-movedin.js — the lines of the entries a practice MOVED IN (split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      movedInLines(db, e, from, to, prefix) → [{ entry_id, code, name, role, nature, group_code (the parent group ledger's code), dr_minor, cr_minor, is_document, is_money }] (is_money: the ledger has a money role, or sits in the same group as one: an imported second bank account has no role of its own; is_document: the entry opened a bill the cash reader (books-cash-docs) reads as a document)
 * CALLED BY lib/books-movedin-tax.js (the BAS reading of moved-in journals)
 * FLOW      db handle from withEntity → ONE statement: the window's entries whose source_ref starts with the move-in prefix, their lines with the ledger's code, role and nature → nothing written
 * CARD      14-accounting/README
 * A read only. The prefix is move-in-ledger's own (isMovedIn / MOVED_IN_PREFIX), handed in; an opening entry is left out; party rows are kept (a control line carries its party).
 */
'use strict';
const { MONEY_ROLES } = require('./cash-roles'); /* the ONE list of the ledgers that are money */
/** every line of the moved-in entries posted in the date range, one trip (entry ids by the date index first, their lines by one array read) */
async function movedInLines(db, e, from, to, prefix) {
  const result = await db.query(
    `WITH win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.source_ref LIKE $4 OFFSET 0)
     SELECT l.entry_id, a.code, a.name, a.role, a.nature, (SELECT p.code FROM ledger_account p WHERE p.account_id = a.parent_id) AS group_code, l.dr_minor::bigint AS dr_minor, l.cr_minor::bigint AS cr_minor,
           EXISTS (SELECT 1 FROM party_item b WHERE b.entity_id = l.entity_id AND b.entry_id = l.entry_id AND b.ref_kind = 'bill' AND b.ref = b.against_ref) AS is_document,
           (a.role = ANY($5::text[]) OR a.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = $1 AND m.role = ANY($5::text[]) AND m.parent_id IS NOT NULL)) AS is_money
       FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id
      WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win))`,
    [e, from, to, String(prefix).replace(/[\\%_]/g, '\\$&') + '%', MONEY_ROLES]
  );
  return result.rows;
}
module.exports = { movedInLines };
