'use strict';
/**
 * lib/bank-statement-undo.js - "Undo this statement": take back, in ONE transaction, exactly the entries one kept statement file posted (lane bank-undo-1216, Athi's bank flow v2).
 * OWNER     cb-finance
 * RISK      money (reverses entries) + access
 * OWNS      fileIdOf(body) -> { file_id } | {} (the optional statement_file_id a posting door carries) · fileColumn(db, e, header, values) (the journal_entry.file_id column of an insert) · ready() · undo(db, e, fileId, input, by)
 * CALLED BY lib/books-store.js insertEntry (fileColumn) · lib/books-manual.js eventOf and routes/books.js POST /entries (fileIdOf) · routes/books.js POST /bank/statements/:file_id/undo (undo)
 * FLOW      the person's list of entry ids ─▶ lock (the same key as a sign-off and a re-open: bankrec-reopen:<account>) ─▶ the live set of the file READ AFTER the lock ─▶ every refusal ─▶ B.reverseEntry per entry, entry_no DESCENDING
 *           ─▶ one 'undone' event. Nothing is deleted: each reversal is a new entry dated on the original's own day (a locked month is refused up front, never moved).
 * HOW       NOT UNDOABLE BY FILE: an entry made before b942 (no file_id), and an entry a door did not stamp (receipts/payments and bills raised from a line: only POST /entries and POST /events carry statement_file_id today).
 *           Those stay as they are; the answer says how many entries of the statement are not linked, in words.
 * REFUSES   409 UNDO_LIST_CHANGED (the list is not the file's live set) · UNDO_MONTH_SIGNED · the books' own lock (PERIOD_LOCKED / YEAR_CLOSED) · UNDO_APPROVAL_HELD · ENTRY_OF_LIVE_BILL / ENTRY_HAS_REPAYMENTS / SUSPENSE_HAS_CLEARS (the owner's own reverse guards, same helper)
 *           · UNDO_ENTRY_SETTLED (a later entry settles against it) · UNDO_ENTRY_FROM_CHIT (a chit has gone to the other side; reverse it from the bill) · UNDO_NOTHING_LEFT (already undone).
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const File = require('./bank-statement-file');
const refuse = (words, code, status) => Object.assign(File.refuse(words, code, status || 409), { field: undefined });

/** the optional statement_file_id of a posting body: { file_id } when it is an id, {} when absent; anything else is refused in words */
function fileIdOf(body) {
  const given = body && body.statement_file_id;
  if (given == null || given === '') return {};
  if (!UUID.test(String(given))) throw refuse('Which statement is this from? The statement id is not an id.', 'STATEMENT_ID_INVALID', 400);
  return { file_id: String(given).toLowerCase() };
}

/** has b942 run (the column the link lives in)? */
const ready = async () => require('./schema').hasColumn('journal_entry', 'file_id');

/** the extra insert column of ONE entry: file_id, only for an entry that names a bank line, is not a reversal, and a file of THIS shop (RLS); pushes its value -> { columns, marks } */
async function fileColumn(db, e, header, values) {
  if (!header.file_id || header.reverses_entry_id || !(await ready())) return { columns: '', marks: '' };
  if (!require('./bank-source-ref').bankLineOf(header.source_ref)) return { columns: '', marks: '' };
  const kept = await db.query('SELECT 1 FROM bank_statement_file WHERE id = $1 AND entity_id = $2', [header.file_id, e]);
  if (!kept.rows.length) throw require('./bank-rec-signoff').refuse('That statement is not kept in this shop. Nothing was posted.', 'STATEMENT_NOT_FOUND', 404); /* the posting door's own refusal shape (refusalOf reads it), not the statement box's */
  values.push(header.file_id);
  return { columns: ', file_id', marks: ',$' + values.length };
}

/** the live entries of the file: not a reversal, not already reversed; oldest number first */
async function liveOf(db, e, fileId) {
  return (await db.query(
    `SELECT x.entry_id, x.entry_no, x.posting_date::text AS posting_date, x.source_chit_id, x.source_ref, x.total_minor, x.narration
       FROM journal_entry x
      WHERE x.entity_id = $1 AND x.file_id = $2 AND x.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id)
      ORDER BY x.created_at, x.entry_id`,
    [e, fileId]
  )).rows;
}

