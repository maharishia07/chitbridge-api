'use strict';
/**
 * lib/books-ledger-lines.js — the lines of GET /ledger/:account, built in ONE place (moved out of routes/books.js, 13 Dec 2026, so the route stays under its readability ratchet; nothing changed in the lines).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      linesOf(rows, firstRunning, { pg, taxRoles }) → { lines, run } (each journal line as the Ledger page reads it, with the running balance; `run` = the balance after the last line)
 * CALLED BY routes/books.js GET /ledger/:account
 * FLOW      the route's rows (entryLines or entryPage) ──▶ linesOf ──▶ lines + the running balance ──▶ the Ledger page and its closing readers
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * A newest-first page (desc) carries no running balance: it runs oldest first from the opening.
 */
const Daybook = require('./books-daybook');
const booksEngines = require('./books-engines');
const OtherSide = require('./books-other-side');
const { WORD, sourceOf, traceOf } = Daybook;
/** the page's rows → the ledger's lines and the running balance after the last row */
function linesOf(rows, first, { pg, taxRoles }) {
  const desc = !!(pg && pg.desc);
  let running = first;
  const lines = rows.map((item) => {
    running += Number(item.dr_minor) - Number(item.cr_minor);
    return {
      date: booksEngines.ymd(item.posting_date),
      doc_date: booksEngines.ymd(item.doc_date),
      what: item.narration || WORD[item.event_type] || item.event_type,
      ref: item.entry_no,
      entry_id: item.entry_id,
      entry_no: item.entry_no,
      event_type: item.event_type,
      reverses_entry_id: item.reverses_entry_id || null,
      reversed_by: item.reversed_by || null,
      source_chit_id: item.source_chit_id,
      source: sourceOf(item), ...traceOf(item) /* P-H: who and when */,
      party_id: item.party_id, note: item.note || null,
      party_name: OtherSide.partyNameOf(item.entry_lines) /* W15-89b: who the entry names, read in the same statement */,
      other: OtherSide.otherOf(item.entry_lines, item, taxRoles) /* W15-89b: the entry's other side: { code, name } · { code: null, name: 'Split', count } · null */,
      dr_minor: Number(item.dr_minor),
      cr_minor: Number(item.cr_minor),
      running_minor: desc ? null : running /* l16-scale: a newest-first page carries no running balance (it runs oldest first from the opening); the range closing_minor stays */
    };
  });
  return { lines, run: running };
}
module.exports = { linesOf };
