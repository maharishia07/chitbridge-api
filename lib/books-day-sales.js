'use strict';
/**
 * books-day-sales.js - the Day book's Sales per day, read by the SERVER over the whole range (DRIFT per-day sales, 28 Nov 2026).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the SQL column that books-store.pageSums adds when the Day book asks (`withDaySales`) and the reading of its answer: { 'YYYY-MM-DD': Sales minor }.
 *           Sales = Cr - Dr on the accounts whose role starts 'sales' - the P&L's rule (books-report-period.grossOf) and books-daybook.salesOf's, per line.
 * CALLED BY books-store.pageSums (one scalar subquery in the SAME statement as the Dr/Cr sums: no extra trip) <- books-daybook.linesRead <- GET /api/books/daybook.
 * FLOW      pageSums SELECT ... + COLUMN -> sales_by_day (json: day -> minor as text) -> byDay() -> numbers, a day that nets to 0 left out.
 *           DRIFT Dr/Cr per day (28 Nov 2026, drift11): the SAME file and statement also answers { 'YYYY-MM-DD': { dr_minor, cr_minor } } for EVERY day of the range - the Day book's group head (day, week, month) reads it, never the loaded page added up (docs/one-figure/daybook-drcr-day.json).
 * CARD      09-counter/README (the Day book's group head, web cap-books.bkDvGroupSales, reads it; docs/one-figure/daybook-sales-day.json)
 */
const { salesLedgerSql } = require('./books-store-sql'); /* the ONE "this ledger is Sales" predicate (role rule of books-pl-class, plus a role-less income ledger in the Sales group): the SQL is the same text, written once */
/** appended to pageSums' SELECT list ($1 entity · $2 from · $3 to) */
const COLUMN = `,
       (SELECT COALESCE(json_object_agg(d.day, d.sales), '{}'::json) FROM (SELECT h2.posting_date::text AS day, SUM(l2.cr_minor - l2.dr_minor)::text AS sales
          FROM journal_entry h2 JOIN journal_line l2 ON l2.entry_id = h2.entry_id AND l2.entity_id = $1 JOIN ledger_account a2 ON a2.account_id = l2.account_id AND a2.entity_id = $1
         WHERE h2.entity_id = $1 AND h2.posting_date >= $2::date AND h2.posting_date <= $3::date AND ${salesLedgerSql('a2', '$1')} GROUP BY h2.posting_date) d) AS sales_by_day,
       (SELECT COALESCE(json_object_agg(d.day, json_build_array(d.dr, d.cr)), '{}'::json) FROM (SELECT h3.posting_date::text AS day, SUM(l3.dr_minor)::text AS dr, SUM(l3.cr_minor)::text AS cr
          FROM journal_entry h3 JOIN journal_line l3 ON l3.entry_id = h3.entry_id AND l3.entity_id = $1
         WHERE h3.entity_id = $1 AND h3.posting_date >= $2::date AND h3.posting_date <= $3::date GROUP BY h3.posting_date) d) AS drcr_by_day,
       (SELECT COALESCE(json_object_agg(d.day, d.n), '{}'::json) FROM (SELECT h4.posting_date::text AS day, COUNT(DISTINCT h4.entry_id)::text AS n
          FROM journal_entry h4 JOIN journal_line l4 ON l4.entry_id = h4.entry_id AND l4.entity_id = $1
         WHERE h4.entity_id = $1 AND h4.posting_date >= $2::date AND h4.posting_date <= $3::date GROUP BY h4.posting_date) d) AS entries_by_day`;
/** the json the column answers -> { day: minor } as numbers */
function byDay(raw) {
  const out = {};
  for (const [day, minor] of Object.entries(raw || {})) if (Number(minor)) out[day] = Number(minor);
  return out;
}
/** the json the column answers -> { day: { dr_minor, cr_minor } } as numbers, every day that has a line (the Day book's range has no account or party filter, no opening left out: the same lines as the range totals) */
function drcrByDay(raw) {
  const out = {};
  for (const [day, pair] of Object.entries(raw || {})) out[day] = { dr_minor: Number(pair[0]) || 0, cr_minor: Number(pair[1]) || 0 };
  return out;
}
/** the json the column answers -> { day: entry count } as numbers: the same entries the range total counts (COUNT(DISTINCT entry_id)), per day (P2 extra drift, 28 Nov: the group head's "n entries") */
function entriesByDay(raw) {
  const out = {};
  for (const [day, count] of Object.entries(raw || {})) out[day] = Number(count) || 0;
  return out;
}
module.exports = { COLUMN, byDay, drcrByDay, entriesByDay };
