'use strict';
/**
 * lib/books-store-reclass.js — the two statements of the ledger class links (MOVEIN-RECLASS-1; split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      reclassLinks (every link of a shop, with the ledger's own code) · insertReclass (one link; the table is insert-only, b940)
 * CALLED BY lib/books-store.js (re-exported) · lib/books.js (ledgerCtx) · lib/books-reclass.js (the write path)
 * FLOW      books-reclass.reclass ──▶ insertReclass ──▶ ledger_reclass · every report ──▶ reclassLinks ──▶ books-class-as-at.indexOf
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 * Before b940 runs the table is not there: schema.hasTable answers false and reclassLinks answers [] (every report reads the chart as it always did); insertReclass is never called then (the write path refuses in words).
 */
const schema = require('./schema');
/** the shop's links, oldest effective day first; `code` is the ledger's own code (the key the reports remap by) */
async function reclassLinks(db, e) {
  if (!(await schema.hasTable('ledger_reclass'))) return [];
  const result = await db.query(
    `SELECT r.reclass_id, r.account_id, a.code, to_char(r.effective_from, 'YYYY-MM-DD') AS effective_from, r.to_parent_id, r.nature, r.role, r.sch3_line, r.saft_grouping, r.virtual_code, r.why, r.made_by, r.made_at::text AS made_at
       FROM ledger_reclass r JOIN ledger_account a ON a.account_id = r.account_id AND a.entity_id = r.entity_id
      WHERE r.entity_id = $1 ORDER BY r.effective_from, r.made_at`,
    [e]
  );
  return result.rows;
}
/** one link in → its id; never an UPDATE (cb_app has none on the table) */
async function insertReclass(db, e, link) {
  const result = await db.query(
    `INSERT INTO ledger_reclass (entity_id, account_id, effective_from, to_parent_id, nature, role, sch3_line, saft_grouping, virtual_code, made_by, why)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING reclass_id`,
    [e, link.account_id, link.effective_from, link.to_parent_id, link.nature, link.role || null, link.sch3_line || null, link.saft_grouping || null, link.virtual_code, link.by || null, link.why]
  );
  return (result.rows[0] || {}).reclass_id; /* a handle that answers no row (the SQL test's stub) gives no id */
}
module.exports = { reclassLinks, insertReclass };
