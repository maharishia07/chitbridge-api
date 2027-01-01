'use strict';
// @stage tested
// OWNS      the PAGED read of the statements box (l16, W15-100): one year's months for the page's accounts, ONE page of the kept files (`files`, newest first, narrowed by a search) and `kept`, the files the page's figures are worked from, never cut by a search or a page · monthsDueOf (the answer's months_due).
// RISK      bank figures and the Sign off hold are read from `kept`: a file left out of it is a wrong figure on the Bank page.
// CALLED BY routes/books.js (GET /bank/statement-files when `limit` is given) · tests/l16-statement-page.test.cjs
// FLOW      list(db, e, { accounts, chart, months, limit, after, q }) → the accounts that hold files (one grouped read) → the kept files (the window's, and older ones no sign-off covers: the cells and `kept`) → the page (keyset on period_to, seq) + its count → the page's read events → the answer
// CARD      16-finance/bank-reconciliation-and-bank-rail
/**
 * ⭐ NEVER LOAD ALL (the owner, 16 Nov): the old list reads every row of the box; this one reads the window the caller asks for (at most 24 months), a page of at most 200 files (bounds.LIMIT_MAX); no limit asked = a first page of 50, never the whole box, and counts. The per-month cells come
 * from the window's rows only; `total` is the files matching the search in the window; `older` is the files outside the window (the stepper uses it). No sha, no storage id leaves here (lib/bank-statement-file shown()).
 * ⭐ KEYSET, NEWEST FIRST: ORDER BY period_to DESC, seq DESC; `after` is the opaque cursor the last answer's `next` gave. A bad cursor or limit is a sentence (400), never a 500.
 * ⭐ THE SEARCH: a file name, an account's name, label or code, a month written 2026-10 or as a name (Oct, October). Wildcards typed by the person are plain characters.
 */
const StatementFile = require('./bank-statement-file');
const { marksOf } = require('./bank-statement-closing');

const MAX_LIMIT = require('./bounds').LIMIT_MAX; /* the contract's own limit maximum (200, bounds.limit()): one number for the schema, the refusal and the clamp (PG-4) */
const DEFAULT_LIMIT = 50; /* no limit asked = this first page, never the whole box (PG-4; the web always asks) */
const MAX_Q = 60;
const NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** the page size: a whole number 1 to MAX_LIMIT (200) */
function limitOf(value) {
  const n = Number(value);
  if (value == null || value === '' || !Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw StatementFile.refuse('Limit is a whole number from 1 to ' + MAX_LIMIT + '.', 'LIMIT_INVALID', 400);
  return n;
}
const cursorOf = (row) => Buffer.from(String(row.period_to) + ':' + String(row.seq), 'utf8').toString('base64url');
/** the cursor back to { to, seq }, or the sentence */
function unCursor(text) {
  const hit = /^(\d{4}-\d{2}-\d{2}):(\d{1,15})$/.exec(Buffer.from(String(text), 'base64url').toString('utf8'));
  if (!hit || Number.isNaN(Date.parse(hit[1]))) throw StatementFile.refuse('That page marker is not one this list gave. Start again from the newest.', 'CURSOR_INVALID', 400);
  return { to: hit[1], seq: hit[2] };
}
const likeOf = (text) => '%' + String(text).replace(/[\\%_]/g, (char) => '\\' + char) + '%';

/** the clause a typed month matches (2026-10, or a month's name of three letters or more), or '' when the text is neither */
function monthClause(text, push) {
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(text)) {
    const { first, last } = StatementFile.monthBounds(text);
    return `(period_from <= ${push(last)}::date AND period_to >= ${push(first)}::date)`;
  }
  const at = text.length >= 3 ? NAMES.findIndex((name) => name.startsWith(text)) : -1;
  return at >= 0 ? `(EXTRACT(MONTH FROM period_from) = ${push(at + 1)} OR EXTRACT(MONTH FROM period_to) = ${push(at + 1)})` : '';
}
/** the where-clause (and its values) of a search over the window; `listed` = the accounts, to match their name, label and code */
function searchSql(searchText, listed, push) {
  const text = String(searchText || '').trim().toLowerCase();
  if (!text) return '';
  if (text.length > MAX_Q) throw StatementFile.refuse('The search is at most ' + MAX_Q + ' characters.', 'SEARCH_TOO_LONG', 400);
  const parts = [`name ILIKE ${push(likeOf(text))}`];
  const ids = listed.filter((item) => [item.name, item.label, item.code].some((field) => field && String(field).toLowerCase().includes(text))).map((item) => item.account_id);
  if (ids.length) parts.push(`account_id = ANY(${push(ids)}::uuid[])`);
  const when = monthClause(text, push);
  if (when) parts.push(when);
  return ' AND (' + parts.join(' OR ') + ')';
}

