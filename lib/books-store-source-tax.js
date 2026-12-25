/**
 * lib/books-store-source-tax.js — the statements of a ledger's source tax code (BAS-EXCLUDED-1218, b951; split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      assetSaleSql · assetSaleLines (ACC-620: which entries are an asset sale) · sourceTaxReady · setSourceTaxCode (keep the source's "not reported by the BAS" default on a ledger) · taxedIncomeLines (the AU G1 taxed income on a non-sales ledger, minus a BAS-excluded ledger in a settlement journal)
 * CALLED BY lib/books-store.js (re-exported) · lib/books-period-taxed.js addTaxedRows · lib/move-in.js applyAccounts_
 * FLOW      move-in accounts ──▶ ledger_account.source_tax_code ──▶ taxedIncomeLines ──▶ addTaxedRows ──▶ G1
 * CARD      14-accounting/README
 * Before b951 runs the column is not there: sourceTaxReady answers false, setSourceTaxCode writes nothing and taxedIncomeLines reads as it always did.
 */
'use strict';
/** b951 (BAS-EXCLUDED-1218): `source_tax_code` — the account's default tax code in the source books when the BAS does not report it (not_reported · bas_excluded · out_of_scope); the column may not exist yet, so every use asks first (cached) */
const sourceTaxReady = () => require('./schema').hasColumn('ledger_account', 'source_tax_code');
/** b951: keep the source's "not reported by the BAS" default on a ledger that already exists (a merge in the move-in) — false before b951 */
async function setSourceTaxCode(db, e, account_id, id) {
  if (!(await sourceTaxReady())) return false;
  const queryResult = await db.query(`UPDATE ledger_account SET source_tax_code = $3 WHERE entity_id = $1 AND account_id = $2`, [e, account_id, String(id)]);
  return queryResult.rowCount > 0;
}
/** fix/bas-monday: a TAXED receipt on an income ledger that is not a sales ledger (Sundry income): the credit side, net, of the income-nature lines of entries that carry a line on the output-GST ledger (a reversal carries one too, so it nets the receipt away) — read by the entry's GST line, not by the account (G1 is taxable supplies by tax code). → [{ code, dr_minor, cr_minor }] */
async function taxedIncomeLines(db, e, from, to, outputRole, skipRoles) {
  /* money = the ledger's role is a money role, debtors or creditors, OR it sits in the same group as one (an imported second bank account has no role): the SAME reading as books-movedin-tax natureOf + lineSelect is_money */
  /* BAS-EXCLUDED-1218: a ledger the source marked "BAS Excluded" (b951 source_tax_code) is no taxable supply when it rides in a SETTLEMENT-shaped entry (output tax on it and no bank, cash or debtors line: the ATO set-off journal); in a sale (money line present) the line's own GST says what it is, so it stays in */
  const hide = (await sourceTaxReady()) ? [require('./books-movedin-tax').OUT_OF_BAS, require('./cash-roles').MONEY_ROLES.concat(['debtors', 'creditors'])] : null;
  const result = await db.query(
    `WITH ids AS MATERIALIZED (SELECT COALESCE(array_agg(account_id) FILTER (WHERE role = $4), '{}') AS tax_ids${hide ? ", (SELECT COALESCE(array_agg(m.account_id), '{}') FROM ledger_account m WHERE m.entity_id = $1 AND (m.role = ANY($7::text[]) OR m.parent_id IN (SELECT g.parent_id FROM ledger_account g WHERE g.entity_id = $1 AND g.role = ANY($7::text[]) AND g.parent_id IS NOT NULL))) AS money_ids" : ''} FROM ledger_account WHERE entity_id = $1),
     win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND NOT ${assetSaleSql('h')} OFFSET 0), /* ACC-620: an asset sale's profit is not the sale; books-asset-sale.returnRows counts it */ /* the window's entries first (date index), their lines by one array read of the entry index: see taxEntryLines */
     ln AS MATERIALIZED (SELECT l.entry_id, l.account_id, l.party_id, l.dr_minor, l.cr_minor FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win))),
     tl AS (SELECT l.account_id, l.party_id, l.dr_minor, l.cr_minor, bool_or(l.account_id = ANY(ids.tax_ids)) OVER (PARTITION BY l.entry_id) AS taxed${hide ? ', bool_or(l.account_id = ANY(ids.money_ids)) OVER (PARTITION BY l.entry_id) AS has_money' : ''} FROM ln l CROSS JOIN ids),
     g AS MATERIALIZED (SELECT account_id, ${hide ? 'has_money, ' : ''}SUM(dr_minor) AS dr_minor, SUM(cr_minor) AS cr_minor FROM tl WHERE taxed AND party_id IS NULL GROUP BY account_id${hide ? ', has_money' : ''}) /* per account first: the join to the ledger below is over a handful of rows, never over the window's lines */
     SELECT a.code, SUM(l.dr_minor)::bigint AS dr_minor, SUM(l.cr_minor)::bigint AS cr_minor
                              FROM g l JOIN ledger_account a ON a.account_id = l.account_id
                             WHERE a.nature = 'income' AND COALESCE(a.role, '') <> ALL($5::text[])${hide ? ' AND (COALESCE(a.source_tax_code, \'\') <> ALL($6::text[]) OR l.has_money)' : ''}
                             GROUP BY a.code`,
    hide ? [e, from, to, outputRole, skipRoles, hide[0], hide[1]] : [e, from, to, outputRole, skipRoles]
  );
  return result.rows;
}

/** ACC-620: the SQL words for "this journal entry is an asset sale": the disposal event, or the reversal of one. THE one predicate: the taxed-income read above, the returns' other boxes and the cash documents (books-asset-sale) ask it */
function assetSaleSql(h) {
  return `(${h}.event_type = 'asset_disposal' OR (${h}.reverses_entry_id IS NOT NULL AND EXISTS (SELECT 1 FROM journal_entry sold WHERE sold.entity_id = ${h}.entity_id AND sold.entry_id = ${h}.reverses_entry_id AND sold.event_type = 'asset_disposal')))`;
}
/** the lines of the asset sales (and their reversals) among the entries dated [from, to], or among the named entries `ids` → [{ entry_id, code, role, dr_minor, cr_minor }] */
async function assetSaleLines(db, e, { from, to, ids }) {
  const among = ids ? 'h.entry_id = ANY($2::uuid[])' : 'h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE';
  const result = await db.query(
    `SELECT l.entry_id, a.code, a.role, l.dr_minor, l.cr_minor FROM journal_entry h JOIN journal_line l ON l.entity_id = h.entity_id AND l.entry_id = h.entry_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE h.entity_id = $1 AND ${among} AND ${assetSaleSql('h')} ORDER BY l.entry_id, l.line_no`,
    ids ? [e, ids] : [e, from, to]
  );
  return result.rows;
}

module.exports = { sourceTaxReady, setSourceTaxCode, taxedIncomeLines, assetSaleSql, assetSaleLines };
