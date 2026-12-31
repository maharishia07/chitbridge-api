/**
 * lib/books-journal-list.js — ACC-677: the manual journals of EVERY client a firm may read, in one list.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      on() (the one switch, CB_JOURNALS) · listJournals(firm, opts, query) → { rows, total, page, limit, has_more, clients, unreadable, cut, waiting_for_me, counts, held_back }
 *           A reader without cost sight of a client (the client does not share costs, or the reader's seat lacks the right) gets ONLY what they wrote themselves (drafts and sent journals, never posted entries or anybody else's amounts); held_back = how many clients that is.
 *           ORDER: what waits for a person first (waiting, then drafts and sent back), then the posted ones; newest date first inside each. counts = one number per state, for the tabs.
 *           An entry that came with a move-in is NOT a manual journal (the server's own mark, source_ref of lib/move-in-ledger): out of the list unless state=moved_in asks for it.
 *           `mine` on a waiting row = this caller wrote it; waiting_for_me counts the waiting rows of every client that somebody else wrote.
 *           A DRAFT row carries its `lines` as typed and both totals (total_minor, credit_minor). A WAITING row carries `lines`: what Approve would post, each with its account and Dr or Cr, for the approver to read first. null = it could not be shown whole, and then it is not approvable from the list.
 * CALLED BY routes/books-grants.js (GET /journals)
 * FLOW      the firm's live clients (books-practice.readLiveClients: the same grants, seats, cost sight and look log as the client list) → per client, in the client's own scope: the approval queue's page
 *           (books-action-queue.queuePage, journals only) and the posted manual entries of the journal → one row each → newest date first → one page. No amount is added up: rows of two clients may be in two currencies.
 * CARD      14-accounting/README
 */
'use strict';
const { withEntity } = require('../db');
const schema = require('./schema');
const pageLimit = require('./page-limit');

const on = () => process.env.CB_JOURNALS === 'on';
const PER_CLIENT = 100; /* the newest of each kind read from one client; `cut` says how many clients had more */
const AT_ONCE = 6;
const STATE_WORDS = { waiting_review: 'waiting', waiting_accept: 'waiting', returned: 'returned', withdrawn: 'withdrawn' }; /* an accepted action is read as its posted entry */
const STATES = ['waiting', 'draft', 'returned', 'posted', 'withdrawn', 'moved_in'];
const RANK = { waiting: 0, draft: 1, returned: 1, posted: 2, withdrawn: 2, moved_in: 2 }; /* what waits for a person stands on top */

const dayOf = (value) => require('./books-engines').ymd(value) || ''; /* the one day reader: a stored day keeps its calendar day in every zone; none = '' (the sort compares it) */
const amount = (minor) => (minor == null ? null : Number(minor));

/** who sent a journal back and why; nothing on any other state */
function sentBackPart(view) {
  const closed = view.state === 'returned' ? view.closed : null;
  if (!closed) return { returned_by: null, return_reason: null };
  return { returned_by: closed.name || null, return_reason: closed.reason };
}

/** one journal action as a list row; `mine` = this caller wrote it */
function actionRow(client, view, callerId) {
  const body = view.body || {};
  const writer = view.prepared || {};
  const mine = !!callerId && String(writer.identity_id) === String(callerId);
  return { client, mine, state: STATE_WORDS[view.state], draft_id: null, body_hash: view.body_hash, action_id: view.action_id, entry_id: null, journal_no: null, date: dayOf(body.date), narration: body.narration || null, total_minor: view.total_minor, currency: view.currency,
    author_name: writer.name || null, approver_name: view.reviewed_by || null, ...sentBackPart(view) };
}

/** THE ONE COSTS RULE (lib/practice-rollup costsFor): the client shares them AND the reader's own seat has the right; else only what the reader wrote */
const blind = (grant) => !require('./practice-rollup').costsFor(grant);

/** the queue's journal actions of one client that this grant wrote (or the client's owner wrote) */
function actionRows(client, grant, views, callerId) {
  const listed = (view) => view.kind === 'journal' && STATE_WORDS[view.state] && (view.grant_id === grant.grant_id || (view.prepared && view.prepared.role === 'owner'));
  return views.filter(listed).map((view) => actionRow(client, view, callerId));
}

/** the description of a line, carried only where one was written */
const noted = (line) => (line.note ? { note: line.note } : {});

