/**
 * books-hooks-rows.js — an invoice's per-rate row: lines added UNROUNDED, each total rounded ONCE (a part of books-hooks.js, split out to keep its size row)
 * OWNER     cb-accounting (the posting)
 * RISK      money (the rows are what posts to the ledger and the return)
 * OWNS      sumIntoRow_(row, line) · roundRow_(row, single, round): Athi 18 Dec 2026 (ATHI-DECISIONS 819a5762d item 5) round the TOTAL, not each line
 * CALLED BY lib/books-hooks.js (addLineToRow_ sums, byRateOf rounds, handing in its roundMoney so this file never requires its parent)
 * FLOW      a frozen invoice's lines ──▶ sumIntoRow_ per line (no rounding) ──▶ roundRow_ once per row ──▶ by_rate rows
 * CARD      16-finance/books-posting
 */
'use strict';

const HEADS = [['taxable', 'AssAmt'], ['cgst', 'CgstAmt'], ['sgst', 'SgstAmt'], ['igst', 'IgstAmt']];
/** a line's amounts added into its row, unrounded (cess only when the line carries one, so every other invoice keeps its shape) */
function sumIntoRow_(row, line) {
  if (line.CesAmt) row.cess = (row.cess || 0) + Number(line.CesAmt);
  HEADS.forEach(([head, field]) => { row[head] += Number(line[field] || 0); });
}
/** a row's totals rounded once by the caller's rounder (money.round, half away from zero); cess stays absent when it rounds to nothing */
function roundRow_(row, single, round) {
  ['taxable', 'cgst', 'sgst', 'igst', 'cess', single].forEach((head) => {
    if (head && row[head] !== undefined) row[head] = round(row[head]);
  });
  if (!row.cess) delete row.cess;
}

module.exports = { sumIntoRow_, roundRow_ };
