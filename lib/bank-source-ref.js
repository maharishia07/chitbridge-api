/**
 * bank-source-ref.js — the bank line an entry was posted from, read off its source_ref (R7-07)
 * OWNER     cb-accounting
 * RISK      low (a read of a stored text; nothing is posted or worked out)
 * OWNS      bankLineOf(source_ref) → { fingerprint, place } | { file_hash, line_no } | null
 * CALLED BY lib/books-daybook.js (the Day book entry's `bank_line`, so an auditor goes from the entry to its statement line)
 * FLOW      journal_entry.source_ref (manual:bank:<fp>-<n> · manual:bank:<hash>:<n> · ev:<kind>:bank:<fp>-<n>) → the line's key, no more
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ The same two source_ref forms are read by lib/bank-rec-log.js POSTED_REF (bankr7's file): that reader should call this one; until it does, this file names the forms in one place for the Day book.
 */
'use strict';

/** manual:bank:<file hash>:<line> (old) · manual:bank:<fingerprint, 24 hex>-<place> · ev:<kind>:bank:<fingerprint>-<place> (a typed expense or income from POST /events) */
const FORMS = /^(?:manual|ev:[a-z_]+):bank:(?:([^:]+):(\d+)|([0-9a-f]{24})-(\d{1,4}))$/;

/** the key of the statement line a source_ref names, or null when the entry did not come from a bank line */
function bankLineOf(sourceRef) {
  const found = FORMS.exec(String(sourceRef || ''));
  if (!found) return null;
  return found[3] ? { fingerprint: found[3], place: Number(found[4]) } : { file_hash: found[1], line_no: Number(found[2]) };
}

module.exports = { bankLineOf };
