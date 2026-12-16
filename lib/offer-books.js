'use strict';
/**
 * offer-books.js — the books' view of an offer: the sales its trace tag adds up to (MK-C option 2)
 * OWNER     cb-marketing
 * RISK      money
 * OWNS      the books' view of an offer: what the sales lines TAGGED with an offer id (journal_line.offer_id, b928, MK-C option 2) add up to — a trace read, the posting itself stays NET.
 * CALLED BY lib/marketing-results.js (the by_offer block of GET /api/marketing/came-back) · tests/offer-trace.test.cjs
 * FLOW      journal_entry (posting day in the window, reversals net by the swapped sides) → journal_line where offer_id is set → per offer: sales (Cr − Dr), entries
 * CARD      12-marketing/README
 */
const { withEntity } = require('../db');
const schema = require('./schema');
const { salesLedgerSql } = require('./books-store-sql'); /* the ONE "this ledger is Sales" predicate: the same text the practice, the P&L gross and the Day book read */

/** the offers' sales per offer id AND currency (never added across currencies) from the ledger, the window since..until inclusive: [{ offer_id, currency, sales_minor, entries }] — [] and migrated:false before b928. Figure offer.sales: a subset of Sales income by construction (same role rule, same window) */
async function salesByOffer(owner, since, until) {
  if (!(await schema.hasColumn('journal_line', 'offer_id'))) return { migrated: false, rows: [] };
  const read = await withEntity(owner, (db) =>
    db.query(
      `SELECT l.offer_id::text AS offer_id, l.currency, SUM(l.cr_minor - l.dr_minor)::bigint AS sales_minor, COUNT(DISTINCT l.entry_id)::int AS entries
         FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id
         JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
        WHERE l.entity_id = $1 AND l.offer_id IS NOT NULL AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND ${salesLedgerSql('a', '$1')}
        GROUP BY l.offer_id, l.currency ORDER BY sales_minor DESC, l.offer_id, l.currency`,
      [owner, since, until]
    )
  );
  return { migrated: true, rows: read.rows.map((item) => ({ offer_id: item.offer_id, currency: item.currency, sales_minor: Number(item.sales_minor), entries: item.entries })) };
}

module.exports = { salesByOffer };
