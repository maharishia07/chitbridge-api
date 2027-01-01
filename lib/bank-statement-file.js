'use strict';
// @stage tested
// OWNS      the STATEMENTS BOX of the Bank page (l16, W15-51): a bank statement file kept against a bank account of the shop and a statement period · the account × month list with its gaps · the file's bytes back · who added, read, downloaded it.
// CALLED BY routes/books.js (POST /bank/statement-files · GET /bank/statement-files · GET /bank/statement-files/:id/file) · tests/l16-statement-box.test.cjs
// FLOW      validate(body, currency) → the file, hashed here too → add(): duplicate? overlap? → the bytes through lib/storage (ONE adapter) → one row + its 'added' event → list(): cells per account and month → open(): the bytes + a 'read' or 'downloaded' event
// CARD      16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-statement-file.js — ⭐ EVERY FILE IS FILED AGAINST SOMETHING (the owner, 15 Nov 2026): a chart ledger account of the shop (the one GET /accounts returns, as the Bank page's bkbBanks lists it) AND a period (from · to, read from the file by
 * the reader's own parse; this file never parses a statement). A file that names no account or no period is refused in words. There is no loose inbox.
 * ⭐ ONE HASH: sha256 of the UTF-8 TEXT the reader sees (web bkbHash). The page sends it; this file recomputes it on the same definition and refuses a mismatch (HASH_MISMATCH). The bytes kept ARE that text, so a Read gives the reader exactly what it hashed.
 * ⭐ DUPLICATE = same account + same hash (ALREADY_IN_BOX, nothing stored). OVERLAP = same account and the date ranges cross: stored, `overlaps: true`, and the answer says so (a month key would hide a 20 Oct to 20 Nov file).
 * ⭐ CURRENCY (CUR-1): a file in a currency other than the account's (the books') is refused, CURRENCY_MISMATCH 409; nothing is converted.
 * ⭐ ONE BYTE STORE: lib/storage (a cb_attachment row with no chit and no message, opaque id); served by lib/attachment-send sendBlob (nosniff, download, `private, no-store`: a revoked grant stops at the next request).
 * ⭐ INSERT-ONLY (b872): no hide, no delete in the record period. The SERVER stamps who and when; a body naming `by`, `at`, `source` or `kind` is refused, not ignored.
 * ⭐ AN AUDITOR'S READ runs BEGIN READ ONLY (middleware/books-grant), so it writes no event row: the grant's own look (books_access_log) is the auditor's record. The owner's and the adviser's reads and downloads write theirs.
 * ⚠️ NOT MIGRATED → BOOKS_NOT_MIGRATED (503) in words: before b872 the box says it arrives after the next update; the Bank page keeps its device-only picker.
 */
const crypto = require('crypto');
const { addDays } = require('./books-engines');
const { waiting } = require('./not-migrated');
const reqctx = require('./reqctx');
const storage = require('./storage');
const { roleList } = require('./books-store-sql');