/** the accounts the page lists: the caller's, plus any account that holds a file but is not among them (from the chart, else bare), each with its last label → { listed, named } */
function accountsHolding(held, accounts, chart) {
  const listed = accounts.slice();
  for (const row of held) if (!listed.some((item) => item.account_id === row.account_id)) listed.push((chart || []).find((item) => item.account_id === row.account_id) || { account_id: row.account_id, code: null, name: null });
  const labelOf = (accountId) => (held.find((row) => row.account_id === accountId) || {}).label || null;
  const named = listed.map((item) => ({ account_id: item.account_id, code: item.code == null ? null : String(item.code), name: item.name || null, label: labelOf(item.account_id) }));
  return { listed, named };
}
/** the fields the Bank page's readers take from a kept file; nothing else leaves in `kept` */
function keptShape(row, seen) {
  const openLines = seen && seen.open_lines !== undefined ? { open_lines: StatementFile.numberOrNull(seen.open_lines) } : {};
  const closing = row.closing_minor === undefined ? {} : { closing_minor: StatementFile.numberOrNull(row.closing_minor) };
  return Object.assign({ id: row.id, account_id: row.account_id, name: row.name, period_from: row.period_from, period_to: row.period_to, currency: row.currency,
    overlaps: row.overlaps === true, by_name: row.by_name || null, by_firm: row.by_firm || null, added_at: row.created_at }, openLines, closing);
}
/** the figure that counts on each day these rows end on, decided over EVERY statement of the day (one read), never over the rows one answer happens to show: a page, a search or the ceiling would cut the pair.
 *  A statement with no closing of its own counts by the one signed for its day, as on the firm's client list */
async function closingMarks(db, e, rows) {
  const schema = require('./schema');
  if (!rows.length || !(await schema.hasColumn('bank_statement_file', 'closing_minor'))) return new Map();
  const signed = (await schema.hasTable('bank_rec_log')) ? require('./bank-rec-reopen').signedClosingSql('$1', 'f.account_id', 'f.period_to', 'f.currency') : 'NULL::bigint';
  const found = await db.query(`SELECT f.id, f.account_id, f.period_from::text AS period_from, f.period_to::text AS period_to, f.seq, f.closing_minor, ${signed} AS signed_minor FROM bank_statement_file f
    WHERE f.entity_id = $1 AND f.period_to = ANY($2::date[])`, [e, [...new Set(rows.map((row) => row.period_to))]]);
  return marksOf(found.rows);
}
/**
 * keptRows(db, e, first, last) → every file of the window, and every file that ENDS before it and no live sign-off of its account covers, newest first, at most MAX_FILES. ONE read, never cut by a search or a page.
 * "Covers" here is one sign-off holding the whole file; the page judges the rest by days (bkhFileSigned), so this may send a signed file, never drop an unsigned one.
 */
async function keptRows(db, e, first, last) {
  const signed = (await require('./schema').hasTable('bank_rec_log'))
    ? ` AND NOT ${require('./bank-rec-reopen').signOffHeldSql('b', 'f.entity_id', 'f.account_id', { from: 'f.period_from', to: 'f.period_to', file: 'f' })}`
    : '';
  const found = await db.query(`SELECT id, account_id, name, period_from::text AS period_from, period_to::text AS period_to, currency, overlap_flag AS overlaps, by_name, by_firm, created_at${await StatementFile.closingCol()}
    FROM bank_statement_file f WHERE f.entity_id = $1 AND ((f.period_from <= $3::date AND f.period_to >= $2::date) OR (f.period_to < $2::date${signed})) ORDER BY f.period_to DESC, f.seq DESC LIMIT ${StatementFile.MAX_FILES}`, [e, first, last]);
  return found.rows;
}
/** the newest read and count of each of these files, by id (one read) */
async function eventsOf(db, e, ids) {
  if (!ids.length) return new Map();
  const found = await db.query(`SELECT file_id, count(*) FILTER (WHERE event = 'read') AS reads, max(at) FILTER (WHERE event = 'read') AS read_at${await StatementFile.openLinesTerm()} FROM bank_statement_file_event WHERE entity_id = $1 AND file_id = ANY($2::uuid[]) GROUP BY file_id`, [e, ids]);
  return new Map((await StatementFile.countsAsNow(db, e, found.rows)).map((row) => [row.file_id, row]));
}
/**
 * list(db, e, { accounts, chart, months, limit, after, q }) → { months, accounts, cells, files (one page, newest first), kept (every file of the window and older unsigned ones), kept_capped, total, next (cursor or null), older }
 */
