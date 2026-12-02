'use strict';
/**
 * lib/books-box-rows.js — W-40: the ledgers a return box lists beyond the chart's own roles: the ones the period's ROWS sit on for a role that exists only on rows.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      withRowLedgers(listed, roles, rows, chart) → listed + { code, name } for each row of one of `roles` whose code is not listed yet
 * CALLED BY lib/books-period.boxesOf (the ONE lister of a box's ledgers)
 * FLOW      the box's chart ledgers (by role) ──▶ + the ledgers of the rows the engine read the box from (AU G1's sales_taxed_other: GST-taxed income on Sundry income, books-period-taxed) ──▶ splitBoxes reads each ledger's figure from the engine
 * CARD      14-accounting/README
 * ⭐ ONE READER: the drill lists the same rows the box was read from; it never sums anything itself (a mismatch is shown by split_ok, never recomputed).
 */
/** `listed` plus the ledgers of the rows whose role is one of `roles` and whose code is not in it yet (the name from the row, else the chart's, else the code) */
function withRowLedgers(listed, roles, rows, chart) {
  const out = listed.slice();
  (rows || []).forEach((row) => {
    if (roles.indexOf(row.role) < 0 || out.some((item) => item.code === String(row.code))) return;
    const named = (chart || []).find((item) => String(item.code) === String(row.code));
    out.push({ code: String(row.code), name: row.name || (named && named.name) || String(row.code) });
  });
  return out;
}
module.exports = { withRowLedgers };