const WAITS = { box: waiting('The statements box', false, 'Your statement is still read on this device; nothing was kept on the server and nothing was lost.') };
/* NW-01: THE kept kinds, one list: the check and its refusal words both read it (web cap-bank-statements-add.js `accept` lists the same six; tests/nw01-statement-kinds.test.cjs pins both). OFX/QFX/QIF are text statements the device reader parses (DECISIONS 19 Nov) */
const KIND_MIME = { csv: 'text/csv', json: 'application/json', txt: 'text/plain', ofx: 'application/x-ofx', qfx: 'application/x-ofx', qif: 'application/qif' };
/** "CSV, JSON, TXT, OFX, QFX or QIF": the kept kinds in words, from KIND_MIME */
function keptKindWords() {
  const kinds = Object.keys(KIND_MIME).map((kind) => kind.toUpperCase());
  return kinds.slice(0, -1).join(', ') + ' or ' + kinds[kinds.length - 1];
}
const BODY_KEYS = ['account', 'label', 'period_from', 'period_to', 'currency', 'sha256', 'name', 'text', 'closing_minor', 'layout', 'statement_account'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 24;
const MAX_FILES = 2000;

/** a refusal in words with its own status and code (the route answers it as it is; never a 500) */
function refuse(reason, code, status) {
  return Object.assign(new Error(reason), { code: code || 'STATEMENT_REFUSED', status: status || 422, statementBox: true, said: reason });
}
/** the line a refusal of the box says when it carries none of its own (never the exception's text) */
const UNSAID = 'The statement could not be handled just now. Nothing was changed; try again.';
/**
 * verdictOf(err) → { status, code, line, field, existing_id } for a refusal this box raised, else null. The line is the sentence the box WROTE for the shopkeeper (carried as `said`),
 * never the exception's own text: the route answers a verdict, so what an Error happens to say can not reach a caller.
 */
function verdictOf(err) {
  if (!err || err.statementBox !== true) return null;
  return { status: err.status, code: err.code, line: typeof err.said === 'string' && err.said ? err.said : UNSAID, field: err.field, existing_id: err.existing_id };
}
const ready = async () => {
  const schema = require('./schema');
  return (await schema.hasTable('bank_statement_file')) && (await schema.hasTable('bank_statement_file_event'));
};
async function mustBeReady() {
  if (!(await ready())) throw Object.assign(new Error(WAITS.box), { code: 'BOOKS_NOT_MIGRATED', status: 503, statementBox: true, said: WAITS.box });
}
const realDate = (value, name) => {
  const given = String(value == null ? '' : value);
  if (!DATE.test(given) || Number.isNaN(Date.parse(given)) || addDays(given, 0) !== given) throw refuse(name === 'period_from' ? 'Which day does the statement start? The file must say, as YYYY-MM-DD.' : 'Which day does the statement end? The file must say, as YYYY-MM-DD.', 'PERIOD_NEEDED', 400);
  return given;
};

/** the sha256 of a text as UTF-8 bytes: the ONE definition (web bkbHash), hex */
const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** the file's name and kind: 1 to 200 characters, a kept extension (KIND_MIME) → { name, extension } */
function nameOf(given) {
  const name = String(given.name == null ? '' : given.name).trim();
  if (!name || name.length > 200) throw refuse('Which file is this? Its name is 1 to 200 characters.', 'FILE_NAME_NEEDED', 400);
  const extension = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
  if (!extension || !KIND_MIME[extension.toLowerCase()]) throw refuse('Only ' + keptKindWords() + ' statements can be kept here.', 'FILE_TYPE_NOT_KEPT', 415);
  return { name, extension };
}
/** the file's text: present, a text (no NUL), within the size a statement should be, and the fingerprint the page sent matches → { buffer, sha256 } */
function textOf(given) {
  if (typeof given.text !== 'string' || !given.text) throw refuse('The file is empty.', 'FILE_EMPTY', 400);
  if (given.text.indexOf('\u0000') !== -1) throw refuse('That file is not a text statement, so it cannot be kept here.', 'FILE_TYPE_NOT_KEPT', 415);
  const buffer = Buffer.from(given.text, 'utf8');
  if (buffer.length > storage.MAX_ATTACHMENT_BYTES) throw refuse('That file is over 6 MB, which is more than a statement should be.', 'FILE_TOO_LARGE', 413);
  const claimed = String(given.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(claimed)) throw refuse('The file fingerprint is missing or not a sha256.', 'HASH_MISMATCH', 422);
  const sha256 = hashOf(given.text);
  if (claimed !== sha256) throw refuse('The file arrived changed: its fingerprint does not match. Pick the file again.', 'HASH_MISMATCH', 422);
  return { buffer, sha256 };
}
/** P2-10 · ONE test: a label that reads as a period (a month word, a year, a date) is the statement's period, never the account's name ("Business bank account Oct-Nov 2026") */
const MONTH_WORD = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|jun(e)?|jul(y)?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/i;
const readsAsPeriod = (label) => MONTH_WORD.test(String(label || '')) || /\b(19|20)\d{2}\b/.test(String(label || '')) || /\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}/.test(String(label || ''));
/** the currency the file says (nothing is assumed) and the optional account label (at most 40 characters) → { said, label } */
function currencyAndLabelOf(given, currency) {
  const said = String(given.currency == null ? '' : given.currency).trim().toUpperCase();
  if (!said) throw refuse('Which currency is this statement in? Nothing is assumed.', 'CURRENCY_NEEDED', 400);
  if (said !== currency) throw Object.assign(refuse('This statement is in ' + said + ' but the account is kept in ' + currency + '.', 'CURRENCY_MISMATCH', 409), { field: 'currency' });
  const label = String(given.label == null ? '' : given.label).trim();
  if (label.length > 40) throw refuse('The account label is at most 40 characters, such as ..1234.', 'LABEL_TOO_LONG', 400);
  if (readsAsPeriod(label)) throw refuse('The account label names the account, such as ..1234. The months a statement covers are its period, not the account label.', 'LABEL_IS_PERIOD', 400); /* P2-10 */
  return { said, label };
}
/** b922: the closing the device read from THIS file (signed minor units, a whole number), or null when the request carries none (an older web, or a file with no closing); anything else is refused in words */
function closingOf(given) {
  if (given.closing_minor == null) return null;
  if (!Number.isSafeInteger(given.closing_minor)) throw refuse('The statement closing is a whole number of cents, such as -125000 for an overdrawn account.', 'CLOSING_INVALID', 400);
  return given.closing_minor;
}
/** b943: the column layout the owner read this file with, kept so the account's next file opens the same way: { preset?: a short word, columns?: { <reader field>: <column number 0..99 or a header word up to 40 characters> } }; anything else is refused in words; null when none was sent */
const LAYOUT_FIELDS = ['date', 'value_date', 'narration', 'ref', 'cheque_no', 'debit', 'credit', 'amount', 'drcr', 'balance']; /* the reader's own mapping fields (engines bank-recon.js parse) */
const layoutRefusal = () => refuse('The file layout is a preset name and/or a map of columns (date, narration, debit, credit, amount, balance).', 'LAYOUT_INVALID', 400);
/** a column place: a whole number 0 to 99, or a header word of 1 to 40 characters */
const placeFine = (value) => (Number.isInteger(value) ? value >= 0 && value < 100 : typeof value === 'string' && value.length >= 1 && value.length <= 40);
/** one column of the map: a reader field and a place */
const columnFine = (key, value) => LAYOUT_FIELDS.includes(key) && placeFine(value);
/** the column map, at most 12 columns, each a reader field and a place → a copy, or the refusal in words */
function columnsOf(columns) {
  if (typeof columns !== 'object' || Array.isArray(columns) || Object.keys(columns).length > 12) throw layoutRefusal();
  if (!Object.keys(columns).every((key) => columnFine(key, columns[key]))) throw layoutRefusal();
  return Object.assign({}, columns);
}
/** the preset name: 1 to 40 letters, digits, space, dot, dash or underscore → itself, or the refusal in words */
function presetOf(preset) {
  if (typeof preset !== 'string' || !/^[A-Za-z0-9 _.-]{1,40}$/.test(preset)) throw layoutRefusal();
  return preset;
}
/** true when the layout is not a plain object holding only `preset` and `columns` */
const layoutShapeBad = (layout) => typeof layout !== 'object' || Array.isArray(layout) || Object.keys(layout).some((key) => key !== 'preset' && key !== 'columns');
/** the layout of a keep (body.layout) → { preset?, columns? } or null when none was sent, or the refusal in words */
function layoutOf(given) {
  const layout = given.layout;
  if (layout == null) return null;
  if (layoutShapeBad(layout)) throw layoutRefusal();
  const out = {};
  if (layout.preset != null) out.preset = presetOf(layout.preset);
  if (layout.columns != null) out.columns = columnsOf(layout.columns);
  return Object.keys(out).length ? out : null;
}
/**
 * validate(body, currency) → { name, mime, buffer, sha256, from, to, currency, label }, or the refusal in words.
 * `currency` = the account's (the books'). Nothing here reads a statement line: the period and the currency are what the page's reader found.
 */
