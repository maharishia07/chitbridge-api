'use strict';
/**
 * lib/bank-statement-closing.js — WHOSE CLOSING COUNTS when statements of one account end on the same day (A1, 31 Dec 2026: the client list and the client's Bank page read two different ones).
 * OWNS      that one choice. Nothing is deleted or hidden: the others stay in the statement box, and the answer says that another closing stands on that day.
 * RULE      of the statements that carry their own closing, the one that starts latest, then the one added last (seq). None carries one: the same order over the closings signed for that day.
 * CALLED BY lib/books-practice-bank.js (the firm's client list) · lib/bank-statement-page.js (the statements the Bank page reads)
 */

const { dayWords } = require('./bank-statement-file');

const given = (value) => value != null;
const latestFirst = (a, b) => String(b.period_from).localeCompare(String(a.period_from)) || Number(b.seq) - Number(a.seq);

/** the statements of ONE account that end on ONE day -> { counts (or null), closing_minor, statements (how many carry a closing, when they disagree; else 0) } */
function countingOf(sameDay) {
  const own = sameDay.filter((file) => given(file.closing_minor));
  const closingOf = own.length ? (file) => file.closing_minor : (file) => file.signed_minor;
  const closed = (own.length ? own : sameDay.filter((file) => given(file.signed_minor))).sort(latestFirst);
  const counts = closed[0] || null;
  if (!counts) return { counts: null, closing_minor: null, statements: 0 };
  const disagree = closed.some((file) => Number(closingOf(file)) !== Number(closingOf(counts)));
  return { counts, closing_minor: closingOf(counts), statements: disagree ? closed.length : 0 };
}

/** what both places say when another closing stands on the day; null when none does */
const sameDayOf = (day, statements) => (statements ? { day, statements, words: (statements === 2 ? 'Two' : statements) + ' statements end on ' + dayWords(day) + ' with different closing balances.' } : null);

module.exports = { countingOf, sameDayOf };