/** the entries of the list a later live entry settles against (a bill posted from the file and then paid) -> Set of entry ids */
async function settledOf(db, e, ids) {
  const { reversedSql } = require('./books-allocation-sql');
  const found = await db.query(
    `SELECT DISTINCT d.entry_id FROM party_item d
       JOIN party_item a ON a.entity_id = d.entity_id AND a.against_ref = d.ref AND a.ref_kind = 'allocation' AND a.entry_id IS DISTINCT FROM d.entry_id AND NOT ${reversedSql('a')}
      WHERE d.entity_id = $1 AND d.entry_id = ANY($2::uuid[]) AND d.ref_kind NOT IN ('allocation', 'reversal')`,
    [e, ids]
  );
  return new Set(found.rows.map((row) => String(row.entry_id)));
}

/** is an approval still waiting that would post from this file? */
async function heldFor(db, e, fileId) {
  if (!(await require('./schema').hasTable('books_action_step'))) return false;
  const held = await db.query(
    `SELECT 1 FROM books_action_step p WHERE p.store = $1 AND p.step = 'prepared' AND p.body ->> 'statement_file_id' = $2
        AND NOT EXISTS (SELECT 1 FROM books_action_step t WHERE t.action_id = p.action_id AND t.step IN ('accepted', 'withdrawn')) LIMIT 1`,
    [e, fileId]
  );
  return held.rows.length > 0;
}

/** the person's list and reason, checked: { reason, named } or the refusal in words */
function inputOf(input) {
  const reason = String((input && input.reason) || '').trim();
  if (reason.length < 3) throw refuse('Say why the statement is being undone (at least 3 characters). The reason is kept with the reversals.', 'UNDO_REASON_REQUIRED', 422);
  const named = Array.isArray(input && input.entry_ids) ? input.entry_ids.map((id) => String(id).toLowerCase()) : null;
  if (!named || !named.length || named.some((id) => !UUID.test(id)) || new Set(named).size !== named.length) throw refuse('Send the list of entries you saw, once each.', 'UNDO_LIST_NEEDED', 400);
  return { reason, named };
}

/** the list the person saw must be exactly the live set of the file, read after the lock */
function mustMatch(live, named) {
  if (!live.length) throw refuse(NOTHING_LEFT, 'UNDO_NOTHING_LEFT', 409);
  const liveIds = new Set(live.map((row) => String(row.entry_id)));
  if (live.length !== named.length || named.some((id) => !liveIds.has(id))) throw refuse('The entries of this statement are not the ones you saw (' + live.length + ' now). Nothing was changed; look again and press Undo again.', 'UNDO_LIST_CHANGED', 409);
}

/** is a live bank sign-off of the account over this stretch of days? -> { period_from, period_to } | undefined */
async function signedOver(db, e, accountId, from, to) {
  return (await db.query(
    `SELECT period_from::text AS period_from, period_to::text AS period_to FROM bank_rec_log b WHERE b.entity_id = $1 AND b.account_id = $2 AND b.kind = 'statement' AND ${require('./bank-rec-reopen').LIVE('b')} AND b.period_from <= $4::date AND b.period_to >= $3::date LIMIT 1`,
    [e, accountId, from, to]
  )).rows[0];
}

