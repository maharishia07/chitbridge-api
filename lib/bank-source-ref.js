/**
 * bank-source-ref.js — the bank line an entry was posted from, read off its source_ref (R7-07)
 * OWNER     cb-accounting
 * RISK      low (a read of a stored text; nothing is posted or worked out)
 * OWNS      bankLineOf(source_ref) → { fingerprint, place } | { file_hash, line_no } | null · bankRefIn(source_ref) → 'bank:<fingerprint>-<n>' | 'bank:<hash>:<n>' | null (the ONE reader of these forms)
 * CALLED BY lib/books-daybook.js (the Day book entry's `bank_line`) · lib/bank-rec-log.js (which entries count as posted from a bank line: the reconciliation exceptions, the posted feed)
 * FLOW      journal_entry.source_ref (manual:bank:<fp>-<n> · manual:bank:<hash>:<n> · ev:<kind>:bank:<fp>-<n>) → the line's key, no more
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ ONE DEFINITION (R7 circle, p3): a typed expense or income from a bank line (ev:<kind>:bank:…, POST /events) IS posted from that line, so it counts as posted for the reconciliation exceptions
 *   exactly like manual:bank:… (POST /entries). lib/bank-rec-log.js reads both through here; it holds no second pattern. (A receipt or payment, pay:<id>, keeps the ref on books_payment and is matched there.)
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

/** the bank ref the entry was posted under ('bank:<fingerprint>-<n>' · 'bank:<hash>:<n>'), the same text for either door, or null */
function bankRefIn(sourceRef) {
  const line = bankLineOf(sourceRef);
  if (!line) return null;
  return line.fingerprint ? 'bank:' + line.fingerprint + '-' + line.place : 'bank:' + line.file_hash + ':' + line.line_no;
}

module.exports = { bankLineOf, bankRefIn };
