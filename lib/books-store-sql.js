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
/** the class columns of a ledger row, named once for the two readings below */
const CLASS_COLUMNS = 'la.role, la.parent_id, la.is_group, la.nature, la.sch3_line';
/** the account-grain monthly rows with their account's role + nature (the caller sums and classifies) */
const accountMonthRowsSql = (entity) => `SELECT ab.entity_id, ab.fiscal_year, ab.period, ${CLASS_COLUMNS}, ab.currency, ab.dr_minor, ab.cr_minor FROM account_balance ab JOIN ledger_account la ON la.account_id = ab.account_id AND la.entity_id = ab.entity_id WHERE ab.entity_id = ${entity} AND ab.${ACCOUNT_GRAIN}`;
/** the same rows as they stand on a day (`day` = SQL): the lines posted after it are taken back out of their month, so a month total stops where the P&L stops */
const monthRowsAsAtSql = (entity, day) => `${accountMonthRowsSql(entity)} UNION ALL SELECT l.entity_id, h.fiscal_year, h.period, ${CLASS_COLUMNS}, NULL, -l.dr_minor, -l.cr_minor FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account la ON la.account_id = l.account_id AND la.entity_id = l.entity_id WHERE l.entity_id = ${entity} AND h.posting_date > ${day} AND h.period <> 0`;
/** how many currencies the shop's stored rows carry, and the net (Dr - Cr, all months, opening included) of the accounts holding any of `roles` (accountNet over the roles) */
const currencyCountSql = (entity) => `SELECT count(DISTINCT currency)::int FROM account_balance WHERE entity_id = ${entity} AND ${ACCOUNT_GRAIN}`;
/** the predicate "this ledger is one of `roles`": the role ledger itself, OR a role-less ledger of the shop (a moved-in or own bank account) that sits in the SAME group as a ledger holding one of the roles — cash-roles.channelOf's rule (role wins; a card / UPI ledger has a role, so it is never counted as bank), read through the group's parent so no country's group code is typed here (walk 16 Dec row 32) */
const roleList = (roles) => roles.map((role) => "'" + String(role).replace(/'/g, "''") + "'").join(','); /* a quote in a role is doubled, never spliced */
/** ⭐ THE ONE GROUP-MEMBER BUILDER: the ledger holds a role (roleTest(column) is that test as SQL text), OR it has no role, passes memberTest (extra SQL for the role-less side, '' for none) and sits in the SAME group (parent_id) as a ledger that holds one. Read through the parent, so no country's group code is typed here. A sub-account whose parent is another ledger, not the group, is one level too deep and is not found (known, 16 Dec) */
const groupMemberSql = (alias, entity, roleTest, memberTest) => `(${roleTest(alias + '.role')} OR (${alias}.role IS NULL${memberTest ? ' AND ' + memberTest : ''} AND ${alias}.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = ${entity} AND m.parent_id IS NOT NULL AND ${roleTest('m.role')})))`;
const inRolesSql = (alias, entity, roles) => groupMemberSql(alias, entity, (column) => `${column} IN (${roleList(roles)})`, '');
/** ⭐ THE ONE "THIS LEDGER IS A CASH LEDGER" PREDICATE AS SQL (FW5-01, 23 Dec 2026): a ledger holding a cash role (cash · bank · upi · card), OR a role-less ledger (the owner's own second bank account, a moved-in one) that is not a group head and sits in the SAME group as one. The SQL twin of cash-roles.inRoleGroup over every CASH_ROLES; the Sold rule reads it, so a card taking banked there counts. Suspense, debtors, sales and the overdraft group hold a role or another parent and never ride in */
const cashLedgerSql = (alias, entity) => groupMemberSql(alias, entity, (column) => `${column} IN (${roleList(require('./cash-roles').CASH_ROLES)})`, `${alias}.is_group IS NOT TRUE`);
/** ⭐ THE ONE "THIS LEDGER IS SALES" PREDICATE (walk 16 Dec: a moved-in "Gross Receipts" has no role): the role ledger (books-pl-class.salesRoleSql), or a role-less P&L INCOME ledger (the P&L's own plIncomeSql test), not a group head, in the same group as one. Every SQL reader of Sales reads this text; the P&L gross profit reads the same codes (books-store.salesLedgerCodes) */
const salesLedgerSql = (alias, entity) => {
  const plClass = require('./books-pl-class');
  return groupMemberSql(alias, entity, plClass.salesRoleSql, `${alias}.is_group IS NOT TRUE AND ${plClass.plIncomeSql(alias + '.sch3_line', alias + '.nature')}`);
};
/** ⭐ THE ONE "THIS LEDGER IS COST OF SALES" PREDICATE (walk 16 Dec BIZ-new-3, Athi: the same rule as Sales): a cost-of-sales role ledger, or a role-less P&L EXPENSE ledger, not a group head, in the same group as one. A role-less expense filed by the person in that group counts (Tally's Direct Expenses reading) */
const costOfSalesLedgerSql = (alias, entity) => {
  const plClass = require('./books-pl-class');
  return groupMemberSql(alias, entity, plClass.costOfSalesRolesSql, `${alias}.is_group IS NOT TRUE AND ${plClass.plExpenseSql(alias + '.sch3_line', alias + '.nature')}`);
};
/** the codes of the shop's Sales and cost-of-sales ledgers { sales, cost } (Sets): the engine's P&L rows carry a code and no group, so the gross profit asks the same two predicates the SQL readers use, in ONE trip */
async function ledgerClassCodes(db, e) {
  const found = await db.query(`SELECT la.code, ${salesLedgerSql('la', '$1')} AS is_sales, ${costOfSalesLedgerSql('la', '$1')} AS is_cost FROM ledger_account la WHERE la.entity_id = $1`, [e]);
  const codesOf = (flag) => new Set(found.rows.filter((row) => row[flag] === true).map((row) => String(row.code)));
  return { sales: codesOf('is_sales'), cost: codesOf('is_cost') };
}
/** SPECBAL G2 · the net of the lines of those roles posted AFTER a day: what the stored month rows hold that the trial balance as at that day does not. Period 0 (the carried opening) is never dated away: the trial balance carries it whatever its date */
const roleNetAfterSql = (entity, roles, asOf) => `SELECT COALESCE(sum(l.dr_minor - l.cr_minor), 0) FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id JOIN ledger_account la ON la.account_id = l.account_id AND la.entity_id = l.entity_id WHERE l.entity_id = ${entity} AND h.posting_date > ${asOf} AND h.period <> 0 AND ${inRolesSql('la', entity, roles)}`;
/** the net (Dr - Cr) of the accounts holding any of `roles`. With `asOf` (a SQL date: the SHOP's day) it is the figure the trial balance reads on that day: the month rows of every year less the lines posted after the day (SPECBAL G2: a future-dated entry is no balance yet) */
/** the stored period-0 rows (the opening entries) of a fiscal year that BEGINS after the day: the trial balance leaves that year out, so its opening is no balance yet */
const roleNetLaterYearsSql = (entity, roles, asOf) => `SELECT COALESCE(sum(r0.dr_minor - r0.cr_minor), 0) FROM (${accountMonthRowsSql(entity)}) r0 WHERE ${inRolesSql('r0', entity, roles)} AND r0.period = 0 AND EXISTS (SELECT 1 FROM fiscal_period fp WHERE fp.entity_id = ${entity} AND fp.fiscal_year = r0.fiscal_year AND fp.period = 0 AND fp.start_date > ${asOf})`;
const roleNetSql = (entity, roles, asOf) => `SELECT (COALESCE(sum(r.dr_minor - r.cr_minor), 0)${asOf ? ' - (' + roleNetAfterSql(entity, roles, asOf) + ') - (' + roleNetLaterYearsSql(entity, roles, asOf) + ')' : ''})::bigint FROM (${accountMonthRowsSql(entity)}) r WHERE ${inRolesSql('r', entity, roles)}`;
/**
 * the SET FORM of an account's closing on a day (books-closing.closingAsAt for a balance-sheet account): every stored month of the account, less what was posted after the day, less the opening of a year that begins after it.
 * `entity` = a $n; `account` and `day` = SQL expressions of the statement it is spliced into, so many (account, day) pairs cost ONE statement. Period 0 is never dated away (the carried opening).
 */
const accountNetAsAtSql = (entity, account, day) => `((SELECT COALESCE(sum(ab.dr_minor - ab.cr_minor), 0) FROM account_balance ab WHERE ab.entity_id = ${entity} AND ab.account_id = ${account} AND ab.${ACCOUNT_GRAIN})
  - (SELECT COALESCE(sum(l.dr_minor - l.cr_minor), 0) FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id WHERE l.entity_id = ${entity} AND l.account_id = ${account} AND h.posting_date > ${day} AND h.period <> 0)
  - (SELECT COALESCE(sum(r0.dr_minor - r0.cr_minor), 0) FROM account_balance r0 WHERE r0.entity_id = ${entity} AND r0.account_id = ${account} AND r0.${ACCOUNT_GRAIN} AND r0.period = 0 AND EXISTS (SELECT 1 FROM fiscal_period fp WHERE fp.entity_id = ${entity} AND fp.fiscal_year = r0.fiscal_year AND fp.period = 0 AND fp.start_date > ${day})))::bigint`;
/** the currency the shop's stored rows carry (the first of them; currencyCountSql says whether there is more than one) */
const currencyOfSql = (entity) => `(SELECT max(currency) FROM account_balance WHERE entity_id = ${entity} AND ${ACCOUNT_GRAIN})`;
/** an account's net (dr − cr) over every month of every year — a balance-sheet account's standing balance. With `day`, the trial balance's figure on that day (what is dated later is no balance yet) */
async function accountNet(db, e, account_id, day) {
  if (day) return numberOrZero((await db.query(`SELECT ${accountNetAsAtSql('$1', '$2', '$3::date')}::bigint AS net`, [e, account_id, day])).rows[0].net);
  const queryResult = await db.query(
    `SELECT COALESCE(SUM(dr_minor), 0) AS dr, COALESCE(SUM(cr_minor), 0) AS cr FROM account_balance
                             WHERE entity_id = $1 AND account_id = $2 AND ${ACCOUNT_GRAIN}`,
    [e, account_id]
  );
  return numberOrZero(queryResult.rows[0].dr) - numberOrZero(queryResult.rows[0].cr);
}
/** accountNet (no day) for many accounts in one read → Map(account id → dr − cr) */
async function accountNets(db, e, ids) {
  const found = await db.query(`SELECT account_id, COALESCE(SUM(dr_minor), 0) AS dr, COALESCE(SUM(cr_minor), 0) AS cr FROM account_balance WHERE entity_id = $1 AND account_id = ANY($2::uuid[]) AND ${ACCOUNT_GRAIN} GROUP BY account_id`, [e, ids]);
  return new Map(found.rows.map((row) => [String(row.account_id), numberOrZero(row.dr) - numberOrZero(row.cr)]));
}
/**
 * FIG-ACCOUNT-CLOSING · THE ONE SET OF LINES a ledger's sums stand on, written once: the lines of [$2, $3] for entity $1, one account ($4) and/or one party ($5), period 0 left out when `noOpening`.
 * pageSums (the range total) and monthSums (the same lines per month) both splice it, so a band can never add up to a different total than the page header.
 */
const ledgerLinesSql = (noOpening) => `FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = $1
                             WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date
                               AND ($4::uuid IS NULL OR l.account_id = $4) AND ($5::uuid IS NULL OR l.party_id = $5)${noOpening ? ' AND h.period <> 0' : ''}`;
/** Σ Dr / Σ Cr per posting month over [from, to] for one ledger (the lines of ledgerLinesSql) → [{ month, dr, cr }] oldest first. The `ledger-months` tag is what the in-memory twin answers to. */
async function monthSums(db, e, from, to, account_id, party_id, noOpening) {
  const queryResult = await db.query(
    `/* ledger-months */
     SELECT to_char(h.posting_date, 'YYYY-MM') AS month, SUM(l.dr_minor)::bigint AS dr, SUM(l.cr_minor)::bigint AS cr
       ${ledgerLinesSql(noOpening)}
      GROUP BY 1 ORDER BY 1`,
    [e, from, to, account_id || null, party_id || null]
  );
  return queryResult.rows;
}
/**
 * Σ Dr − Σ Cr per posting DAY on the shop's cash-role ledger(s) over [from, to] → [{ day 'YYYY-MM-DD', net_minor }] oldest first (≤ 366 rows a year; the To do's cash-below-zero check reads this, never every line).
 * The `cash-days` tag is what the in-memory twin answers to. Entry-level reversals are plain lines, so a reversal pair nets inside its own day(s).
 */
async function cashDaySums(db, e, from, to) {
  const queryResult = await db.query(
    `/* cash-days */
     SELECT to_char(h.posting_date, 'YYYY-MM-DD') AS day, SUM(l.dr_minor - l.cr_minor)::bigint AS net_minor
       FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND a.role = 'cash'
      GROUP BY 1 ORDER BY 1`,
    [e, from, to]
  );
  return queryResult.rows.map((row) => ({ day: row.day, net_minor: Number(row.net_minor) }));
}
/** ACC-588: the source refs of the tax closes the books hold (a set-off entry, or the marker of a close with nothing to set off), as one jsonb column for a statement read per client */
const taxCloseRefsSql = (shop) => `(SELECT COALESCE(jsonb_agg(c.ref), '[]'::jsonb) FROM (SELECT source_ref AS ref FROM journal_entry WHERE entity_id = ${shop} AND source_ref LIKE 'gstclose:%' UNION SELECT 'nil:' || row_id FROM books_change_log WHERE entity_id = ${shop} AND table_name = 'tax_close' AND field = 'closed_nil') c)`;

module.exports = {
  accountNets, taxCloseRefsSql, cashDaySums, ZERO, numberOrZero, years, yearStamps, periodSums, accountNet, ACCOUNT_GRAIN, accountMonthRowsSql, monthRowsAsAtSql, currencyCountSql, roleNetSql, ledgerLinesSql, monthSums, inRolesSql, roleList, cashLedgerSql, salesLedgerSql, costOfSalesLedgerSql, ledgerClassCodes, accountNetAsAtSql, currencyOfSql };