/** the month of the file and of every entry must be unsigned and unlocked (the books' own lock rule, strict: refused in the engine's words, never moved) */
async function mustBeOpenMonths(db, e, file, live) {
  const signed = await signedOver(db, e, file.account_id, file.period_from, file.period_to);
  if (signed) throw refuse('The month ' + signed.period_from + ' to ' + signed.period_to + ' is signed off. Re-open the sign-off first, then undo the statement.', 'UNDO_MONTH_SIGNED', 409);
  const days = [...new Set(live.map((row) => row.posting_date))];
  const hit = (await db.query(`SELECT d::text AS day FROM unnest($3::date[]) AS d WHERE EXISTS (SELECT 1 FROM bank_rec_log b WHERE b.entity_id = $1 AND b.account_id = $2 AND b.kind = 'statement' AND ${require('./bank-rec-reopen').LIVE('b')} AND b.period_from <= d AND b.period_to >= d) LIMIT 1`, [e, file.account_id, days])).rows[0]; /* ONE read for every day */
  if (hit) throw refuse('An entry dated ' + hit.day + ' falls in a signed-off month. Re-open the sign-off first.', 'UNDO_MONTH_SIGNED', 409);
  const months = new Map(days.map((day) => [day.slice(0, 7), day]));
  for (const day of months.values()) await require('./bank-rec-signoff').mustBeOpen(db, e, day); /* one lock test per month */
}

/** the entry-by-entry refusals: the owner's own reverse guards (one helper), a later entry that settles against it, a bill that went to the other side */
async function mustBeReversible(db, e, live) {
  const ids = live.map((row) => row.entry_id);
  const guards = await require('./books-live-bill').reverseRefusals(db, e, ids);
  for (const row of live) if (guards.has(String(row.entry_id))) throw refuse(row.entry_no + ': ' + guards.get(String(row.entry_id)).words, guards.get(String(row.entry_id)).code, 409);
  const settled = await settledOf(db, e, ids);
  for (const row of live) if (settled.has(String(row.entry_id))) throw refuse(row.entry_no + ' has been paid or settled by a later entry. Take that back first, then undo the statement.', 'UNDO_ENTRY_SETTLED', 409);
  for (const row of live) if (row.source_chit_id || /^chit:/.test(String(row.source_ref || ''))) throw refuse(row.entry_no + ' came from a bill sent to the other side. Reverse it from the bill.', 'UNDO_ENTRY_FROM_CHIT', 409);
}

/** every refusal that does not need the person's list: the months (signed, locked), a held approval, and the entry-by-entry guards. Read-only, so the dry run and the undo share it */
async function preflight(db, e, file, live) {
  await mustBeOpenMonths(db, e, file, live);
  if (await heldFor(db, e, file.id)) throw refuse('An entry from this statement is waiting for the owner\'s approval. Approve or withdraw it first.', 'UNDO_APPROVAL_HELD', 409);
  await mustBeReversible(db, e, live);
}

/** reverse every entry through the one writer, the newest number first; each reversal is dated on the day of its original -> [{ entry_no, reversed_by }] */
async function reverseAll(db, e, live, file, reason, by) {
  const done = [];
  for (const row of [...live].sort((a, b) => b.entry_no.localeCompare(a.entry_no, 'en', { numeric: true }))) {
    const out = await require('./books').reverseEntry(db, e, row.entry_id, { by, reason: 'Statement ' + file.name + ' undone: ' + reason });
    if (!out || out.ok === false || out.duplicate) throw refuse(row.entry_no + ' could not be reversed. Nothing was changed.', 'UNDO_REVERSAL_FAILED', 409);
    done.push({ entry_no: row.entry_no, reversed_by: out.entry_no });
  }
  return done;
}

/**
 * undo(db, e, fileId, input, by, stamp) -> { ok, file_id, reversed: [{ entry_no, reversed_by }], words }. `db` is the open transaction (withEntity); `input` { entry_ids, reason };
 * `by` is the person's id (the reversal's maker); `stamp` the event's writer ({ user, name, firm, grant_id }). Any refusal after the first reversal rolls the whole transaction back.
 */
