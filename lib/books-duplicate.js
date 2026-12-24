'use strict';
/**
 * lib/books-duplicate.js — what a repeated source_ref answers: the first entry, and (BA-F-01) whether the books have since reversed it.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      answerOf(seen, day) → the duplicate answer of lib/books duplicateAnswer · replayOf(handle, seen, event, opts, day) → that answer, or null when a reversed bank line posts again (opts.onSeen / opts.onRepost are the door's own looks at the body)
 * CALLED BY lib/books.js duplicateAnswer
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * FLOW      the stored entry under the reference (books-store entryBySource, with reversal_entry_no) ──▶ { ok, duplicate: true, entry_id, entry_no, posting_date [, reversed, reversal_entry_no, note] }
 * ⭐ b947: a BANK-LINE reference whose entry was reversed posts again under the same reference (replayOf, lib/books-source-gen). Any other reference: one entry per reference, ever (journal_entry_src_uq): a reference whose entry was reversed cannot post again, so the answer SAYS it was reversed and the page never reads "already posted" as "in the books".
 */
const answerOf = (seen, day) =>
  Object.assign(
    { ok: true, duplicate: true, entry_id: seen.entry_id, entry_no: seen.entry_no, posting_date: day },
    seen.reversal_entry_no
      ? { reversed: true, reversal_entry_no: seen.reversal_entry_no, note: 'Entry ' + seen.entry_no + ' was posted under this reference and has since been reversed (' + seen.reversal_entry_no + '). The reference cannot post again: send the line under a new reference.' }
      : {}
  );
/** what a repeated reference answers: a bank line whose entry was reversed is posted again (null, the event now carries its generation: lib/books-source-gen); otherwise the door's own look at the body (onSeen), then the replay */
async function replayOf(handle, seen, event, opts, day) {
  if (await require('./books-source-gen').repostable(seen, event)) {
    if (opts && opts.onRepost) await opts.onRepost(handle, seen); /* a door that made no look before the write (the batch) compares the body here, under the reference's lock: another body is refused (thrown) */
    return null;
  }
  if (opts && opts.onSeen) await opts.onSeen(handle, seen);
  return answerOf(seen, day);
}
module.exports = { answerOf, replayOf };
