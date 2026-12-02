'use strict';
/**
 * books-pl-class.js — the ONE role → P&L class table: which account roles are sales and which are cost of sales, as a JS rule and as SQL text from the same constants.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      COST_OF_SALES_ROLES · SALES_ROLE_PREFIX · isSalesRole · isCostOfSalesRole · salesRoleSql · costOfSalesRolesSql
 * CALLED BY lib/books-report-period.js (grossOf) · lib/books-practice.js (month sums) · lib/books-store.js (soldEntriesSql sales ids) · lib/books-daybook.js (salesOf)
 * FLOW      an account role ──▶ isSalesRole / isCostOfSalesRole (JS) or salesRoleSql / costOfSalesRolesSql (the SQL text) ──▶ the P&L, the practice page, the sold-entries look
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 *
 * ⭐ ONE DEFINITION: a second role→class rule anywhere else in lib/ fails tests/pl-class-one-owner.test.cjs.
 * sales = the account roles that START "sales" (sales, sales_returns, sales_export…; a return sits inside it, same sign: credit less debit). Case-sensitive; a missing role is not sales (SQL NULL and JS '' agree).
 * cost of sales = COST_OF_SALES_ROLES (by role, never by code). F-66 (21 Nov): + the pack's DIRECT costs (freight inwards, packaging); batch 1126: WAGES are an operating expense, never here.
 * ⚠ KNOWN, UNCHANGED: purchase_returns is in the list. The P&L's grossOf also takes it off again when it sits on the income side; the practice SQL nets it as debit less credit only. Not touched here.
 * The SQL twins splice constants and the column name the CALLER passes (a literal identifier, never a user value).
 */
const COST_OF_SALES_ROLES = ['purchases', 'changes_in_inventories', 'purchase_returns', 'freight_inward', 'packing'];
const SALES_ROLE_PREFIX = 'sales';
const isSalesRole = (role) => String(role || '').startsWith(SALES_ROLE_PREFIX);
const isCostOfSalesRole = (role) => COST_OF_SALES_ROLES.includes(String(role || ''));
const quoted = (list) => list.map((x) => "'" + String(x).replace(/'/g, "''") + "'").join(',');
const salesRoleSql = (column) => `${column} LIKE '${SALES_ROLE_PREFIX}%'`;
const costOfSalesRolesSql = (column) => `${column} IN (${quoted(COST_OF_SALES_ROLES)})`;
module.exports = { COST_OF_SALES_ROLES, SALES_ROLE_PREFIX, isSalesRole, isCostOfSalesRole, salesRoleSql, costOfSalesRolesSql };
