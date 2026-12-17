/**
 * books-journal-head.js — the journal_entry header a posted event writes (moved out of books.js, whose size row may not grow; the code is moved, not changed).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      journalHead(entryEvent, posted, docDate, when) → the header columns of the entry: dates, source, event type, rule version, narration, currency, total, tax period and close
 * CALLED BY lib/books.js writeJournal (the one caller) · tests/books-lib-units.test.cjs
 * FLOW      the event + the composed posting (rule, totals, currency) + the dates ──▶ one plain object ──▶ writeLines adds the number, series and year ──▶ S.writeEntry
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ Pure: no database, no writes, no figure of its own: every value is copied from what composeEntry already decided.
 */
'use strict';
/** the journal_entry header a posted event writes (the number, series and year are added by writeLines in lib/books.js) */
function journalHead(entryEvent, posted, docDate, when) {
  return {
    posting_date: when.date,
    doc_date: docDate,
    source_chit_id: entryEvent.source_chit_id,
    source_ref: entryEvent.source_ref,
    source_chit_ids: entryEvent.source_chit_ids,
    event_type: entryEvent.type,
    rule_version: posted.rule,
    reverses_entry_id: null,
    is_opening: !!posted.is_opening,
    narration: posted.narration || entryEvent.narration || null,
    currency: posted.currency,
    total_minor: posted.totals.dr_minor,
    created_by: entryEvent.by,
    tax_period: entryEvent.tax_period || null /* ACC-336: the period a tax payment names (b849) */,
    tax_close: entryEvent.tax_close || null /* ACC-336: the figures a tax close used (b854) */,
    source_gen: entryEvent.source_gen || 0 /* b947: the generation of a bank line posted again after its entry was reversed (lib/books-source-gen) */,
    file_id: entryEvent.file_id || null /* b942: the kept statement file a bank-line entry was posted from (lib/bank-statement-undo.fileColumn decides whether it is written) */
  };
}
module.exports = { journalHead };
