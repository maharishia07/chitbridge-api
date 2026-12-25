'use strict';
/**
 * lib/books-practice-marks.js — THE PRACTICE'S MARKS READ, SET-BASED: each client's queries open, entries checked and financial-year coverage for the whole list in MARK_SLICES messages (moved out of lib/books-practice.js, no change of output)
 * OWNER     cb-accounting
 * RISK      access (each client's reads run under that client's own binding)
 * OWNS      withMarks(rows, today) · markFigures(id, from, today, fiscalYear, to) · markStatements(id, from, to, fiscalYear)
 * CALLED BY lib/books-practice.js (re-exported: tests/mis-practice-marks.test.cjs, tests/practice-marks-trips.test.cjs)
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * FLOW      rows (one per client) → slices → ONE db.readBatch per slice (each client's first statement names its own entity) → figuresFromResults per client → put on the row
 */
const db = require('../db');
const health = require('./practice-health');
const cashflow = require('./books-cashflow');
/** the adopter of the marks the practice reads: the audit seat */
const ADOPTER = 'acc.audit';
/** whole days from one day to another (the books' one day arithmetic) */
const daysBetween = (from, to) => cashflow.day(to) - cashflow.day(from);
/** the one checked-period resolver lives with the practice read (a lazy look: the two files call each other) */
const checkedPeriodOf = (...args) => require('./books-practice').checkedPeriodOf(...args);
/**
 * ⭐ MARKS PER CLIENT (MIS 0b/0c): queries open and entries checked are review-mark's OWN reads (OPEN_LATEST_SQL + stillOpenFrom, coverageSql + coverageFrom, and mark-detect's nowSql), never a second rule: the practice shows the figure the client's own page shows (openList.total_open, coverage).
 * ⭐ ONE TRIP PER CLIENT: the statements go in ONE readBatch (BEGIN, the binding, the reads, COMMIT as one message). A read that wants the ids of an earlier read takes them as a sub-select of that SAME text (the ids never travel back and forth), the filter and the seal check run on the rows after.
 * `on_us` = the open queries whose last message came from the client. → { open, on_us, checked, of } ; a client whose marks cannot be read answers 0 / 0 (as before the marks table existed), logged, never failing the list.
 */