function validate(body, currency) {
  const given = body || {};
  const unknown = Object.keys(given).filter((key) => !BODY_KEYS.includes(key));
  if (unknown.length) throw refuse('A statement does not take ' + unknown.join(', ') + ' (who and when are set by the server).', 'UNKNOWN_FIELD', 400);
  const { name, extension } = nameOf(given);
  const { buffer, sha256 } = textOf(given);
  const from = realDate(given.period_from, 'period_from'),
    to = realDate(given.period_to, 'period_to');
  if (to < from) throw refuse('The statement ends before it starts.', 'PERIOD_NEEDED', 400);
  const { said, label } = currencyAndLabelOf(given, currency);
  return { name, mime: KIND_MIME[extension.toLowerCase()], buffer, sha256, from, to, currency: said, label: label || null, closingMinor: closingOf(given), layout: layoutOf(given) };
}

const COLS = `id, account_id, label, period_from::text AS period_from, period_to::text AS period_to, currency, name, size, mime, kind, source, overlap_flag AS overlaps, by_user, by_name, by_firm, grant_id, created_at`;
/** the closing the device read from a kept file (b922) as a column to add to a SELECT: '' before the migration, so a read never fails on a missing column */
const closingCol = async () => ((await require('./schema').hasColumn('bank_statement_file', 'closing_minor')) ? ', closing_minor' : '');
/** a count or an amount as the database gives it (text) → a number; not set stays null */
const numberOrNull = (value) => (value == null ? null : Number(value));
/** a stored row → what the caller reads (no hash, no storage id); `by` is the person, `for_client` says an adviser's person made it */
function shown(row) {
  return Object.assign({
    id: row.id, account_id: row.account_id, label: row.label || null, period_from: row.period_from, period_to: row.period_to, currency: row.currency, name: row.name, size: Number(row.size), mime: row.mime,
    kind: row.kind, source: row.source, overlaps: row.overlaps === true, by_name: row.by_name || null, by_firm: row.by_firm || null, for_client: !!row.grant_id, added_at: row.created_at,
    read_at: row.read_at || null, reads: row.reads == null ? 0 : Number(row.reads)
  }, row.open_lines === undefined ? {} : { open_lines: numberOrNull(row.open_lines) }, row.closing_minor === undefined ? {} : { closing_minor: numberOrNull(row.closing_minor) }); /* FW3-02: the statement's own closing, on a LIST read, so the next statement's opening is compared with the previous one kept, signed or not (null = not sent: cannot tell) */
}
/** the stamp of the writer: { user, name, firm, grant_id } from the session and the live grant, never from the body */
const stampOf = (by) => ({ user: (by && by.user) || null, name: (by && by.name ? String(by.name).slice(0, 200) : null), firm: (by && by.firm ? String(by.firm).slice(0, 200) : null), grant_id: (by && by.grant_id) || null });
/** FW4-04 (b963): the events SELECT's extra term, the newest count of lines still to answer per file ('' before the migration, so a read never fails on a missing column; the list then carries no open_lines key) */
const openLinesTerm = async () => ((await require('./schema').hasColumn('bank_statement_file_event', 'open_lines')) ? `, ${NEWEST_OPEN_LINES} AS open_lines` : '');
/** FIN-218: the ONE reading of a file's count, for the list and for the To do: the newest of 'counted' and 'undone'. An undo writes no count, so after it the file reads as not counted, never as the 0 it had before */
const NEWEST_OPEN_LINES = "(array_agg(open_lines ORDER BY seq DESC) FILTER (WHERE event IN ('counted', 'undone')))[1]";
/**
 * A kept count is BEHIND the books when an entry was written on that bank account, dated in or within 3 days of the statement's days (the matching window), after the count. Such a figure is never shown:
 * it reads as not counted until the statement is read again (Athi 31 Dec: the account's number is the number of lines inside). `f` = the file row's alias. The sign-off's own wait reads the count as kept.
 */