/**
 * what posting this journal would write (the same preview the prepare compared its total with, tax lines included), named per account.
 * null unless BOTH sides of the lines add to the total the action carries: two carried totals compared, never a second calculation of the amount.
 */
async function linesOf(handle, store, body, total, currency) {
  try {
    const books = await require('./books').settingOf(handle, store);
    const typed = require('./books-action').journalEvent(books, body, {});
    await require('./books-suspense').judgeClearing(handle, store, books, body, typed, { ref: 'list' });
    const event = await require('./books-manual-tax-ledger').checkedEvent(store, books, typed, handle);
    const seen = await require('./books').previewEntry(handle, store, event);
    if (!seen || !seen.ok) return null;
    const named = await handle.query(NAMES_SQL, [store, seen.lines.map((line) => line.code)]);
    const names = new Map(named.rows.map((row) => [String(row.code), row.name]));
    const lines = seen.lines.map((line) => ({ code: line.code, name: names.get(String(line.code)) || null, side: Number(line.dr_minor) ? 'dr' : 'cr', amount_minor: Number(line.dr_minor) ? Number(line.dr_minor) : Number(line.cr_minor), currency: line.currency || currency, ...noted(line) }));
    const carried = seen.posted.totals; /* the engine's own totals of what would be posted */
    return Number(carried.dr_minor) === total && Number(carried.cr_minor) === total ? lines : null;
  } catch (failure) {
    require('./logger').warn('books-journal-list: the lines of a waiting journal could not be shown: ' + (failure && failure.code));
    return null;
  }
}

/* $2 = the move-in's own source_ref prefix, $3 = true for the moved-in entries, false for the journals a person wrote; filtered BEFORE the limit, so 2,000 moved-in rows never push a person's journal out */
const FROM_MOVE_IN = "COALESCE(source_ref, '') LIKE $2";
/* an entry written by the business itself or one of its own people: the list says so where no journal action names a writer; $4 = their ids, read once per client, bound to that client (ownPeople) */
const BY_CLIENT = 'COALESCE(journal_entry.created_by = ANY($4::uuid[]), false)';
const NAMES_SQL = 'SELECT code, name FROM ledger_account WHERE entity_id = $1 AND code = ANY($2::text[])';
const POSTED_SQL = `SELECT entry_id, entry_no, posting_date, narration, total_minor, currency, ${BY_CLIENT} AS by_client FROM journal_entry WHERE entity_id = $1 AND event_type = 'manual' AND (${FROM_MOVE_IN}) = $3 ORDER BY posting_date DESC, entry_no DESC LIMIT ${PER_CLIENT + 1}`;
const COUNT_SQL = `SELECT COUNT(*) FILTER (WHERE NOT (${FROM_MOVE_IN})) AS posted, COUNT(*) FILTER (WHERE ${FROM_MOVE_IN}) AS moved_in FROM journal_entry WHERE entity_id = $1 AND event_type = 'manual'`;
const DRAFT_SQL = `SELECT draft_id, body, author_name, updated_at FROM books_journal_draft WHERE store = $1 AND grant_id = $2 AND ${require('./books-journal-draft').writtenBy(3)} ORDER BY updated_at DESC LIMIT ${PER_CLIENT}`;

/** the name on a step's stamp, or none */
const nameIn = (stamp) => (stamp && stamp.name) || null;

/** a posted manual entry as a list row; `view` = the approved action it came from, where there was one */
function postedRow(client, entry, view, state) {
  const named = view || {};
  return { client, state: state || 'posted', draft_id: null, body_hash: null, action_id: named.action_id || null, entry_id: entry.entry_id, journal_no: entry.entry_no, date: dayOf(entry.posting_date), narration: entry.narration || null, total_minor: amount(entry.total_minor), currency: entry.currency,
    author_name: nameIn(named.prepared), approver_name: nameIn(named.closed), return_reason: null, by_client: !view && entry.by_client === true };
}
/** what is typed on a draft, by the books' own line reader (dr_minor or a major dr alike), in minor units; null when a line cannot be read */
function typedLines(body, currency) {
  const toMinor = require('./books-money-ops').majorToMinor;
  try {
    const read = require('./books-manual').givenLines(body.lines || [], currency);
    return read.map((line) => ({ code: line.account, dr: toMinor(line.dr, currency), cr: toMinor(line.cr, currency), ...noted(line) })).filter((line) => line.code || line.dr || line.cr);
  } catch (failure) {
    require('./logger').warn('books-journal-list: the lines of a draft could not be read: ' + (failure && failure.code));
    return null;
  }
}

