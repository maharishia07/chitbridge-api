'use strict';
/**
 * books-day-sales.js - the Day book's Sales per day, read by the SERVER over the whole range (DRIFT per-day sales, 28 Nov 2026).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the statement books-store.pageSums runs when the Day book asks (`withDaySales`) and the reading of its answer: { 'YYYY-MM-DD': Sales minor }.
 *           Sales = Cr - Dr on the accounts whose role starts 'sales' - the P&L's rule (books-report-period.grossOf) and books-daybook.salesOf's, per line.
 * CALLED BY books-store.pageSums (the range totals and the three per-day maps in ONE statement: no extra trip) <- books-daybook.linesRead <- GET /api/books/daybook.
 * FLOW      pageSums -> rangeSums -> sales_by_day (json: day -> minor as text) -> byDay() -> numbers, a day that nets to 0 left out.
 *           DRIFT Dr/Cr per day (28 Nov 2026, drift11): the SAME file and statement also answers { 'YYYY-MM-DD': { dr_minor, cr_minor } } for EVERY day of the range - the Day book's group head (day, week, month) reads it, never the loaded page added up (docs/one-figure/daybook-drcr-day.json).
 * CARD      09-counter/README (the Day book's group head, web cap-books.bkDvGroupSales, reads it; docs/one-figure/daybook-sales-day.json)
 */
const { salesLedgerSql } = require('./books-store-sql'); /* the ONE "this ledger is Sales" predicate (role rule of books-pl-class, plus a role-less income ledger in the Sales group): the SQL is the same text, written once */
/**
 * ACC-649 · the Day book's whole-range figures in ONE statement that never joins entries to lines: $1 entity · $2 from · $3 to · $4 the page cursor's date · $5 its entry number. The range's entries, their lines by one array read
 * (as ACC-645's page), and the two put together by grouping on the entry. Right after a bulk add the planner still believes the shop has about one entry, and a join then read every line once per entry (15 s, a 500).
 */
const RANGE_SQL = `WITH h AS MATERIALIZED (SELECT entry_id, posting_date, entry_no FROM journal_entry WHERE entity_id = $1 AND posting_date >= $2::date AND posting_date <= $3::date),
     l AS MATERIALIZED (SELECT entry_id, account_id, dr_minor, cr_minor FROM journal_line WHERE entity_id = $1 AND entry_id = ANY(ARRAY(SELECT entry_id FROM h))),
     u AS (SELECT entry_id, posting_date, entry_no, 0::bigint AS dr, 0::bigint AS cr, 0::bigint AS sales, 0 AS lines FROM h
           UNION ALL
           SELECT entry_id, NULL, NULL, dr_minor, cr_minor, CASE WHEN account_id = ANY(ARRAY(SELECT a2.account_id FROM ledger_account a2 WHERE a2.entity_id = $1 AND ${salesLedgerSql('a2', '$1')})) THEN cr_minor - dr_minor ELSE 0 END, 1 FROM l),
     e AS MATERIALIZED (SELECT max(posting_date) AS posting_date, max(entry_no) AS entry_no, sum(dr) AS dr, sum(cr) AS cr, sum(sales) AS sales FROM u GROUP BY entry_id HAVING sum(lines) > 0),
     d AS (SELECT posting_date::text AS day, sum(dr) AS dr, sum(cr) AS cr, sum(sales) AS sales, count(*) AS n FROM e GROUP BY posting_date)
SELECT (SELECT COUNT(*)::int FROM e) AS entries, (SELECT COALESCE(sum(dr), 0) FROM e) AS dr, (SELECT COALESCE(sum(cr), 0) FROM e) AS cr,
       (SELECT COALESCE(sum(dr), 0) FROM e WHERE $4::date IS NOT NULL AND (posting_date, entry_no) <= ($4::date, $5)) AS before_dr,
       (SELECT COALESCE(sum(cr), 0) FROM e WHERE $4::date IS NOT NULL AND (posting_date, entry_no) <= ($4::date, $5)) AS before_cr,
       (SELECT COALESCE(json_object_agg(day, sales::text ORDER BY day), '{}'::json) FROM d) AS sales_by_day,
       (SELECT COALESCE(json_object_agg(day, json_build_array(dr::text, cr::text) ORDER BY day), '{}'::json) FROM d) AS drcr_by_day,
       (SELECT COALESCE(json_object_agg(day, n::text ORDER BY day), '{}'::json) FROM d) AS entries_by_day`;
/** the figures of the whole range as books-store.pageSums answers them (args: its seven, the account and party unused: the Day book asks neither) */
async function rangeSums(db, args) {
  const [e, from, to, , , afterDate, afterNo] = args;
  const x = (await db.query(RANGE_SQL, [e, from, to, afterDate, afterNo])).rows[0] || {};
  return { entries: Number(x.entries) || 0, dr: Number(x.dr) || 0, cr: Number(x.cr) || 0, before_dr: Number(x.before_dr) || 0, before_cr: Number(x.before_cr) || 0, by_line: false, sales_by_day: byDay(x.sales_by_day), drcr_by_day: drcrByDay(x.drcr_by_day), entries_by_day: entriesByDay(x.entries_by_day) };
}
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
/** the json the column answers -> { day: entry count } as numbers: the same entries the range total counts (each entry that has a line, once), per day (P2 extra drift, 28 Nov: the group head's "n entries") */
function entriesByDay(raw) {
  const out = {};
  for (const [day, count] of Object.entries(raw || {})) out[day] = Number(count) || 0;
  return out;
}
module.exports = { RANGE_SQL, rangeSums, byDay, drcrByDay, entriesByDay };