const countBehindSql = (f) => `EXISTS (SELECT 1 FROM journal_entry bj JOIN journal_line bl ON bl.entry_id = bj.entry_id AND bl.entity_id = bj.entity_id WHERE bj.entity_id = ${f}.entity_id AND bl.account_id = ${f}.account_id
  AND bj.posting_date BETWEEN ${f}.period_from - 3 AND ${f}.period_to + 3 AND bj.created_at > (SELECT cv.at FROM bank_statement_file_event cv WHERE cv.entity_id = ${f}.entity_id AND cv.file_id = ${f}.id AND cv.event = 'counted' ORDER BY cv.seq DESC LIMIT 1))`;
/** the events' rows as a list shows them: a count that is behind the books is taken off (null = not counted) */
async function countsAsNow(db, e, rows) {
  if (!rows.some((row) => numberOrNull(row.open_lines === undefined ? null : row.open_lines) !== null)) return rows;
  const behind = new Set((await db.query(`SELECT bf.id FROM bank_statement_file bf WHERE bf.entity_id = $1 AND bf.id = ANY($2::uuid[]) AND ${countBehindSql('bf')}`, [e, rows.map((row) => row.file_id)])).rows.map((row) => row.id));
  return rows.map((row) => (behind.has(row.file_id) ? Object.assign({}, row, { open_lines: null }) : row));
}
/**
 * FW4-04: the Bank page counted the lines of a kept file still to answer; the SERVER keeps it (insert-only, the newest wins), so the hub's next step reads the same on every device and every paint.
 * → { id, open_lines }. Refuses in words: a count that is not a whole number 0 to 100000, a file that is not this shop's (null), the column not there yet (503 STATEMENT_NOT_READY).
 */