/** one line of a draft as the list shows it: a side per amount; an account typed with no amount yet stands with none */
function shownLines(line, names, currency) {
  const one = (side, minor) => ({ code: line.code, name: names.get(line.code) || null, side, amount_minor: minor, currency, ...noted(line) });
  const sides = [['dr', line.dr], ['cr', line.cr]].filter((pair) => pair[1]).map((pair) => one(pair[0], pair[1]));
  return sides.length ? sides : [one('dr', null)];
}

/** both totals of a draft, added by the books' one split, all in the client's money; no amount typed, no total and no currency */
function draftTotals(typed, currency) {
  if (!typed || !typed.some((line) => line.dr || line.cr)) return { total_minor: null, credit_minor: null, currency: null };
  const split = require('./books-money-ops').totalsByCurrency;
  const side = (key) => (split(typed, (line) => line[key], () => currency).by_currency[0] || { minor: 0 }).minor;
  return { total_minor: side('dr'), credit_minor: side('cr'), currency };
}

/** a draft as a list row: no number; its lines as typed and both totals */
function draftRow(client, draft, currency, names) {
  const typed = typedLines(draft.body, currency);
  const lines = typed && typed.length ? typed.flatMap((line) => shownLines(line, names, currency)) : null;
  return Object.assign({ client, state: 'draft', draft_id: draft.draft_id, body_hash: null, action_id: null, entry_id: null, journal_no: null, date: dayOf(draft.body.date), narration: draft.body.narration || null,
    lines, author_name: draft.author_name, approver_name: null, return_reason: null }, draftTotals(typed, currency));
}

/** the waiting and closed actions of one client, its waiting rows carrying their lines */
async function actionPart(handle, client, grant, ready) {
  const queue = require('./books-action-queue');
  const held = ready.actions ? await queue.queuePage(handle, client.entity_id, queue.queueAsked({ state: 'all', limit: PER_CLIENT }, {})) : { actions: [], total: 0 };
  const rows = actionRows(client, grant, held.actions, ready.callerId).filter((row) => !blind(grant) || row.mine);
  const bodies = new Map(held.actions.map((view) => [view.action_id, view.body]));
  for (const row of rows.filter((one) => one.state === 'waiting')) row.lines = await linesOf(handle, client.entity_id, bodies.get(row.action_id) || {}, row.total_minor, row.currency);
  return { rows, held };
}

const NONE_POSTED = { rows: [], posted: 0, movedIn: 0 };

/** the posted entries of one client and how many there are; nothing at all for a reader without cost sight */
async function postedPart(handle, grant, ready, people) {
  if (blind(grant)) return NONE_POSTED;
  const store = grant.grantor_entity, moved = require('./move-in-ledger').MOVED_IN_PREFIX + '%';
  const rows = (await handle.query(POSTED_SQL, [store, moved, ready.movedIn, people])).rows;
  const counted = (await handle.query(COUNT_SQL, [store, moved])).rows[0] || {};
  return { rows, posted: Number(counted.posted) || 0, movedIn: Number(counted.moved_in) || 0 };
}

/** the drafts this reader may see: the grant's, or only their own where they have no cost sight (nobody named = none) */
async function draftsOf(handle, grant, ready) {
  if (!ready.drafts || (blind(grant) && !ready.callerId)) return [];
  return (await handle.query(DRAFT_SQL, [grant.grantor_entity, grant.grant_id, blind(grant) ? String(ready.callerId) : null])).rows;
}

/** the drafts as rows, in the money the client's books are kept in, their accounts named (both read only when there is a draft) */
async function draftRows(handle, client, drafts) {
  if (!drafts.length) return [];
  const books = require('./books');
  const currency = books.curOf(await books.settingOf(handle, client.entity_id));
  const codes = drafts.flatMap((draft) => (draft.body.lines || []).map((line) => String(line.account || line.code || '')));
  const named = await handle.query(NAMES_SQL, [client.entity_id, codes]);
  const names = new Map(named.rows.map((row) => [String(row.code), row.name]));
  return drafts.map((draft) => draftRow(client, draft, currency, names));
}

