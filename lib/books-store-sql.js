/**
 * books-store-sql.js — the account_balance READS of the books store as SQL (drift r6; split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      books-store's account_balance READS as SQL: the years, the year stamps, a period's sums, an account's net, and the account-grain fragments the practice statement splices. Split out of books-store.js (its size row may not grow); books-store re-exports every name,
 *           and docs/one-reader/account_balance.json names this file as part of the owner. The WRITER (addBalances) stays in books-store.
 * CALLED BY lib/books-store.js (re-export) · lib/books-practice.js (through books-store)
 * FLOW      an entity id (and roles / an account) ──▶ the account-grain SQL ──▶ the rows or the net, minor units, as stored
 * CARD      16-finance/books-grants
 */
'use strict';
const ZERO = '00000000-0000-0000-0000-000000000000';
const numberOrZero = (value) => (value == null ? 0 : Number(value));
/** the years that have any balance row, oldest first */
async function years(db, e) {
  const queryResult = await db.query(`SELECT DISTINCT fiscal_year FROM account_balance WHERE entity_id = $1 ORDER BY fiscal_year`, [e]);
  return queryResult.rows.map((x) => x.fiscal_year);
}
/**
 * 5-YEAR GROWTH (l16-scale) · what each year's stored month rows ADD UP TO, one grouped read of the shop's account_balance → [{ fiscal_year, n, dr, cr, lines }] oldest first.
 * The key of a year's carry (books.carryKeys) is made from these — a late correction in any year moves its sums, so every later carry key changes.
 */
async function yearStamps(db, e) {
  const found = await db.query(
    `SELECT fiscal_year, count(*)::int AS n, COALESCE(sum(dr_minor), 0)::text AS dr, COALESCE(sum(cr_minor), 0)::text AS cr, COALESCE(sum(line_count), 0)::text AS lines
       FROM account_balance WHERE entity_id = $1 GROUP BY fiscal_year ORDER BY fiscal_year`,
    [e]
  );
  return found.rows;
}
/** Σ of the monthly rows for periods [pFrom, pTo] of one year — per account (party_key zero) or per account+party */
async function periodSums(db, e, fiscalYear, pFrom, toPeriod, byParty) {
  const queryResult = await db.query(
    `SELECT account_id, party_key, SUM(dr_minor) AS dr, SUM(cr_minor) AS cr FROM account_balance
                             WHERE entity_id = $1 AND fiscal_year = $2 AND period BETWEEN $3 AND $4
                               AND (CASE WHEN $5 THEN party_key <> $6::uuid ELSE party_key = $6::uuid END)
                             GROUP BY account_id, party_key`,
    [e, fiscalYear, pFrom, toPeriod, !!byParty, ZERO]
  );
  return queryResult.rows.map((x) => ({
    account_id: x.account_id,
    party_id: x.party_key === ZERO ? null : x.party_key,
    dr: numberOrZero(x.dr),
    cr: numberOrZero(x.cr)
  }));
}
/** DRIFT R6 · THE ACCOUNT GRAIN, written once: a party line is stored twice (balanceRows: account row + account+party row), so every figure reads party_key = ZERO. SQL-text readers the practice statement splices (`entity` = a $n): the same rows the client's own P&L and cash read */
const ACCOUNT_GRAIN = `party_key = '${ZERO}'::uuid`;
/** the account-grain monthly rows with their account's role + nature (the caller sums and classifies) */
const accountMonthRowsSql = (entity) => `SELECT ab.entity_id, ab.fiscal_year, ab.period, la.role, la.nature, ab.currency, ab.dr_minor, ab.cr_minor FROM account_balance ab JOIN ledger_account la ON la.account_id = ab.account_id AND la.entity_id = ab.entity_id WHERE ab.entity_id = ${entity} AND ab.${ACCOUNT_GRAIN}`;
/** how many currencies the shop's stored rows carry, and the net (Dr - Cr, all months, opening included) of the accounts holding any of `roles` (accountNet over the roles) */
const currencyCountSql = (entity) => `SELECT count(DISTINCT currency)::int FROM account_balance WHERE entity_id = ${entity} AND ${ACCOUNT_GRAIN}`;
const roleList = (roles) => roles.map((role) => "'" + String(role).replace(/'/g, "''") + "'").join(','); /* a quote in a role is doubled, never spliced */
/** SPECBAL G2 · the net of the lines of those roles posted AFTER a day: what the stored month rows hold that the trial balance as at that day does not. Period 0 (the carried opening) is never dated away: the trial balance carries it whatever its date */
const roleNetAfterSql = (entity, roles, asOf) => `SELECT COALESCE(sum(l.dr_minor - l.cr_minor), 0) FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account la ON la.account_id = l.account_id AND la.entity_id = l.entity_id WHERE l.entity_id = ${entity} AND h.posting_date > ${asOf} AND h.period <> 0 AND la.role IN (${roleList(roles)})`;
/** the net (Dr - Cr) of the accounts holding any of `roles`. With `asOf` (a SQL date: the SHOP's day) it is the figure the trial balance reads on that day: the month rows of every year less the lines posted after the day (SPECBAL G2: a future-dated entry is no balance yet) */
/** the stored period-0 rows (the opening entries) of a fiscal year that BEGINS after the day: the trial balance leaves that year out, so its opening is no balance yet */
const roleNetLaterYearsSql = (entity, roles, asOf) => `SELECT COALESCE(sum(r0.dr_minor - r0.cr_minor), 0) FROM (${accountMonthRowsSql(entity)}) r0 WHERE r0.role IN (${roleList(roles)}) AND r0.period = 0 AND EXISTS (SELECT 1 FROM fiscal_period fp WHERE fp.entity_id = ${entity} AND fp.fiscal_year = r0.fiscal_year AND fp.period = 0 AND fp.start_date > ${asOf})`;
const roleNetSql = (entity, roles, asOf) => `SELECT (COALESCE(sum(r.dr_minor - r.cr_minor), 0)${asOf ? ' - (' + roleNetAfterSql(entity, roles, asOf) + ') - (' + roleNetLaterYearsSql(entity, roles, asOf) + ')' : ''})::bigint FROM (${accountMonthRowsSql(entity)}) r WHERE r.role IN (${roleList(roles)})`;
/** an account's net (dr − cr) over every month of every year — a balance-sheet account's standing balance */
async function accountNet(db, e, account_id) {
  const queryResult = await db.query(
    `SELECT COALESCE(SUM(dr_minor), 0) AS dr, COALESCE(SUM(cr_minor), 0) AS cr FROM account_balance
                             WHERE entity_id = $1 AND account_id = $2 AND ${ACCOUNT_GRAIN}`,
    [e, account_id]
  );
  return numberOrZero(queryResult.rows[0].dr) - numberOrZero(queryResult.rows[0].cr);
}
module.exports = { ZERO, numberOrZero, years, yearStamps, periodSums, accountNet, ACCOUNT_GRAIN, accountMonthRowsSql, currencyCountSql, roleNetSql };