async function noteLines(withEntity, e, id, open, by) {
  await mustBeReady();
  if (!Number.isInteger(open) || open < 0 || open > 100000) throw refuse('The count of lines still to answer must be a whole number from 0 to 100000.', 'COUNT_INVALID', 400);
  if (!(await require('./schema').hasColumn('bank_statement_file_event', 'open_lines'))) throw refuse('The database update that keeps the count of lines to answer has not been run yet. Nothing was saved.', 'STATEMENT_NOT_READY', 503);
  return withEntity(e, async (db) => {
    const row = (await db.query('SELECT id FROM bank_statement_file WHERE id = $1 AND entity_id = $2', [id, e])).rows[0];
    if (!row) return null;
    const stamp = stampOf(by);
    await db.query("INSERT INTO bank_statement_file_event (entity_id, file_id, event, open_lines, by_user, by_name, by_firm, grant_id) VALUES ($1, $2, 'counted', $3, $4, $5, $6, $7)", [e, id, open, stamp.user, stamp.name, stamp.firm, stamp.grant_id]);
    return { id, open_lines: open };
  });
}
async function recordEvent(db, e, fileId, event, by) {
  const stamp = stampOf(by);
  await db.query(`INSERT INTO bank_statement_file_event (entity_id, file_id, event, by_user, by_name, by_firm, grant_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [e, fileId, event, stamp.user, stamp.name, stamp.firm, stamp.grant_id]);
}

/**
 * is this file already in the box, and does it cross another file of the account? → { duplicate: row|null, overlapping: [row], label (the account's last label) }. Reads only; the unique index is the final word on a race.
 */
async function checkAgainstBox(db, e, accountId, sha256, from, to) {
  const found = await db.query(
    `SELECT ${COLS}, (sha256 = $3) AS same FROM bank_statement_file WHERE entity_id = $1 AND account_id = $2 AND (sha256 = $3 OR (period_from <= $5::date AND period_to >= $4::date)) ORDER BY created_at DESC LIMIT 20`,
    [e, accountId, sha256, from, to]
  );
  const label = await db.query(`SELECT label FROM bank_statement_file WHERE entity_id = $1 AND account_id = $2 AND label IS NOT NULL ORDER BY seq DESC LIMIT 1`, [e, accountId]);
  return { duplicate: found.rows.find((row) => row.same) || null, overlapping: found.rows.filter((row) => !row.same), label: label.rows[0] ? label.rows[0].label : null };
}

/** a date as the owner reads it in a sentence: 1 Oct 2026 */
const { dayWords } = require('./books-lock-note');

/** which optional columns this keep fills: the layout (b943) and the closing (b922), each only when the body carries it AND the column exists (before the migration the file is kept as it always was) → { layout, closing } */
async function keptColumns(given) {
  const has = (name) => require('./schema').hasColumn('bank_statement_file', name);
  return { layout: given.layout != null && (await has('layout')), closing: given.closingMinor != null && (await has('closing_minor')) };
}
/**
 * addStatement(withEntity, e, account, currency, body, by) → { file, overlaps: [{ id, name, period_from, period_to }], words }
 * `account` = the chart account the body names (the route resolved it, a group is no account); `currency` = the books' currency. Insert-only; the row and its 'added' event commit together. The bytes are put FIRST
 * (an object whose row never landed is deleted again here, never left as a file nobody lists).
 */
async function addStatement(withEntity, e, account, currency, body, by) {
  await mustBeReady();
  const given = validate(body, currency);
  const wrong = await require('./bank-account-held').refusalFor(withEntity, e, body, stampOf(by), account.account_id); /* REQ-FIRM-SEAT-WRONG-DOCUMENT: is the file for this ledger, for every seat */
  if (wrong) throw refuse(wrong.said, wrong.code, wrong.status);
  const first = await withEntity(e, (db) => checkAgainstBox(db, e, account.account_id, given.sha256, given.from, given.to));
  if (first.duplicate) throw Object.assign(refuse('This statement is already kept, for ' + dayWords(first.duplicate.period_from) + ' to ' + dayWords(first.duplicate.period_to) + '.', 'ALREADY_IN_BOX', 409), { existing_id: first.duplicate.id });
  const stamp = stampOf(by);
  const attachmentId = await storage.putForParticipants({ name: given.name, mime: given.mime, size: given.buffer.length, buffer: given.buffer, uploaded_by: stamp.user, participants: [e], forEntity: e });
  if (!attachmentId) throw refuse('The file could not be kept. Nothing was added; try again.', 'FILE_NOT_KEPT', 503);
  try {
    const row = await withEntity(e, async (db) => {
      const label = given.label || first.label;
      const crossed = first.overlapping.length > 0;
      const { layout, closing } = await keptColumns(given);
      const inserted = await db.query(
        `INSERT INTO bank_statement_file (entity_id, account_id, label, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source, overlap_flag, by_user, by_name, by_firm, grant_id${closing ? ', closing_minor' : ''}${layout ? ', layout' : ''})
         VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17${closing ? ', $18' : ''}${layout ? ', $' + (closing ? 19 : 18) + '::jsonb' : ''}) RETURNING ${COLS}`,
        [e, account.account_id, label, given.from, given.to, given.currency, given.sha256, attachmentId, given.name, given.buffer.length, given.mime, stamp.grant_id ? 'adviser' : 'owner', crossed, stamp.user, stamp.name, stamp.firm, stamp.grant_id].concat((closing ? [given.closingMinor] : []).concat(layout ? [JSON.stringify(given.layout)] : []))
      );
      await recordEvent(db, e, inserted.rows[0].id, 'added', by);
      return inserted.rows[0];
    });
    const overlaps = first.overlapping.map((item) => ({ id: item.id, name: item.name, period_from: item.period_from, period_to: item.period_to }));
    return { file: shown(row), overlaps, words: overlaps.length ? 'Kept. It overlaps ' + overlaps.length + ' other statement' + (overlaps.length === 1 ? '' : 's') + ' of this account (' + overlaps.map((item) => dayWords(item.period_from) + ' to ' + dayWords(item.period_to)).join(', ') + '). Both are shown.' : 'Kept.' };
  } catch (err) {
    await withEntity(e, (db) => db.query(`DELETE FROM cb_attachment WHERE id = $1 AND entity_id = $2`, [attachmentId, e])).catch(require('./logger').orElse('statement box: the half-saved file bytes could not be removed after the row failed — left for the purge', undefined)); /* the row never landed: its bytes go too */
    if (err && err.code === '23505') throw Object.assign(refuse('This statement is already kept for this account.', 'ALREADY_IN_BOX', 409), { statementBox: true }); /* two presses at once: the unique index decided */
    throw err;
  }
}

/** b943: rows { account_id, layout, seq } → Map account_id → the layout of the account's NEWEST file that carried one (the insert-only table keeps every file's own layout; the newest wins) */
function layoutsOf(rows) {
  const newest = new Map();
  for (const row of rows) {
    const seen = newest.get(row.account_id);
    if (!seen || Number(row.seq) > Number(seen.seq)) newest.set(row.account_id, row);
  }
  return new Map([...newest].map(([id, row]) => [id, row.layout]));
}
/** the first and last day of 'YYYY-MM' */
function monthBounds(month) {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return { first: month + '-01', last: month + '-' + String(last).padStart(2, '0') };
}
/** the `count` months ending at `endMonth` ('YYYY-MM'), oldest first */
function monthsUpTo(endMonth, count) {
  const out = [];
  let year = Number(endMonth.slice(0, 4)),
    month = Number(endMonth.slice(5, 7));
  for (let n = 0; n < count; n++) {
    out.unshift(year + '-' + String(month).padStart(2, '0'));
    month -= 1;
    if (month === 0) { month = 12; year -= 1; }
  }
  return out;
}
/** the window the list covers: `count` (1 to 24, default 6) months ending at `to` ('YYYY-MM', default the shop's current month) */
function windowOf(query, todayIso) {
  const count = query.months == null || query.months === '' ? 6 : Number(query.months);
  if (!Number.isInteger(count) || count < 1 || count > MAX_MONTHS) throw refuse('Months is a whole number from 1 to ' + MAX_MONTHS + '.', 'MONTHS_INVALID', 400);
  const end = query.to == null || query.to === '' ? String(todayIso).slice(0, 7) : String(query.to);
  if (!MONTH.test(end)) throw refuse('The last month is YYYY-MM.', 'MONTH_INVALID', 400);
  return monthsUpTo(end, count);
}

const MAX_BACK = 36; /* how far back an unsigned month is looked for */
/** does a period (first day, last day) touch the month 'YYYY-MM' */
const touches = (from, to, month) => from <= monthBounds(month).last && to >= monthBounds(month).first;
/** the day an account is in use from, off the startsColumns of its row */
const inUseFrom = (row) => row.first_day || row.made_on || row.opening_day || null;
/** is the account in use in the month ending on `last`: it has entries there, or it began by then and is still in use */
const inUseIn = (account, last) => !!account.entries || (!!account.starts && account.starts <= last && account.active !== false);
/**
 * monthState(account, month, today) → { in_use, over, statement, signed, earlier, missing }: ⭐ THE ONE ANSWER to "is a statement missing for this month" (Period end and the firm's list).
 * account = { starts, active, entries (this month has entries), spans: [[from, to]] of the kept files, signed_to, signed_spans: [{from, to}] of the live sign-offs }. A month since the account began, over by today, with no statement and not
 * signed off has no statement, also when the books have no entries: a quiet month is where something may be missing. An account no longer in use is asked only for a month with entries.
 */
/** do the live sign-offs' own periods cover the month, from its first day (or the account's) to its last */
function signedOwn(account, month) {
  const { first, last } = monthBounds(month);
  const since = account.starts && account.starts > first ? account.starts : first;
  return since <= last && require('./books-todo-bank-lines').covered((account.signed_spans || []).map((one) => ({ from: one.counts_from || one.from, to: one.to })), since, last);
}
/** a month covered by its own sign-offs past the unbroken run (signed_to): the first month before it that is not signed, or null */
function unsignedBefore(account, month) {
  const covers = (one) => (!!account.signed_to && account.signed_to >= monthBounds(one).last) || signedOwn(account, one);
  const start = String(account.starts || account.signed_to || month).slice(0, 7);
  return monthsUpTo(month, MAX_BACK).find((one) => one >= start && one < month && !covers(one)) || null;
}
function monthState(account, month, today) {
  const { last } = monthBounds(month);
  const inUse = inUseIn(account, last);
  const statement = (account.spans || []).some(([from, to]) => touches(from, to, month));
  const inRun = !!account.signed_to && account.signed_to >= last,
    signed = inRun || signedOwn(account, month);
  const over = last < today;
  return { in_use: inUse, over, statement, signed, earlier: signed && !inRun ? unsignedBefore(account, month) : null, missing: inUse && over && !statement && !signed };
}

/**
 * cells(accounts, files, months) → [{ account_id, month, missing, file_ids }]: ONE definition of "a month has a statement": a file whose period touches the month (the days, not the label). Pure: the test and the list use this.
 */
function cells(accounts, files, months) {
  const out = [];
  for (const account of accounts) {
    const mine = files.filter((file) => file.account_id === account.account_id);
    for (const month of months) {
      const here = mine.filter((file) => touches(file.period_from, file.period_to, month));
      const newest = here.slice().sort((a, b) => String(b.period_to).localeCompare(String(a.period_to)) || String(b.period_from).localeCompare(String(a.period_from)))[0];
      out.push({ account_id: account.account_id, month, missing: here.length === 0, file_ids: here.map((file) => file.id), overlaps: here.some((file) => file.overlaps === true), newest_id: newest ? newest.id : null, newest_name: newest ? newest.name || null : null, newest_to: newest ? newest.period_to : null });
    }
  }
  return out;
}

/**
 * list(db, e, { accounts (the chart accounts the page lists as banks, resolved by the route), chart (every chart account, to name an account that has files but is not listed), months }) → { months, accounts: [{ account_id, code, name, label, cells }], files, older }
 * The accounts are the page's own bank list (bkbBanks), never a second definition; an account that holds files but is no longer on the list is still shown. TWO reads however many accounts.
 */
async function list(db, e, { accounts, chart, months }) {
  await mustBeReady();
  const first = monthBounds(months[0]).first;
  const [fileRows, events] = await Promise.all([
    db.query(`SELECT ${COLS}${await closingCol()} FROM bank_statement_file WHERE entity_id = $1 ORDER BY period_from, seq LIMIT ${MAX_FILES}`, [e]),
    db.query(`SELECT file_id, count(*) FILTER (WHERE event = 'read') AS reads, max(at) FILTER (WHERE event = 'read') AS read_at${await openLinesTerm()} FROM bank_statement_file_event WHERE entity_id = $1 GROUP BY file_id`, [e])
  ]);
  const layouts = (await require('./schema').hasColumn('bank_statement_file', 'layout')) ? layoutsOf((await db.query(`SELECT account_id, layout, seq FROM bank_statement_file WHERE entity_id = $1 AND layout IS NOT NULL`, [e])).rows) : new Map(); /* b943 */
  const lastFour = await require('./bank-last4').readLast4(db, e); /* b985 */
  const seen = new Map((await countsAsNow(db, e, events.rows)).map((row) => [row.file_id, row]));
  const all = fileRows.rows.map((row) => shown(Object.assign({}, row, seen.get(row.id) || {})));
  const last = monthBounds(months[months.length - 1]).last;
  const inWindow = all.filter((file) => file.period_from <= last && file.period_to >= first);
  const listed = accounts.slice();
  for (const file of all) if (!listed.some((item) => item.account_id === file.account_id)) listed.push((chart || []).find((item) => item.account_id === file.account_id) || { account_id: file.account_id, code: null, name: null });
  const labelOf = (accountId) => (all.filter((file) => file.account_id === accountId && file.label && !readsAsPeriod(file.label)).pop() || {}).label || null;
  return {
    months,
    accounts: listed.map((item) => ({ account_id: item.account_id, code: item.code == null ? null : String(item.code), name: item.name || null, label: labelOf(item.account_id), layout: layouts.get(item.account_id) || null, last4: lastFour.get(item.account_id) || null })), /* a period-shaped label kept before the test existed is never shown as the account's name */
    cells: cells(listed, inWindow, months),
    files: inWindow,
    older: all.length - inWindow.length
  };
}

/** the two columns an account's history starts on (first_day, made_on), written once: withStarts reads them for one shop, the firm's bank facts splice them per client (`entity` = a $n, `a` = the ledger_account alias) */
const startsColumns = (entity, a) => `LEAST((SELECT MIN(en.posting_date) FROM journal_line li JOIN journal_entry en ON en.entry_id = li.entry_id AND en.entity_id = li.entity_id WHERE li.entity_id = ${entity} AND li.account_id = ${a}.account_id AND COALESCE(en.source_ref, '') NOT LIKE 'opening:%'), (SELECT MIN(f.period_from) FROM bank_statement_file f WHERE f.entity_id = ${entity} AND f.account_id = ${a}.account_id))::text AS first_day, CASE WHEN ${a}.role IS NULL THEN ${a}.created_at::date::text END AS made_on, (SELECT MIN(oe.posting_date) FROM journal_line ol JOIN journal_entry oe ON oe.entry_id = ol.entry_id AND oe.entity_id = ol.entity_id WHERE ol.entity_id = ${entity} AND ol.account_id = ${a}.account_id AND oe.source_ref LIKE 'opening:%')::text AS opening_day`;
/** ⭐ THE ONE RULE for the first day a line of an account can be booked: the books' start, or the day of its opening balance when that is later; null when neither. The sign-off (bank-rec-signoff linesCountFrom) and the list (withStarts) both ask it */
const linesCountDay = (booksStart, openingDay) => [booksStart, openingDay].filter(Boolean).sort().pop() || null;
/**
 * withStarts(db, e, accounts, booksStart) → the accounts, each with starts_on ('YYYY-MM-DD' or null): the day the account's own history begins = the earlier of its first entry (an opening entry is not activity) and its first kept statement; a ledger the owner added (no role) with neither starts the day it was made. null = ask from the books' start, as before (FW4-02). lines_count_from = the first day a line of the account can be booked (linesCountDay over the books' start as the sign-off reads it), absent when neither day is known.
 * The Bank hub asks for no statement of a month before it (web bkhBeforeAccount): one reader of the one day.
 */
async function withStarts(db, e, accounts, booksStart) {
  const list = accounts || [];
  if (!list.length) return list;
  const found = await db.query(
    `SELECT a.account_id, ${startsColumns('$1', 'a')} FROM ledger_account a WHERE a.entity_id = $1 AND a.account_id = ANY($2::uuid[])`,
    [e, list.map((item) => item.account_id).filter(Boolean)]
  );
  const byId = new Map(found.rows.map((row) => [String(row.account_id), row]));
  return list.map((item) => {
    const row = byId.get(String(item.account_id)) || {},
      from = linesCountDay(booksStart, row.opening_day);
    return Object.assign({}, item, { starts_on: row.first_day || row.made_on || null }, from ? { lines_count_from: from } : {});
  });
}
/**
 * open(withEntity, e, id, use, by, handle) → { file: { name, mime, data }, row }: the bytes of one kept statement, through the storage adapter, or null when it is not this shop's. `use` = 'read' (the Bank page loads it into the reader) or 'download'.
 * The event is written in the same request unless the request is read only (an auditor: the grant's own look is the record).
 */
async function open(withEntity, e, id, use, by) {
  await mustBeReady();
  const row = await withEntity(e, async (db) => (await db.query(`SELECT ${COLS}, attachment_id FROM bank_statement_file WHERE id = $1 AND entity_id = $2`, [id, e])).rows[0] || null);
  if (!row) return null;
  const file = await storage.getBlob(row.attachment_id, e);
  if (!file || file.data == null) throw refuse('The kept file could not be opened. Nothing was lost; try again in a minute.', 'FILE_NOT_OPENED', 503);
  if (!reqctx.isReadOnly()) await withEntity(e, (db) => recordEvent(db, e, row.id, use === 'read' ? 'read' : 'downloaded', by));
  return { file: { name: row.name, mime: row.mime, data: file.data }, row: shown(row) };
}

/** cash-roles.isBankLedger as SQL: the bank role ledger, or a role-less or cash-channel ledger under the same group (the accounts the Bank page offers) */
const bankLedgerSql = (alias, entity) => `(${alias}.role = 'bank' OR ((${alias}.role IS NULL OR ${alias}.role IN (${roleList(require('./cash-roles').CASH_ROLES)})) AND ${alias}.is_group IS NOT TRUE
  AND ${alias}.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = ${entity} AND m.role = 'bank')))`;
/** a kept statement file of the ledger, or a live sign-off of it (`signs` = the sign-off table is there) */
const statementHeldSql = (alias, entity, signs) => `(EXISTS (SELECT 1 FROM bank_statement_file hf WHERE hf.entity_id = ${entity} AND hf.account_id = ${alias}.account_id)${signs ? ` OR ${require('./bank-rec-reopen').signOffHeldSql('hs', entity, alias + '.account_id')}` : ''})`;
/** cash-roles.isAskedForStatement as SQL */
const statementAskedSql = (alias, entity, signs) => `(${bankLedgerSql(alias, entity)} AND (${alias}.role IS NULL OR ${alias}.role NOT IN (${roleList(require('./cash-roles').TRANSIT_ROLES)}) OR ${statementHeldSql(alias, entity, signs)}))`;
module.exports = { dayWords, numberOrNull, bankLedgerSql, statementHeldSql, statementAskedSql, touches, monthState, inUseFrom, NEWEST_OPEN_LINES, countBehindSql, countsAsNow, startsColumns, withStarts, linesCountDay, noteLines, openLinesTerm, closingCol, layoutOf, layoutsOf, KIND_MIME, keptKindWords, readsAsPeriod, COLS, shown, MAX_FILES, validate, hashOf, add: addStatement, list, open, cells, monthsUpTo, monthBounds, windowOf, checkAgainstBox, ready, recordEvent, WAITS, refuse, verdictOf, MAX_MONTHS };