async function list(db, e, { accounts, chart, months, limit, after, q: searchText }) {
  if (!(await StatementFile.ready())) throw Object.assign(new Error(StatementFile.WAITS.box), { code: 'BOOKS_NOT_MIGRATED', status: 503, statementBox: true, said: StatementFile.WAITS.box });
  const size = limitOf(limit == null || limit === '' ? DEFAULT_LIMIT : limit),
    key = after == null || after === '' ? null : unCursor(after),
    first = StatementFile.monthBounds(months[0]).first,
    last = StatementFile.monthBounds(months[months.length - 1]).last;
  const held = (await db.query(`SELECT account_id, (array_agg(label ORDER BY seq DESC) FILTER (WHERE label IS NOT NULL))[1] AS label FROM bank_statement_file WHERE entity_id = $1 GROUP BY account_id`, [e])).rows;
  const { listed, named } = accountsHolding(held, accounts, chart);
  const lastFour = await require('./bank-last4').readLast4(db, e); /* b985 */
  const kept = await keptRows(db, e, first, last);
  const values = [e, first, last],
    push = (value) => (values.push(value), '$' + values.length);
  const where = ' WHERE entity_id = $1 AND period_from <= $3::date AND period_to >= $2::date' + searchSql(searchText, named, push);
  const count = Number((await db.query('SELECT count(*) AS n FROM bank_statement_file' + where, values)).rows[0].n);
  const older = Number((await db.query('SELECT count(*) AS n FROM bank_statement_file WHERE entity_id = $1 AND NOT (period_from <= $3::date AND period_to >= $2::date)', [e, first, last])).rows[0].n);
  const keyed = key ? ` AND (period_to, seq) < (${push(key.to)}::date, ${push(key.seq)}::bigint)` : '';
  const rows = (await db.query(`SELECT ${StatementFile.COLS}${await StatementFile.closingCol()}, seq FROM bank_statement_file${where}${keyed} ORDER BY period_to DESC, seq DESC LIMIT ${size + 1}`, values)).rows;
  const page = rows.slice(0, size);
  const seen = await eventsOf(db, e, [...new Set(kept.concat(page).map((row) => row.id))]),
    marks = await closingMarks(db, e, kept.concat(page));
  return {
    months,
    accounts: named.map((item) => Object.assign({}, item, { last4: lastFour.get(item.account_id) || null })),
    cells: StatementFile.cells(listed, kept, months) /* an older file touches no month of the window */,
    files: page.map((row) => Object.assign(StatementFile.shown(Object.assign({}, row, seen.get(row.id) || {})), marks.get(row.id))),
    kept: kept.map((row) => Object.assign(keptShape(row, seen.get(row.id)), marks.get(row.id))),
    kept_capped: kept.length >= StatementFile.MAX_FILES,
    total: count,
    next: rows.length > size ? cursorOf(page[page.length - 1]) : null,
    older
  };
}

/**
 * monthsDueOf(months, booksStart, today) → how many of the answer's months are DUE a statement and sign-off (MSC-006): a month that ended before the shop's day and is not wholly before the books' start (books-start.isBefore, the rule the To do and the sign-off grid ask); null when the shop's day is not known.
 * A month in progress or not begun is not due yet. No books start known (the books not switched on) = not known: null, never a count that guesses "no month is before it" (Athi 14 Dec 2026).
 */
function monthsDueOf(months, booksStart, today) {
  if (!today || !booksStart) return null;
  const { isBefore } = require('./books-start');
  return (months || []).filter((month) => {
    const last = StatementFile.monthBounds(month).last;
    return last < today && !isBefore(last, booksStart);
  }).length;
}

module.exports = { list, monthsDueOf, limitOf, unCursor, cursorOf, MAX_LIMIT, DEFAULT_LIMIT, MAX_Q };
