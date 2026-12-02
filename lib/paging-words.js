'use strict';
/*
 * lib/paging-words.js — the register's standard paging words read by a list that has its OWN names for them (REQ-1133a, lanePage 2 Dec 2026)
 * OWNER     cb-speed
 * RISK      plain
 * OWNS      marksQueryOf(query, refuse, bad): `limit` read as marks_limit and `before` as marks_before; a word sent twice with two values, or `page` / `offset` on a list that pages by a cursor, is REFUSED: never silently ignored.
 * CALLED BY lib/bank-rec-log.js (marksPageOf: GET /api/books/bank/log); the next keyset list with its own names calls it the same way.
 * FLOW      req.query ──▶ marksQueryOf ──▶ the query with the own names filled (or a refusal) ──▶ the list's own reader
 * CARD      28-platform-and-operations/page-limit
 */
const ALIAS = { limit: 'marks_limit', before: 'marks_before' };
const NO_PAGE = ['page', 'offset'];
const isBlank = (value) => value == null || value === '';

/** the query with the standard words read as the list's own; `bad` = { limit: [sentence, code], before: [sentence, code] } (the list's own refusals) */
function marksQueryOf(query, refuse, bad) {
  const given = Object.assign({}, query || {});
  NO_PAGE.forEach((word) => {
    if (!isBlank(given[word])) throw refuse('This list pages by a cursor: send before (the marks_next of the last answer), not ' + word + '.', bad.before[1], 400);
  });
  Object.keys(ALIAS).forEach((word) => {
    const own = ALIAS[word];
    if (isBlank(given[word])) return;
    if (!isBlank(given[own]) && String(given[own]) !== String(given[word])) throw refuse('Send ONE of ' + word + ' and ' + own + ', or the same value in both.', bad[word][1], 400);
    given[own] = given[word];
  });
  return given;
}

module.exports = { marksQueryOf };
