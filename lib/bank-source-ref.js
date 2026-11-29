/**
 * bank-source-ref.js — the bank line an entry was posted from, read off its source_ref (R7-07)
 * OWNER     cb-accounting
 * RISK      low (a read of a stored text; nothing is posted or worked out)
 * OWNS      bankLineOf(source_ref, pay_ref?) → { fingerprint, place } | { file_hash, line_no } | null · bankRefIn(source_ref, pay_ref?) → 'bank:<fingerprint>-<n>' | 'bank:<hash>:<n>' | null (the ONE reader of these forms) · postedFromBankLineSql(alias) (the SAME rule as SQL, for the counts)
 * CALLED BY lib/books-daybook.js (the Day book entry's `bank_line`) · lib/bank-rec-log.js (which entries count as posted from a bank line: the reconciliation exceptions, the posted feed) · lib/books-evidence.js (SRC-1: an entry posted from a bank line IS sourced: /attention no_source, no_file, the chip)
 * FLOW      journal_entry.source_ref (manual:bank:<fp>-<n> · manual:bank:<hash>:<n> · ev:<kind>:bank:<fp>-<n>) → the line's key, no more
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ SRC-1 ONE DEFINITION OF "SOURCED BY A BANK LINE": the statement line IS the source document of an entry posted from it (the auditor vouches the entry to the bank statement). Three doors keep the line in three places and all count:
 *   POST /entries source_ref manual:bank:… · POST /events source_ref ev:<kind>:bank:… (a bank fee, a contra/transfer, an expense, an income) · POST /payments books_payment.client_ref bank:… with source_ref pay:<id>.
 *   bankLineOf (JS, the Day book chip) and postedFromBankLineSql (SQL, the /attention counts) read the SAME FORMS text, so they cannot drift. A manual entry with no bank line stays "no source"; the tax-invoice flag never reads this.
 * ⭐ ONE DEFINITION (R7 circle, p3): a typed expense or income from a bank line (ev:<kind>:bank:…, POST /events) IS posted from that line, so it counts as posted for the reconciliation exceptions
 *   exactly like manual:bank:… (POST /entries). lib/bank-rec-log.js reads both through here; it holds no second pattern. (A receipt or payment, pay:<id>, keeps the ref on books_payment and is matched there.)
 */
'use strict';

/** manual:bank:<file hash>:<line> (old) · manual:bank:<fingerprint, 24 hex>-<place> · ev:<kind>:bank:<fingerprint>-<place> (a typed expense or income from POST /events) */
const FORMS = /^(?:manual|ev:[a-z_]+):bank:(?:([^:]+):(\d+)|([0-9a-f]{24})-(\d{1,4}))$/;

/** the bank ref a POST /payments entry keeps on books_payment.client_ref ('bank:<fp>-<n>' · 'bank:<hash>:<n>'), as the source_ref form the one pattern reads; '' when the payment did not come from a bank line */
const payFormOf = (payRef) => (String(payRef || '').startsWith('bank:') ? 'manual:' + payRef : '');

/** the key of the statement line a source_ref names (payRef: the client_ref of the books_payment a pay:<id> entry points at), or null when the entry did not come from a bank line */
function bankLineOf(sourceRef, payRef) {
  const found = FORMS.exec(payFormOf(payRef) || String(sourceRef || ''));
  if (!found) return null;
  return found[3] ? { fingerprint: found[3], place: Number(found[4]) } : { file_hash: found[1], line_no: Number(found[2]) };
}

/** the bank ref the entry was posted under ('bank:<fingerprint>-<n>' · 'bank:<hash>:<n>'), the same text for either door, or null */
function bankRefIn(sourceRef, payRef) {
  const line = bankLineOf(sourceRef, payRef);
  if (!line) return null;
  return line.fingerprint ? 'bank:' + line.fingerprint + '-' + line.place : 'bank:' + line.file_hash + ':' + line.line_no;
}

/**
 * the same rule as SQL: true for a journal_entry row (alias) posted from a bank line by any of the three doors. The pattern is FORMS' own text (a Postgres regex reads it as it stands), the payment join is the pay: door.
 * An entry's sourcing is decided here and nowhere else; /attention (books-evidence) embeds it.
 */
const postedFromBankLineSql = (alias) =>
  `(${alias}.source_ref ~ '${FORMS.source}' OR EXISTS (SELECT 1 FROM books_payment bpay WHERE bpay.entity_id = ${alias}.entity_id AND ${alias}.source_ref = 'pay:' || bpay.payment_id::text AND bpay.client_ref LIKE 'bank:%'))`;

module.exports = { bankLineOf, bankRefIn, postedFromBankLineSql, FORMS_SOURCE: FORMS.source };
