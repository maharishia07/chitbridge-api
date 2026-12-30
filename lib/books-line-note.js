// @stage tested
// CALLED BY lib/books-manual.givenLines · lib/books.js composeLines · lib/books-store.insertLines
// @stage-note [BOOKS · JOURNAL] the description of each line of a typed journal (b991 journal_line.note).
'use strict';
// CARD  14-accounting/ledger-accounts-day-book-entries-reverse
/**
 * lib/books-line-note.js - the words on one line of a journal
 * OWNS      noteIn(raw) → the words to keep, or undefined · ofEvent(event, index) → the posted line's words · readyFor(lines) → is the column there for a line that has words · marked(events) (GET /events)
 * FLOW      a typed line's `note` ──▶ trimmed, one line of plain text, at most 200 ──▶ rides the typed journal's line (the engine passes no words, so they are read from the event by the line's place)
 *           ──▶ written once b991 has run; before it the journal posts as before. No figure reads it.
 * RISK      words only: no figure, account or period reads them. Text from a person is one line, plain, at most 200.
 * OWNER     cb-accounting
 */
const MOST = 200;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** the words as sent → trimmed, or undefined when there are none; anything else is refused in words */
function noteIn(raw) {
  if (raw === undefined || raw === null) return undefined;
  const refuse = require('./books-period').refuse;
  if (typeof raw !== 'string') throw refuse('The description of a line is text. Nothing was posted.');
  const words = raw.trim();
  if (CONTROL.test(words)) throw refuse('The description of a line is plain text on one line. Nothing was posted.');
  if (words.length > MOST) throw refuse('The description of a line holds at most ' + MOST + ' characters. Nothing was posted.');
  return words || undefined;
}

/** a typed journal's posted lines keep the order of the typed ones: the words of the line at this place */
const ofEvent = (event, index) => (event.type === 'manual' && ((event.lines || [])[index] || {}).note) || null;

/** the column is written only for lines that have words, and only once b991 has run */
const readyFor = async (lines) => lines.some((line) => !!line.note) && require('./schema').hasColumn('journal_line', 'note');

/** the form draws a description on each line only where the words are kept: `line_note: true` on the journal of GET /events, absent before b991 */
const marked = async (events) => ((await require('./schema').hasColumn('journal_line', 'note')) ? events.map((one) => (one.kind === 'journal' ? Object.assign({}, one, { line_note: true }) : one)) : events);

module.exports = { noteIn, ofEvent, readyFor, marked, MOST };
