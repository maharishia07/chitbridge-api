/**
 * lib/books-journal-draft.js — ACC-676: an unfinished manual journal (migration b979, books_journal_draft). No effect on the books, no number, no total.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      list · create · update · remove · consume (inside the send's own transaction) · send
 * CALLED BY routes/books-actions.js (/drafts…) · lib/books-action.js prepareAction (consume)
 * FLOW      what a person typed, checked for shape only → kept → edited (the writer states the updated_at it read; a newer one is refused) → sent: the existing prepare, and the draft goes in the same transaction
 *           A firm sees and changes only the drafts written under its own grant; the client's owner sees all of the client's.
 * CARD      14-accounting/README
 */
'use strict';
const { withEntity } = require('../db');
const schema = require('./schema');
const pageLimit = require('./page-limit');

const TABLE = 'books_journal_draft';
const MAX_LINES = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = 'draft_id, body, author_name, updated_at';
const refusal = (code, status, words) => require('./books-action').refusal(code, status, words);
const gone = () => refusal('NOT_FOUND', 404, 'There is no such draft.');

/** refused while the switch is off or the table is not there */
async function ready() {
  if (!require('./books-journal-list').on()) throw refusal('NOT_FOUND', 404, 'Not found');
  if (!(await schema.hasTable(TABLE, { strict: true }))) throw refusal('BOOKS_DRAFTS_NOT_SWITCHED_ON', 503, 'Journal drafts are not switched on yet. Nothing was saved.');
}

/** shape only: an unfinished journal may miss a date, a side or a balance; it may never name a party */
function bodyOf(given) {
  const body = { narration: String(given.narration || '').slice(0, 500), date: /^\d{4}-\d{2}-\d{2}$/.test(String(given.date || '')) ? given.date : null, lines: given.lines || [], ...(given.clears_suspense ? { clears_suspense: String(given.clears_suspense).trim().slice(0, 60) } : {}) };
  if (!Array.isArray(body.lines) || body.lines.length > MAX_LINES || body.lines.some((line) => !line || typeof line !== 'object')) throw refusal('ACTION_BODY_INVALID', 422, 'A draft holds up to ' + MAX_LINES + ' lines.');
  if (body.lines.some((line) => line.party || line.party_id)) throw refusal('ACTION_PARTY_NOT_IN_V1', 422, 'A journal draft names no customer or supplier. Take the name off the line.');
  return body;
}

const viewOf = (row, currency) => ({ draft_id: row.draft_id, currency, narration: row.body.narration, date: row.body.date, lines: row.body.lines, ...(row.body.clears_suspense ? { clears_suspense: row.body.clears_suspense } : {}), author_name: row.author_name, updated_at: row.updated_at });
/** THE ONE "only what this person wrote" clause over drafts, on the parameter it is given (null = everybody's); lib/books-journal-list asks the same */
const writtenBy = (n) => `($${n}::text IS NULL OR author_identity_id::text = $${n})`;
/** the firm's own grant (everything of the client for the owner), narrowed to the person's own for a writer marked own_only */
const MINE = `($2::uuid IS NULL OR grant_id = $2) AND ${writtenBy(3)}`;
const seen = (store, actor) => [store, actor.grant_id || null, actor.own_only ? String(actor.identity_id) : null];

/** the drafts this seat may see, newest first, one page */
async function list(store, actor, query, books) {
  await ready();
  const limit = pageLimit.limitOf(query.limit, 25, 100);
  const page = pageLimit.pageOf(query.page);
  const currency = require('./books').curOf(books);
  return withEntity(store, async (handle) => {
    const where = `FROM ${TABLE} WHERE store = $1 AND ${MINE}`;
    const total = (await handle.query(`SELECT count(*)::int AS n ${where}`, seen(store, actor))).rows[0].n;
    const rows = (await handle.query(`SELECT ${COLUMNS} ${where} ORDER BY updated_at DESC, draft_id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, seen(store, actor))).rows;
    return { drafts: rows.map((row) => viewOf(row, currency)), total, page, limit };
  });
}

/** keep what was typed; nothing is posted and no number is given */
async function create(store, actor, given, books) {
  await ready();
  const body = bodyOf(given);
  return withEntity(store, async (handle) => {
    const made = await handle.query(`INSERT INTO ${TABLE} (store, grant_id, author_identity_id, author_name, body) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`, [store, actor.grant_id || null, actor.identity_id, actor.name || null, JSON.stringify(body)]);
    return viewOf(made.rows[0], require('./books').curOf(books));
  });
}

/** save over the draft only where the writer read the latest one */
async function update(store, actor, draftId, given, books) {
  await ready();
  if (!UUID.test(String(draftId))) throw gone();
  const body = bodyOf(given);
  return withEntity(store, async (handle) => {
    const kept = await handle.query(`SELECT updated_at FROM ${TABLE} WHERE store = $1 AND ${MINE} AND draft_id = $4 FOR UPDATE`, [...seen(store, actor), draftId]);
    if (!kept.rows[0]) throw gone();
    if (new Date(given.updated_at).getTime() !== new Date(kept.rows[0].updated_at).getTime()) throw refusal('DRAFT_CHANGED', 409, 'Somebody else saved this draft since you opened it. Open it again. Nothing was saved.');
    const saved = await handle.query(`UPDATE ${TABLE} SET body = $2, author_identity_id = $3, author_name = $4, updated_at = date_trunc('milliseconds', now()) WHERE draft_id = $1 RETURNING ${COLUMNS}`, [draftId, JSON.stringify(body), actor.identity_id, actor.name || null]); /* whoever saved it last wrote it */
    return viewOf(saved.rows[0], require('./books').curOf(books));
  });
}

/** delete a draft of this seat; one it cannot see is 404 */
async function remove(store, actor, draftId) {
  await ready();
  if (!UUID.test(String(draftId))) throw gone();
  return withEntity(store, async (handle) => {
    const done = await handle.query(`DELETE FROM ${TABLE} WHERE store = $1 AND ${MINE} AND draft_id = $4 RETURNING draft_id`, [...seen(store, actor), draftId]);
    if (!done.rows[0]) throw gone();
    return { ok: true, draft_id: done.rows[0].draft_id };
  });
}

/** inside the prepare's transaction: the draft goes, or nothing at all happens */
async function consume(handle, store, draftId, actor) {
  const done = await handle.query(`DELETE FROM ${TABLE} WHERE store = $1 AND ${MINE} AND draft_id = $4 RETURNING draft_id`, [...seen(store, actor), draftId]);
  if (!done.rows[0]) throw gone();
}

/** send for approval: the existing prepare of a journal, with the draft's own words */
async function send(store, actor, draftId, books) {
  await ready();
  if (!UUID.test(String(draftId))) throw gone();
  const found = await withEntity(store, (handle) => handle.query(`SELECT body FROM ${TABLE} WHERE store = $1 AND ${MINE} AND draft_id = $4`, [...seen(store, actor), draftId]));
  if (!found.rows[0]) throw gone();
  return require('./books-action').prepareAction(store, actor, { kind: 'journal', body: found.rows[0].body, client_ref: 'draft:' + draftId, draft: draftId }, books);
}
module.exports = { list, create, update, remove, consume, send, writtenBy };