async function undo(db, e, fileId, input, by, stamp) {
  if (!(await ready()) || !(await File.ready())) throw refuse('Undo is not switched on yet. Nothing was changed.', 'BOOKS_NOT_MIGRATED', 503);
  const { reason, named } = inputOf(input);
  const file = (await db.query('SELECT id, account_id, period_from::text AS period_from, period_to::text AS period_to, name FROM bank_statement_file WHERE id = $1 AND entity_id = $2', [fileId, e])).rows[0];
  if (!file) throw refuse('No such statement in this shop.', 'NOT_FOUND', 404);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['bankrec-reopen:' + file.account_id]); /* the sign-off's own key: a sign-off, a re-open and an undo of one account run one after another */
  const live = await liveOf(db, e, fileId); /* READ AFTER THE LOCK: a post that landed while we waited is in it, so the person's list no longer matches */
  mustMatch(live, named);
  await preflight(db, e, file, live);
  const done = await reverseAll(db, e, live, file, reason, by);
  await File.recordEvent(db, e, fileId, 'undone', stamp);
  return { ok: true, file_id: fileId, reversed: done, words: 'Undone: ' + done.length + (done.length === 1 ? ' entry' : ' entries') + ' of ' + file.name + ' reversed. Nothing was deleted; each reversal is dated on the day of the entry it takes back.' };
}

/** the bank-posted entries of the file's account and period that carry no link (so the undo does not take them back), each with why: payment (a receipt or payment) · bill (raised from a line) · before_undo (made before b942 or by a door that does not link) */
async function notLinkedOf(db, e, file) {
  const sourced = require('./bank-source-ref').postedFromBankLineSql('x');
  const rows = (await db.query(
    `SELECT x.entry_no, CASE WHEN x.source_ref LIKE 'pay:%' THEN 'payment' WHEN x.source_ref LIKE 'chit:%' THEN 'bill' ELSE 'before_undo' END AS why
       FROM journal_entry x WHERE x.entity_id = $1 AND x.file_id IS NULL AND x.reverses_entry_id IS NULL AND x.posting_date BETWEEN $3::date AND $4::date AND ${sourced}
        AND EXISTS (SELECT 1 FROM journal_line l WHERE l.entity_id = x.entity_id AND l.entry_id = x.entry_id AND l.account_id = $2)
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id)
      ORDER BY x.created_at LIMIT 200`,
    [e, file.account_id, file.period_from, file.period_to]
  )).rows;
  return rows.map((row) => ({ entry_no: row.entry_no, why: row.why }));
}

/**
 * dryRun(db, e, fileId) -> { live: [{ entry_id, entry_no, date, total_minor, narration }], not_linked: [{ entry_no, why }], may, why } : what an undo would take back RIGHT NOW, read-only (no lock, no write).
 * The same liveOf and the same preflight as undo, so the list the person sees is the list the undo then checks. may false carries the refusal's code and words in why.
 */
/** the live entries as the dry run shows them */
const shownOf = (live) => live.map((row) => ({ entry_id: row.entry_id, entry_no: row.entry_no, date: row.posting_date, total_minor: Number(row.total_minor), narration: row.narration || null }));
const NOTHING_LEFT = 'Nothing of this statement is left to undo: it was already undone, or none of its entries are linked to it.';

/** the pre-flight verdict, read-only: { may, why } (a refusal in words becomes why; any other failure is thrown) */
async function verdictOf(db, e, file, live) {
  if (!live.length) return { may: false, why: { code: 'UNDO_NOTHING_LEFT', words: NOTHING_LEFT } };
  try {
    await preflight(db, e, file, live);
  } catch (err) {
    if (!(err && (err.statementBox === true || err.refused))) throw err;
    return { may: false, why: { code: err.code, words: err.said || err.message } };
  }
  return { may: true, why: null };
}

async function dryRun(db, e, fileId) {
  if (!(await ready()) || !(await File.ready())) throw refuse('Undo is not switched on yet. Nothing was changed.', 'BOOKS_NOT_MIGRATED', 503);
  const file = (await db.query('SELECT id, account_id, period_from::text AS period_from, period_to::text AS period_to, name FROM bank_statement_file WHERE id = $1 AND entity_id = $2', [fileId, e])).rows[0];
  if (!file) throw refuse('No such statement in this shop.', 'NOT_FOUND', 404);
  const live = await liveOf(db, e, fileId);
  return Object.assign({ live: shownOf(live), not_linked: await notLinkedOf(db, e, file) }, await verdictOf(db, e, file, live));
}

module.exports = { fileIdOf, fileColumn, ready, liveOf, undo, dryRun, inputOf, mustMatch };
