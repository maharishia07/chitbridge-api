/**
 * lib/ledger-months.js — the month bands of one ledger (ACC-381): per calendar month with activity, Σ Dr, Σ Cr and the running close, from the server.
 *
 * OWNER     cb-accounting
 * RISK      money (the bands must add up to the ledger's own totals)
 * OWNS      GET /api/books/ledger/:account `months` — [{ month 'YYYY-MM', debit_minor, credit_minor, closing_minor }] in minor units. One SQL (books-store monthSums, the SAME
 *           lines text as pageSums: books-store-sql ledgerLinesSql; account · party · range · period 0 left out when the opening already holds it), so the
 *           bands add up to the range's totals and the last closing IS closing_minor; never the loaded page added up (a paged read shows one page only).
 * CALLED BY routes/books.js (the ledger route). A month with no line is not listed; its closing is the previous band's.
 * FLOW      ledger route → books-store monthSums (one SQL, the ledger's lines) → running close per month → months[] on the answer
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';

/** the bands: the opening carried through each month's Dr − Cr (pure) */
function bands(opening, rows) {
  let run = Number(opening) || 0;
  return rows.map((row) => {
    const debit = Number(row.dr) || 0,
      credit = Number(row.cr) || 0;
    run += debit - credit;
    return { month: row.month, debit_minor: debit, credit_minor: credit, closing_minor: run };
  });
}

/** Σ Dr / Σ Cr per posting month: the ONE SQL is books-store monthSums (the same lines text as pageSums); this name stays so the ledger route's call, and its sign-off, are unchanged */
const monthSums = (...args) => require('./books-store').monthSums(...args);

module.exports = { monthSums, bands };
