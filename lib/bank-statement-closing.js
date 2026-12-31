'use strict';
// @stage tested
// lib/bank-statement-closing.js — whose closing counts when statements of one account end on one day
// OWNER     cb-accounting
// OWNS      WHOSE CLOSING COUNTS when statements of one account end on the same day (A1, 31 Dec 2026: the client list and the client's Bank page read two different ones). Nothing is deleted or hidden: the others stay in the statement box, and the answer says that another closing stands on that day.
// RULE      of the statements that carry their own closing, the one that starts latest, then the one added last (seq). None carries one: the same order over the closings signed for that day.
// FLOW      the statements of one day -> countingOf -> the closing that counts and how many disagree -> sameDayOf (the sentence) · marksOf(rows) lays both on the statement that counts, for the Bank page
// RISK      money
// CALLED BY lib/books-practice-bank.js (the firm's client list) · lib/bank-statement-page.js (the statements the Bank page reads)
// CARD      16-finance/bank-reconciliation-and-bank-rail

const { dayWords } = require('./books-lock-note');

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

/** every statement of the days asked -> Map(id -> what to lay on that row). Only the statement that counts on its day is told anything: counting_minor (the figure), and same_day when another stands there */
function marksOf(rows) {
  const ends = new Map();
  for (const row of rows) {
    const end = row.account_id + ' ' + row.period_to;
    ends.set(end, (ends.get(end) || []).concat(row));
  }
  const marks = new Map();
  for (const sameDay of ends.values()) {
    const { counts, closing_minor, statements } = countingOf(sameDay);
    if (!counts) continue;
    marks.set(counts.id, Object.assign({ counting_minor: Number(closing_minor) }, statements ? { same_day: sameDayOf(counts.period_to, statements) } : {}));
  }
  return marks;
}

module.exports = { countingOf, sameDayOf, marksOf };
