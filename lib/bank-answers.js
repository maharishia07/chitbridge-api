'use strict';
// CALLED BY lib/bank-answers-route.js
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-answers.js - bank flow row 41a (16 Dec 2026): the answers the books already hold for one bank account, so the Bank page can pre-select an account for a statement line.
 * OWNS      answersRead: for ONE bank account of this shop, the cost or income ledger each bank-posted entry was put in, counted by its statement words
 * WHY NO PHRASE HERE  the statement never leaves the device: this reads what the books HOLD, and the device matches its lines against it with the engine's ONE phrase function (CBBankRecon.phrase). Nothing is grouped by words here,
 *           so there is no second matcher: the narration is returned as the entry kept it, minus the "Bank statement <date>: " lead the Bank sheet writes.
 * WIDENED (bank guesses lane, 17 Dec 2026)  ALL entries of the account count, not only those posted from a bank line: a moved-in history carries narration. Each row says its `source`: 'bank_line' (posted from a statement line) or 'history' (any other entry). The device keeps the share rule and the phrase function; a history-only rule is a Likely guess that waits for the owner's tick (the engine marks from_books). An entry with more than one expense/income line votes for none (it would skew the share).
 * FLOW      entries with a line on the bank account, not reversed and not a reversal -> their one P&L line on an active expense or income ledger -> grouped by (narration, ledger, side)
 * TAX KIND (bank P1, 17 Dec 2026)  each row carries `tax_rate` = the rate of the tax line of the SAME entries (the line on one of the pack's tax ledger roles; the line's own stored rate, else the ratio the entry was posted at), null when the entries carry no tax line. The device turns the rate into the pack's own tax kind with the engine's list (bank-answers.js); a rule row so carries ledger AND tax kind from one past answer, never a kind guessed from the ledger's name. A kind with NO tax line (gst free, input taxed) is not recorded in the books, so it is not carried.
 * RULES     (a) only entries whose other line is on an expense or income ledger count (a receipt, a bill payment, a transfer has none); (b) the P&L line, never the GST or the bank line; (c) reversed entries and reversals do not vote; (d) an inactive or group ledger is skipped;
 *           (e) the hint's strength (n, share) is the device's to judge; (f) the tax kind is carried only through the tax line of the same entries (see TAX KIND)
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (a read; nothing is posted or changed)
 */
const { postedFromBankLineSql } = require('./bank-source-ref');
const MAX_ROWS = 3000;
const LEAD = /^Bank statement [^:]*:\s*/i;

/** the rows of the read: one per (narration, ledger, side, source, tax rate) with how often and when last. taxRoles = the pack's own tax ledger roles (books-other-side.taxRolesOf): the tax line of an entry is read ON them, never by an account's name */
async function answersRead(db, entityId, account, taxRoles) {
  const result = await db.query(
    `SELECT q.narration, q.account_id, q.account_code, q.account_name, q.nature, q.side, q.source, q.tax_rate, COUNT(DISTINCT q.entry_id)::int AS n, MAX(q.day)::text AS last_date
       FROM (SELECT en.entry_id, en.narration AS narration, pl.account_id AS account_id, pa.code AS account_code, pa.name AS account_name, pa.nature AS nature,
                    CASE WHEN pl.dr_minor > 0 THEN 'out' ELSE 'in' END AS side, CASE WHEN ${postedFromBankLineSql('en')} THEN 'bank_line' ELSE 'history' END AS source, COALESCE(en.doc_date, en.posting_date) AS day,
                    CASE WHEN tx.tax_minor > 0 THEN COALESCE(tx.line_rate, ROUND(100.0 * tx.tax_minor / NULLIF(pl.dr_minor + pl.cr_minor, 0))) END AS tax_rate
               FROM journal_entry en
               JOIN journal_line bl ON bl.entity_id = en.entity_id AND bl.entry_id = en.entry_id AND bl.account_id = $2
               JOIN journal_line pl ON pl.entity_id = en.entity_id AND pl.entry_id = en.entry_id AND pl.account_id <> $2
               JOIN ledger_account pa ON pa.entity_id = pl.entity_id AND pa.account_id = pl.account_id AND pa.nature IN ('expense', 'income') AND NOT pa.is_group AND pa.active IS NOT FALSE
               LEFT JOIN LATERAL (SELECT COALESCE(MAX(tl.dr_minor + tl.cr_minor), 0)::bigint AS tax_minor, MAX(CASE WHEN tl.tax_rate ~ '^[0-9]+([.][0-9]+)?$' THEN tl.tax_rate::numeric END) AS line_rate
                                    FROM journal_line tl JOIN ledger_account ta ON ta.entity_id = tl.entity_id AND ta.account_id = tl.account_id
                                   WHERE tl.entity_id = en.entity_id AND tl.entry_id = en.entry_id AND ta.role = ANY($3::text[])) tx ON TRUE
              WHERE en.entity_id = $1 AND en.reverses_entry_id IS NULL
                AND (SELECT COUNT(*) FROM journal_line ol JOIN ledger_account oa ON oa.entity_id = ol.entity_id AND oa.account_id = ol.account_id WHERE ol.entity_id = en.entity_id AND ol.entry_id = en.entry_id AND oa.nature IN ('expense', 'income')) = 1
                AND NOT EXISTS (SELECT 1 FROM journal_entry rv WHERE rv.entity_id = en.entity_id AND rv.reverses_entry_id = en.entry_id)
                AND COALESCE(en.narration, '') <> '') q
      GROUP BY q.narration, q.account_id, q.account_code, q.account_name, q.nature, q.side, q.source, q.tax_rate
      ORDER BY MAX(q.day) DESC LIMIT ${MAX_ROWS}`,
    [entityId, account.account_id, Array.from(taxRoles || [])]
  );
  return rowsOf(result.rows);
}

/** the rows as the page reads them: the narration without the Bank sheet's lead, merged where two stored narrations read the same once the lead is gone */
function rowsOf(rows) {
  const merged = new Map();
  for (const row of rows || []) {
    const narration = require('./books-narration').inWords(String(row.narration || '')).replace(LEAD, '').trim().slice(0, 120);
    if (!narration) continue;
    const source = row.source === 'bank_line' ? 'bank_line' : 'history', rate = row.tax_rate == null ? null : Number(row.tax_rate), key = [narration, row.account_code, row.side, source, rate].join('|'), seen = merged.get(key);
    if (seen) {
      seen.n += Number(row.n);
      if (String(row.last_date) > String(seen.last_date)) seen.last_date = row.last_date;
    } else merged.set(key, { narration, account_code: String(row.account_code), account_name: row.account_name, side: row.side, source, tax_rate: rate, n: Number(row.n), last_date: row.last_date });
  }
  return Array.from(merged.values());
}

module.exports = { answersRead, rowsOf, MAX_ROWS };
