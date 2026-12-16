'use strict';
// CALLED BY lib/bank-answers-route.js
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-answers.js - bank flow row 41a (16 Dec 2026): the answers the books already hold for one bank account, so the Bank page can pre-select an account for a statement line.
 * OWNS      answersRead: for ONE bank account of this shop, the cost or income ledger each bank-posted entry was put in, counted by its statement words
 * WHY NO PHRASE HERE  the statement never leaves the device: this reads what the books HOLD, and the device matches its lines against it with the engine's ONE phrase function (CBBankRecon.phrase). Nothing is grouped by words here,
 *           so there is no second matcher: the narration is returned as the entry kept it, minus the "Bank statement <date>: " lead the Bank sheet writes.
 * FLOW      entries with a line on the bank account, posted from a bank line (bank-source-ref.postedFromBankLineSql), not reversed and not a reversal -> their one P&L line on an active expense or income ledger -> grouped by (narration, ledger, side)
 * RULES     (a) only entries whose other line is on an expense or income ledger count (a receipt, a bill payment, a transfer has none); (b) the P&L line, never the GST or the bank line; (c) reversed entries and reversals do not vote; (d) an inactive or group ledger is skipped;
 *           (e) the hint's strength (n, share) is the device's to judge; (f) NO tax kind is carried: the owner is still asked it
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (a read; nothing is posted or changed)
 */
const { postedFromBankLineSql } = require('./bank-source-ref');
const MAX_ROWS = 3000;
const LEAD = /^Bank statement [^:]*:\s*/i;

/** the rows of the read: one per (narration, ledger, side) with how often and when last */
async function answersRead(db, entityId, account) {
  const result = await db.query(
    `SELECT en.narration AS narration, pl.account_id AS account_id, pa.code AS account_code, pa.name AS account_name, pa.nature AS nature,
            CASE WHEN pl.dr_minor > 0 THEN 'out' ELSE 'in' END AS side, COUNT(DISTINCT en.entry_id)::int AS n, MAX(COALESCE(en.doc_date, en.posting_date))::text AS last_date
       FROM journal_entry en
       JOIN journal_line bl ON bl.entity_id = en.entity_id AND bl.entry_id = en.entry_id AND bl.account_id = $2
       JOIN journal_line pl ON pl.entity_id = en.entity_id AND pl.entry_id = en.entry_id AND pl.account_id <> $2
       JOIN ledger_account pa ON pa.entity_id = pl.entity_id AND pa.account_id = pl.account_id AND pa.nature IN ('expense', 'income') AND NOT pa.is_group AND pa.active IS NOT FALSE
      WHERE en.entity_id = $1 AND ${postedFromBankLineSql('en')} AND en.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM journal_entry rv WHERE rv.entity_id = en.entity_id AND rv.reverses_entry_id = en.entry_id)
        AND COALESCE(en.narration, '') <> ''
      GROUP BY en.narration, pl.account_id, pa.code, pa.name, pa.nature, CASE WHEN pl.dr_minor > 0 THEN 'out' ELSE 'in' END
      ORDER BY MAX(COALESCE(en.doc_date, en.posting_date)) DESC LIMIT ${MAX_ROWS}`,
    [entityId, account.account_id]
  );
  return rowsOf(result.rows);
}

/** the rows as the page reads them: the narration without the Bank sheet's lead, merged where two stored narrations read the same once the lead is gone */
function rowsOf(rows) {
  const merged = new Map();
  for (const row of rows || []) {
    const narration = String(row.narration || '').replace(LEAD, '').trim().slice(0, 120);
    if (!narration) continue;
    const key = [narration, row.account_code, row.side].join('|'), seen = merged.get(key);
    if (seen) {
      seen.n += Number(row.n);
      if (String(row.last_date) > String(seen.last_date)) seen.last_date = row.last_date;
    } else merged.set(key, { narration, account_code: String(row.account_code), account_name: row.account_name, side: row.side, n: Number(row.n), last_date: row.last_date });
  }
  return Array.from(merged.values());
}

module.exports = { answersRead, rowsOf, MAX_ROWS };
