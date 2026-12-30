/**
 * books-store-movedin.js — the lines of the entries a practice MOVED IN (split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      heldRefOwners(db, e, accountId, refs) → [{ ref, party_id, undone }] · postedPurchaseLines(db, e, from, to, prefix, inputRole, moneyRoles) · movedInLines(db, e, from, to, prefix) → [{ entry_id, code, name, role, nature, group_code (the parent group ledger's code), dr_minor, cr_minor, is_document, is_money, tax_code (b945, null before it) }] (is_money: the ledger has a money role, or sits in the same group as one: an imported second bank account has no role of its own; is_document: the entry opened a bill the cash reader (books-cash-docs) reads as a document)
 * CALLED BY lib/books-movedin-tax.js (the BAS reading of moved-in journals, and of the purchases posted after the move-in on a moved-in ledger)
 * FLOW      db handle from withEntity → ONE statement: the window's entries whose source_ref starts with the move-in prefix, their lines with the ledger's code, role and nature → nothing written
 * CARD      14-accounting/README
 * A read only. The prefix is move-in-ledger's own (isMovedIn / MOVED_IN_PREFIX), handed in; an opening entry is left out; party rows are kept (a control line carries its party).
 */
'use strict';
const { MONEY_ROLES } = require('./cash-roles'); /* the ONE list of the ledgers that are money */
/** is b945's journal_line.tax_code there (Athi runs the SQL by hand): the lines carry it when it is, null when it is not */
const taxCodeReady = () => require('./schema').hasColumn('journal_line', 'tax_code');
/** the ONE column list both readers select (the same shape, so the ONE purchase reader reads both); `moneyParam` is the SQL parameter holding the money roles */
const lineSelect = (moneyParam, hasCode, hasSourceTax) => `SELECT l.entry_id, l.tax_rate, ${hasCode ? 'l.tax_code' : 'NULL::text'} AS tax_code, ${hasSourceTax ? 'a.source_tax_code' : 'NULL::text'} AS source_tax_code, a.code, a.name, a.role, a.nature, (SELECT p.code FROM ledger_account p WHERE p.account_id = a.parent_id) AS group_code, l.dr_minor::bigint AS dr_minor, l.cr_minor::bigint AS cr_minor,
           EXISTS (SELECT 1 FROM party_item b WHERE b.entity_id = l.entity_id AND b.entry_id = l.entry_id AND b.ref_kind = 'bill' AND b.ref = b.against_ref) AS is_document,
           (a.role = ANY(${moneyParam}::text[]) OR a.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = $1 AND m.role = ANY(${moneyParam}::text[]) AND m.parent_id IS NOT NULL)) AS is_money
       FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id`;
/** every line of the moved-in entries posted in the date range, one trip (entry ids by the date index first, their lines by one array read) */
async function movedInLines(db, e, from, to, prefix) {
  const result = await db.query(
    `WITH win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.source_ref LIKE $4 OFFSET 0)
     ${lineSelect('$5', await taxCodeReady(), await require('./books-store-source-tax').sourceTaxReady())}
      WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win))`,
    [e, from, to, String(prefix).replace(/[\\%_]/g, '\\$&') + '%', MONEY_ROLES]
  );
  return result.rows;
}
/**
 * BIZ-new-5 (16 Dec): the lines of the entries posted AFTER the move-in on a moved-in ledger — NOT moved-in (source_ref without the prefix), not opening, carrying a line on the tax INPUT role ($5), or a role-less expense line stated with a zero rate (G11-GST-FREE-1217: GST-free and input-taxed purchases count), and a line on a role-less expense or asset ledger. tax_rate is selected so the ONE reader (books-movedin-tax) reads each line by its code.
 * The same columns as movedInLines, so the ONE purchase reader (books-movedin-tax.putPurchasesBack) reads both; one trip.
 */
async function postedPurchaseLines(db, e, from, to, prefix, inputRole, moneyRoles) {
  const result = await db.query(
    `WITH win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND (h.source_ref IS NULL OR h.source_ref NOT LIKE $4) OFFSET 0)
     ${lineSelect('$6', await taxCodeReady(), await require('./books-store-source-tax').sourceTaxReady())}
      WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win))
        AND (EXISTS (SELECT 1 FROM journal_line t JOIN ledger_account ta ON ta.account_id = t.account_id WHERE t.entity_id = $1 AND t.entry_id = l.entry_id AND ta.role = $5)
             OR EXISTS (SELECT 1 FROM journal_line z JOIN ledger_account za ON za.account_id = z.account_id WHERE z.entity_id = $1 AND z.entry_id = l.entry_id AND za.role IS NULL AND za.nature = 'expense' AND z.tax_rate ~ '^0+([.]0+)?$'))
        AND EXISTS (SELECT 1 FROM journal_line r JOIN ledger_account ra ON ra.account_id = r.account_id WHERE r.entity_id = $1 AND r.entry_id = l.entry_id AND ra.role IS NULL AND ra.nature IN ('expense','asset'))`,
    [e, from, to, String(prefix).replace(/[\\%_]/g, '\\$&') + '%', inputRole, moneyRoles]
  );
  return result.rows;
}
/* undone: every entry that opened this reference for this party has been reversed, so the bill is no longer there to protect (books-store.itemOwners, with that one mark) */
const HELD_REFS_SQL = `SELECT p.ref, p.party_id, bool_and(EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = p.entity_id AND r.reverses_entry_id = p.entry_id)) AS undone
    FROM party_item p WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND p.ref_kind <> 'reversal' AND p.ref = ANY($3::text[]) GROUP BY p.ref, p.party_id`;
/** who holds these references on one control account, and whether what they opened has been reversed → [{ ref, party_id, undone }] */
const heldRefOwners = async (db, e, accountId, refs) => (await db.query(HELD_REFS_SQL, [e, accountId, refs])).rows;

module.exports = { movedInLines, postedPurchaseLines, taxCodeReady, heldRefOwners };