/** the ids of the business and its own people, read bound to the business (queryAs: the row rule is the database's) */
async function ownPeople(store) {
  const found = await require('./bound-read').boundRead(require('../db').query, store, 'SELECT identity_id FROM identities WHERE identity_id = $1 OR parent_entity_id = $1', [store]);
  return found.rows.map((row) => row.identity_id);
}

/** one client's journals, read in the client's own scope */
async function ofClient(grant, ready) {
  const store = grant.grantor_entity;
  const client = { entity_id: store, name: grant.grantor_name || null };
  const people = blind(grant) ? [] : await ownPeople(store);
  return withEntity(store, async (handle) => {
    const { rows, held } = await actionPart(handle, client, grant, ready);
    const posted = await postedPart(handle, grant, ready, people);
    const approved = new Map(held.actions.filter((view) => view.entry_id).map((view) => [String(view.entry_id), view]));
    const drafts = await draftsOf(handle, grant, ready);
    rows.push(...posted.rows.slice(0, PER_CLIENT).map((entry) => postedRow(client, entry, approved.get(String(entry.entry_id)), ready.movedIn ? 'moved_in' : 'posted')), ...await draftRows(handle, client, drafts));
    return { rows, cut: held.total > PER_CLIENT || posted.rows.length > PER_CLIENT, posted: posted.posted, movedIn: posted.movedIn };
  });
}

/** every readable client's rows, a few clients at a time; a client whose read fails is counted, never answered with its error */
async function readAll(grants, ready) {
  const all = { rows: [], unreadable: 0, clientsCut: 0, posted: 0, movedIn: 0 };
  for (let from = 0; from < grants.length; from += AT_ONCE) {
    const slice = await Promise.allSettled(grants.slice(from, from + AT_ONCE).map((grant) => ofClient(grant, ready)));
    for (const one of slice) {
      if (one.status !== 'fulfilled') { all.unreadable += 1; require('./logger').warn('books-journal-list: a client could not be read: ' + (one.reason && one.reason.code)); continue; }
      all.rows.push(...one.value.rows);
      all.clientsCut += one.value.cut ? 1 : 0;
      all.posted += one.value.posted;
      all.movedIn += one.value.movedIn;
    }
  }
  return all;
}

/** what waits for a person first; then newest date, client, number */
const inOrder = (left, right) => RANK[left.state] - RANK[right.state] || right.date.localeCompare(left.date) || String(left.client.name).localeCompare(String(right.client.name)) || String(right.journal_no).localeCompare(String(left.journal_no));

/** one number per state for the tabs; posted and moved in are counted in the database (the rows read are only the newest) */
function countsOf(all) {
  const counts = Object.fromEntries(STATES.map((state) => [state, all.rows.filter((row) => row.state === state).length]));
  return Object.assign(counts, { posted: all.posted, moved_in: all.movedIn });
}

/**
 * listJournals(firm, opts, query) · opts = the client list's own reader options ({ roles, actor, sees_costs, owner, manager }) · query = { state, page, limit }.
 * A client whose read fails is COUNTED (`unreadable`); a reader without cost sight of a client sees only what they wrote there.
 */
async function listJournals(firm, opts, query) {
  const baseline = require('./books-baseline');
  const present = await schema.hasTables(['books_action_step', 'books_journal_draft', baseline.TABLE]);
  const live = await require('./books-practice').readLiveClients(firm, Object.assign({ uncapped: true }, opts), opts.roles, present[baseline.TABLE]);
  const heldBack = live.kept.filter(blind).length;
  const all = await readAll(live.kept, { actions: present.books_action_step, drafts: present.books_journal_draft, callerId: opts.actor, movedIn: query.state === 'moved_in' });
  const asked = STATES.includes(query.state) ? all.rows.filter((row) => row.state === query.state) : all.rows;
  asked.sort(inOrder);
  const limit = pageLimit.limitOf(query.limit, 25, 100);
  const page = pageLimit.pageOf(query.page);
  return { rows: asked.slice((page - 1) * limit, page * limit), total: asked.length, page, limit, has_more: page * limit < asked.length, clients: live.kept.length - heldBack, unreadable: all.unreadable, cut: all.clientsCut, waiting_for_me: all.rows.filter((row) => row.state === 'waiting' && !row.mine).length, counts: countsOf(all), held_back: heldBack };
}
module.exports = { on, listJournals, STATES };