const ON_US_SQL = "SELECT x.subject_id::text AS thread, (x.sender_entity_id = $1::uuid) AS us, to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last_day FROM (SELECT DISTINCT ON (subject_id) subject_id, sender_entity_id, created_at FROM chit_messages WHERE subject_type = 'mark' AND entity_id = $1::uuid AND subject_id::text = ANY($2::text[]) ORDER BY subject_id, created_at DESC) x";
/** the statements of one client's marks (never a ';' in a comment: readBatch refuses it), each with the values it takes */
function markStatements(id, from, to, fiscalYear) {
  const ReviewMark = require('./review-mark');
  const detect = require('./mark-detect');
  const adopter = ReviewMark.adopterOf(ADOPTER);
  const inline = (text, params) => db.inlineSql(text, params);
  const idsOf = (rowsSql, column) => 'ARRAY(SELECT ' + column + '::text FROM (' + rowsSql + ') ids)';
  const askingFor = (text, listSql) => ({ text: text.replace('$2::text[]', () => listSql), params: [id] });
  const openSql = inline(ReviewMark.OPEN_LATEST_SQL, [id, ADOPTER]);
  const cover = ReviewMark.coverageSql(adopter);
  const list = [
    { text: ReviewMark.OPEN_LATEST_SQL, params: [id, ADOPTER] },
    askingFor(detect.nowSql(adopter), idsOf(openSql, 'subject_id')),
    askingFor(ON_US_SQL, idsOf(openSql, 'thread_id'))
  ];
  if (cover) {
    const clearedSql = inline(cover.cleared, [id, ADOPTER, from, to]);
    list.push({ text: cover.of, params: [id, from, to] }, { text: cover.cleared, params: [id, ADOPTER, from, to] }, askingFor(detect.nowSql(adopter), idsOf(clearedSql, 'subject_id')));
  }
  if (cover && fiscalYear) {
    const fyCleared = inline(cover.cleared, [id, ADOPTER, fiscalYear.start, fiscalYear.end]);
    list.push({ text: cover.of, params: [id, fiscalYear.start, fiscalYear.end] }, { text: cover.cleared, params: [id, ADOPTER, fiscalYear.start, fiscalYear.end] }, askingFor(detect.nowSql(adopter), idsOf(fyCleared, 'subject_id')));
  }
  return list;
}
/** the financial-year coverage of a client's marks: review-mark's own coverage over the FY range; null when the FY reads were not asked; `capped` says the 5000-row cap was hit (coverageSql), so 100% can never show */
function fiscalCoverOf(reads, adopter, today) {
  const ReviewMark = require('./review-mark');
  const detect = require('./mark-detect');
  const [fyOf, fyCleared, fyNow] = reads;
  if (!fyOf) return null;
  const cover = ReviewMark.coverageFrom(fyOf, fyCleared, detect.nowFrom(adopter, fyNow, fyCleared.map((row) => row.subject_id)));
  return Object.assign(cover, { capped: fyCleared.length >= 5000 });
}
/** the figures of one client from its statements' results (the results in markStatements order) */
function figuresFromResults(rows, today) {
  const ReviewMark = require('./review-mark');
  const detect = require('./mark-detect');
  const adopter = ReviewMark.adopterOf(ADOPTER);
  const [latest, openNow, onUs, ofRead, cleared, clearedNow, fyOf, fyCleared, fyNow] = rows;
  const open = ReviewMark.stillOpenFrom(latest, detect.nowFrom(adopter, openNow, latest.map((row) => row.subject_id))).rows;
  const threads = new Set(open.map((row) => String(row.thread_id)));
  const cover = ofRead ? ReviewMark.coverageFrom(ofRead, cleared, detect.nowFrom(adopter, clearedNow, cleared.map((row) => row.subject_id))) : { checked: null, of: null };
  const days = onUs.filter((row) => threads.has(row.thread) && row.last_day).map((row) => daysBetween(row.last_day, today));
  const fyCover = fiscalCoverOf([fyOf, fyCleared, fyNow], adopter, today);
  return { open: open.length, on_us: onUs.filter((row) => row.us === true && threads.has(row.thread)).length, oldest_days: days.length ? Math.max(...days) : null, checked: cover.checked, of: cover.of, fy: fyCover };
}
/** one client's mark figures from ONE batch: open queries, those on us, the oldest wait in days, the quarter's checked / of, and the FY coverage */
async function markFigures(id, from, today, fiscalYear, to) {
  const results = await db.readBatch(id, null, markStatements(id, from, to || today, fiscalYear));
  return figuresFromResults(results.map((one) => one && one.rows), today);
}
/** what one client's marks read asks: the window, the financial year to cover, and the row's own label (R6 P2-8 item8: ONE resolver, the label AND the window of the count) */
function marksAskOf(row, today) {
  const yearEnd = health.yearEndOf(row.month_rows, null, today);
  const quarterFrom = require('./books-practice').checkedFromOf(row); /* FW4-09: the label and the window start where the client's books do */
  const period = checkedPeriodOf(row.setting, quarterFrom, today, row.month_rows, require('./books-practice').returnFactsOf(row));
  const from = period ? period.start : quarterFrom, to = period && period.end && period.end < today ? period.end : today;
  return { period, from, to, fiscalYear: yearEnd && !yearEnd.first_year ? { start: yearEnd.start, end: yearEnd.end } : null };
}
/** put one client's mark figures on its row (queries, entries checked, FY coverage) */
function putMarks(row, ask, figures) {
  row.checked_period = ask.period;
  row.fy_cover = figures.fy;
  row.queries = { open: figures.open, on_us: figures.on_us, oldest_days: figures.oldest_days };
  row.entries_checked = figures.checked;
  row.entries_of = figures.of;
}
/** the log line of a client whose marks could not be read */
const logMarksFailure = (failure) => require('./logger').warn('practice: a client marks could not be read', { code: failure && failure.code, why: failure && String(failure.message).slice(0, 160) });
/** one client on its own (the fallback): a client whose marks cannot be read keeps its row as it is, logged */
async function addMarks(row, today) {
  try {
    const ask = marksAskOf(row, today);
    putMarks(row, ask, await markFigures(String(row.entity_id), ask.from, today, ask.fiscalYear, ask.to));
  } catch (failure) { logMarksFailure(failure); }
}
/**
 * ⭐ SET-BASED MARKS (firm list, 3 Dec 2026): 150 clients cost 150 round trips (one readBatch each: 159 trips, 7.6 s). The clients now go as a FIXED number of messages: up to MARK_SLICES contiguous slices, each ONE readBatch whose first statement
 * of every client names that client (`entity`, readBatch's own binding switch), so each client's reads still run under its OWN binding; the results are cut back per client in order. Trips = the slice count, never the client count.
 * A slice that fails (one bad client aborts the whole transaction) is read again client by client, so one unreadable client still keeps only its own row as it was (logged), never the list.
 */
const MARK_SLICES = 6; /* the marks' parallel messages: the same 6 connections the six workers used (pool of 10; the year on year takes 2 beside them) */
/** the ONE message of a slice: every client's statements in order, the binding switch on each client's first, and how many statements each client owns */
function marksSliceOf(slice, today) {
  const asks = slice.map((row) => marksAskOf(row, today));
  const statements = [], counts = [];
  slice.forEach((row, i) => {
    const own = markStatements(String(row.entity_id), asks[i].from, asks[i].to, asks[i].fiscalYear);
    own[0] = Object.assign({}, own[0], { entity: String(row.entity_id) }); /* the binding switch rides on the client's first statement and holds for the ones after it */
    counts.push(own.length);
    statements.push(...own);
  });
  return { asks, statements, counts };
}
/** one slice of clients: ONE readBatch, the results cut back per client onto its row (a failed slice is read client by client) */
async function addMarksSlice(slice, today) {
  try {
    const { asks, statements, counts } = marksSliceOf(slice, today);
    const results = await db.readBatch(String(slice[0].entity_id), null, statements);
    let at = 0;
    slice.forEach((row, i) => { putMarks(row, asks[i], figuresFromResults(results.slice(at, at + counts[i]).map((one) => one && one.rows), today)); at += counts[i]; });
  } catch (failure) {
    logMarksFailure(failure);
    for (const row of slice) await addMarks(row, today); /* the old per-client read: a bad client costs its own row only (a failed readBatch message releases its pooled connection destroyed, pg-pool release(err): no aborted connection is reused, cb-db) */
  }
}
/** the marks of every client with a quarter: MARK_SLICES messages at once, however many clients */
async function withMarks(rows, today) {
  const todo = rows.filter((row) => row.quarter_start);
  if (!todo.length) return rows;
  const size = Math.ceil(todo.length / Math.min(MARK_SLICES, todo.length));
  const slices = Array.from({ length: Math.ceil(todo.length / size) }, (_, i) => todo.slice(i * size, (i + 1) * size));
  await Promise.all(slices.map((slice) => addMarksSlice(slice, today)));
  return rows;
}

module.exports = { withMarks, markFigures, markStatements, addMarksSlice };
