'use strict';
/**
 * lib/books-source-gen.js — a bank line whose entry was REVERSED posts again under the SAME reference (b947, bank P1, 17 Dec 2026).
 * OWNER     cb-finance
 * RISK      money (decides whether a repeat of a reference is a replay or a fresh entry)
 * OWNS      ready() (has b947 run) · released(seen, sourceRef) (THE ONE answer to "is this reference still held?") · repostable(seen, event) → true and event.source_gen set for a released line · column(header, values) (the source_gen column of an insert)
 * CALLED BY lib/books-duplicate.js replayOf · lib/books.js previewEntry · lib/books-store.js optionalEntryColumns
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * FLOW      the latest entry under the reference (books-store entryBySource: reversal_entry_no, tries) ──▶ reversed + a BANK-LINE reference ──▶ the event posts as generation `tries` ──▶ one new entry, same source_ref
 * ⭐ ONE RULE: "an entry that was reversed is no longer the line's entry" — lib/bank-rec-log.postedBankRefs (the posted feed) reads it the same way. Only a bank-line reference (lib/bank-source-ref FORMS) re-posts: an invoice, a chit
 *   or a close that was reversed stays answered as before (a reconciler must never bring a cancelled bill back). Before b947 ready() is false and nothing changes: the repeat answers "reversed: true".
 */
const ready = async () => require('./schema').hasColumn('journal_entry', 'source_gen');
/**
 * THE ONE answer to "is this reference still held?": NOT when the latest entry under it is reversed and it names a bank line. The line may then be answered again, with ANY answer (another cost, another
 * party, another payee): a wrong answer is corrected by undoing it and answering again. The new entry keeps the reference, so first entry, reversal and new entry read as one chain.
 */
async function released(seen, sourceRef, payRef) {
  if (!(seen && seen.reversal_entry_no && require('./bank-source-ref').bankLineOf(sourceRef, payRef))) return false;
  return payRef ? require('./schema').hasColumn('books_payment', 'client_gen') : ready(); /* a payment's reference is held by books_payment (b990), an entry's by journal_entry (b947) */
}
/** a released line's event is the line's next generation (true), else false */
async function repostable(seen, event) {
  if (event.type === 'reversal' || !(await released(seen, event.source_ref))) return false;
  event.source_gen = Number(seen.tries) || 1;
  return true;
}
/** the extra insert column of a re-post (generation above 0 only); pushes its value → { columns, marks } */
async function column(header, values) {
  if (!(header.source_gen > 0) || !(await ready())) return { columns: '', marks: '' };
  values.push(header.source_gen);
  return { columns: ', source_gen', marks: ',$' + values.length };
}
module.exports = { ready, released, repostable, column };
