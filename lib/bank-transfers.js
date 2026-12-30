/**
 * lib/bank-transfers.js — requirement 5 step 1: moves between the shop's own bank accounts, read and accepted.
 * OWNS      list(handle, entity, from, to, currency) → the moves in the books with the sides a statement has shown · accept(req, body, deps) → { done, held, refused }
 * FLOW      accept: one pair = ONE contra and ONE transaction: the money-out line posts it (lib/books-manual), the money-in line claims its side inside the same transaction.
 *           The "already in the books?" question is lib/own-transfer's: a pair the books may hold is answered back with the entries, and the person says same_entry or another_than.
 * ⭐ THE PAGE SENDS LINE FACTS AND A PERSON'S YES. Nothing is posted that was not ticked. CHECKED HERE: both accounts are this shop's bank ledgers in the book's money, real days, whole amounts that agree, a line not used before,
 *    the month not locked (the writer). The line's key, day and amount come from the page: the server keeps statement files, not lines.
 * ⭐ THE OWNER'S OK HOLDS IT as it holds POST /events (lib/books-approval.heldHere): a pair that would post is prepared for the owner, nothing is posted and the line of the money arriving is not claimed yet (the page finds it again
 *    and asks "same transfer"). A pair that claims a standing entry posts nothing, so nothing is held.
 * ⭐ ONE SIDE ONLY WAITS: a pair without both lines is refused unless it claims an entry already there (same_entry).
 * ⭐ A FEE is taken only as the figure the person ticked (fee_minor = left less arrived). A MONTH SIGNED OFF for either account takes no new move (signedFault); claiming a standing entry posts nothing and is not asked.
 * CALLED BY routes/books-bank-transfers.js.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-accounting
 * RISK      money (a second entry for one movement of money)
 */
'use strict';
const { isBankLedger, isAskedForStatement } = require('./cash-roles');
const { refuse } = require('./bank-rec-log');
const { withEntity } = require('../db');

const MOST_PAIRS = 100;
const MOST_MOVES = 500;
const LINE_REF = /^bank:[0-9a-f]{24}-\d{1,4}$/;

/* one set-based read: the own banks' lines of the days asked, then the other leg of the same entry (cb-db, 28 Dec 2026) */
const MOVES_SQL = `SELECT j.entry_id::text AS entry_id, j.entry_no, j.posting_date::text AS posting_date, f.cr_minor::text AS out_minor, t.dr_minor::text AS in_minor,
    a.code AS from_code, a.name AS from_name, c.code AS to_code, c.name AS to_name, f.account_id::text AS from_id, t.account_id::text AS to_id
  FROM journal_entry j
  JOIN journal_line f ON f.entity_id = j.entity_id AND f.entry_id = j.entry_id AND f.cr_minor > 0
  JOIN journal_line t ON t.entity_id = j.entity_id AND t.entry_id = j.entry_id AND t.dr_minor > 0 AND t.account_id <> f.account_id
  JOIN ledger_account a ON a.entity_id = f.entity_id AND a.account_id = f.account_id
  JOIN ledger_account c ON c.entity_id = t.entity_id AND c.account_id = t.account_id
  WHERE j.entity_id = $1 AND j.posting_date BETWEEN $2::date AND $3::date AND f.account_id = ANY($4::uuid[]) AND t.account_id = ANY($4::uuid[])
    AND j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
  ORDER BY j.posting_date, j.entry_no LIMIT ${MOST_MOVES + 1}`;

const SEEN_SQL = 'SELECT entry_id::text AS entry_id, account_id::text AS account_id FROM books_bank_line WHERE entity_id = $1 AND entry_id = ANY($2::uuid[]) AND account_id IS NOT NULL';

/** which sides a statement line stands on, as "entry account" keys; empty before b988 */
async function seenSides(handle, entity, ids) {
  if (!ids.length || !(await require('./schema').hasColumn('books_bank_line', 'account_id'))) return new Set();
  return new Set((await handle.query(SEEN_SQL, [entity, ids])).rows.map((row) => row.entry_id + ' ' + row.account_id));
}
/** matched: both statements show it · other_side_not_seen: one does · no_statement_line: typed by hand */
const stateOf = (out, into) => (out && into ? 'matched' : out || into ? 'other_side_not_seen' : 'no_statement_line');

/** one move as the answer lists it, with the sides a statement has shown */
function moveOf(row, seen, currency) {
  const out = seen.has(row.entry_id + ' ' + row.from_id), into = seen.has(row.entry_id + ' ' + row.to_id);
  return {
    entry_id: row.entry_id, entry_no: row.entry_no, posting_date: row.posting_date, amount_minor: Number(row.out_minor), arrived_minor: Number(row.in_minor), currency,
    from: row.from_code, from_name: row.from_name, to: row.to_code, to_name: row.to_name, out_seen: out, in_seen: into, state: stateOf(out, into)
  };
}

const isDay = (value) => require('./books-period').isCalendarDay(String(value)); /* a real day: 2026-02-31 and month 13 are not */

/** the accounts of this list a statement has been kept or signed for, as ids: what cash-roles.isAskedForStatement asks of a card or UPI clearing account. Before the statement box exists nothing is held */
async function heldAccounts(handle, entity, ids) {
  const files = require('./bank-statement-file');
  if (!ids.length || !(await files.ready())) return new Set();
  const found = await handle.query(`SELECT a.account_id::text AS account_id FROM ledger_account a WHERE a.entity_id = $1 AND a.account_id = ANY($2::uuid[]) AND ${files.statementHeldSql('a', '$1', await require('./bank-rec-log').ready())}`, [entity, ids]);
  return new Set(found.rows.map((row) => row.account_id));
}

/** GET /bank/transfers?from&to → { accounts, moves, more } */
async function list(handle, entity, from, to, currency) {
  if (!isDay(from) || !isDay(to) || String(from) > String(to)) throw refuse('Say the days: from and to, two real days as YYYY-MM-DD.', 'INVALID_INPUT', 422);
  const chart = await require('./books-store').accounts(handle, entity);
  const banks = chart.filter((one) => !one.is_group && isBankLedger(chart, one));
  const rows = banks.length > 1 ? (await handle.query(MOVES_SQL, [entity, from, to, banks.map((one) => one.account_id)])).rows : [];
  const seen = await seenSides(handle, entity, rows.slice(0, MOST_MOVES).map((row) => row.entry_id));
  const held = await heldAccounts(handle, entity, banks.map((one) => one.account_id));
  return { accounts: banks.map((one) => ({ code: one.code, name: one.name, statement_asked: isAskedForStatement(chart, one, held.has(String(one.account_id))) })), moves: rows.slice(0, MOST_MOVES).map((row) => moveOf(row, seen, currency)), more: rows.length > MOST_MOVES };
}

const hasOnly = (given, names) => !!given && typeof given === 'object' && !Array.isArray(given) && Object.keys(given).every((name) => names.includes(name));
const isAmount = (value) => Number.isSafeInteger(value) && require('./books-money-ops').signMinor(value) === 1;
const isLine = (line) => line === undefined || (hasOnly(line, ['ref', 'date', 'amount_minor']) && LINE_REF.test(String(line.ref)) && isDay(line.date) && isAmount(line.amount_minor));
const isTwoAccounts = (pair) => typeof pair.from === 'string' && typeof pair.to === 'string' && pair.from !== pair.to;
const isPair = (pair) => hasOnly(pair, ['from', 'to', 'out', 'in', 'same_entry', 'another_than', 'fee_minor']) && isTwoAccounts(pair) && !!(pair.out || pair.in) && isLine(pair.out) && isLine(pair.in) && (pair.fee_minor === undefined || isAmount(pair.fee_minor));
const isPairList = (pairs) => Array.isArray(pairs) && pairs.length > 0 && pairs.length <= MOST_PAIRS && pairs.every(isPair);

/** the body, checked: { currency, pairs } and nothing else */
function askOf(body) {
  if (!(hasOnly(body, ['currency', 'pairs']) && /^[A-Z]{3}$/.test(String(body.currency)) && isPairList(body.pairs))) {
    throw refuse('Send { currency, pairs: [{ from, to, out: { ref, date, amount_minor }, in: { ref, date, amount_minor }, same_entry, another_than, fee_minor }] }.', 'UNKNOWN_FIELD');
  }
  return body;
}

const DAY_MS = 86400000;
const daysFrom = (first, second) => Math.round((Date.parse(second + 'T00:00:00Z') - Date.parse(first + 'T00:00:00Z')) / DAY_MS);

/** the two amounts agree, or less arrived by exactly the bank's fee the person ticked (fee_minor, said in figures: never worked out here unasked) */
const amountsAgree = (pair, currency) => (pair.fee_minor === undefined ? pair.out.amount_minor === pair.in.amount_minor : !pair.same_entry && require('./books-money-ops').diffMinor(pair.out.amount_minor, pair.in.amount_minor, currency) === pair.fee_minor);
/** why two lines are not the two sides of one move, or null: amounts that agree, arriving on the day it left or up to 14 days after */
function pairFault(pair, currency) {
  const { out, in: into } = pair;
  if (!out || !into) return pair.same_entry ? null : 'The other side is not seen yet: both statement lines are needed. Nothing was posted for this pair.';
  const most = require('./own-transfer').WINDOW_DAYS, gap = daysFrom(out.date, into.date);
  if (out.ref === into.ref) return 'One line cannot be both sides.';
  if (gap < 0 || gap > most) return 'The money arrives on the day it left or up to ' + most + ' days after.';
  return amountsAgree(pair, currency) ? null : 'The two amounts differ, and the difference is not the bank fee stated. Nothing was posted for this pair.';
}

const notTaken = (message, code) => Object.assign(new Error(message), { code: code || 'BOOKS_REFUSED', refused: true });

/** the other line takes its side of the entry just written, inside the same transaction: a line already used undoes the whole pair */
async function claimIn(handle, entity, pair, entryId) {
  const side = await require('./own-transfer').sideFor(handle, entity, entryId, pair.to);
  const held = await require('./bank-line-claim').claim(handle, entity, pair.in.ref, { entry_id: entryId }, {}, side || undefined);
  if (held) throw notTaken('The statement line of the money arriving is already used by another entry. Nothing was posted for this pair.', 'BANK_LINE_TAKEN');
}

/** the contra's body from one statement line; the entry is dated the day the money left */
function contraOf(pair, line, account, currency) {
  const left = pair.out || line;
  const body = { kind: 'contra', date: left.date, amount_minor: left.amount_minor, from: pair.from, to: pair.to, client_ref: line.ref, line_account: account, narration: 'Between my accounts' };
  if (pair.fee_minor !== undefined) Object.assign(body, { amount_minor: pair.in.amount_minor, fee: require('./books-period').toRupees(pair.fee_minor, currency) }); /* one entry: what arrived, the fee to bank charges, all of it out */
  if (pair.in && pair.in.date !== left.date) body.arrived_on = pair.in.date;
  if (pair.same_entry) body.same_entry = pair.same_entry;
  if (pair.another_than) body.another_than = pair.another_than;
  return body;
}

/** "same transfer": each line sent claims its own side of the standing entry, nothing is posted. Both claims are ONE transaction: a refusal leaves neither line claimed */
async function takeBoth(req, pair, deps) {
  const entity = deps.ctx(req), manual = require('./books-manual'), builts = [];
  for (const [line, account] of [[pair.out, pair.from], [pair.in, pair.to]]) {
    if (line) builts.push(await manual.eventOf(entity, req.books, contraOf(pair, line, account, deps.curOf(req)), deps.byOf(req)));
  }
  return require('./own-transfer').takeSame(entity, ...builts);
}

/** a month a bank statement of either account is signed off for takes no new move, as a bank rule waits on it; its own code, never the preview's warning. Claiming a standing entry posts nothing and is not asked */
async function signedFault(entity, chart, pair) {
  if (pair.same_entry) return null;
  const log = require('./bank-rec-log'), idOf = (code) => chart.find((one) => one.code === code).account_id;
  const asked = [[pair.from, pair.out.date], [pair.to, pair.out.date], [pair.to, pair.in.date]];
  const over = await withEntity(entity, async (handle) => {
    for (const [code, day] of asked) if ((await log.signedOver(handle, entity, [idOf(code)], day)).length) return true;
    return false;
  });
  return over ? 'That month is signed off at the bank. Re-open the sign-off first; nothing was posted.' : null;
}

/** a move held for the owner is asked about the sign-off again when it is accepted (lib/books-held-post): the month may have been signed while it waited */
async function refuseSignedMove(entity, body) {
  const chart = await withEntity(entity, (handle) => require('./books-store').accounts(handle, entity));
  const pair = { same_entry: body.same_entry, from: body.from, to: body.to, out: { date: body.date }, in: { date: body.arrived_on || body.date } };
  if (![body.from, body.to].every((code) => chart.some((one) => one.code === code))) return; /* named by a mode word, not a ledger: no statement is kept for it */
  const signed = await signedFault(entity, chart, pair);
  if (signed) throw notTaken(signed, 'BANK_MONTH_CLOSED_TO_MOVES');
}

/** both sides must be this shop's bank ledgers, kept in the book's money (the ACCOUNTS' money, not the page's word) */
function bankFault(chart, pair, currency) {
  const sides = [pair.from, pair.to].map((code) => chart.find((one) => one.code === code));
  if (!sides.every((one) => one && !one.is_group && isBankLedger(chart, one))) return 'Both accounts must be bank accounts of this business. Cash and other accounts are not moved from here. Nothing was posted for this pair.';
  return sides.every((one) => (one.currency || currency) === currency) ? null : 'One of these accounts is kept in another money. Nothing was posted for this pair.';
}

async function postBoth(req, pair, deps) {
  const entity = deps.ctx(req);
  const door = { after: async (handle, written) => { if (written && written.entry_id && !written.duplicate) await claimIn(handle, entity, pair, written.entry_id); } };
  return require('./books-manual').post(entity, req.books, contraOf(pair, pair.out, pair.from, deps.curOf(req)), deps.byOf(req), door);
}

/** what a refusal of one pair says; anything that is not the books saying no is thrown on */
function refusedOf(index, failure) {
  const taken = failure.code === '23505';
  if (!(taken || failure.refused || failure.words || failure.code === 'BOOKS_REFUSED' || failure.code === 'BOOKS_BAD_REQUEST')) throw failure;
  const out = { index, code: taken ? 'BANK_LINE_TAKEN' : failure.code || 'BOOKS_REFUSED', why: taken ? 'One of these lines was used a moment ago. Nothing was posted for this pair.' : failure.message };
  if (failure.existing) out.existing = failure.existing;
  return out;
}

/** a pair that would post, in a shop whose owner approves this person's entries: prepared for the owner, exactly as POST /events does */
async function heldFor(req, pair, deps) {
  const approval = require('./books-approval'), entity = deps.ctx(req);
  if (pair.same_entry || !(await approval.heldHere(req, entity, 'event', {}))) return null;
  const move = contraOf(pair, pair.out, pair.from, deps.curOf(req));
  const sent = await require('./books-action').sentBackOf(entity, 'event', move, req.books);
  if (sent) throw notTaken('The owner sent this move back: ' + sent.reason + '. Nothing was posted.', 'ACTION_CLOSED');
  try {
    return await approval.prepareHeld(entity, req, 'event', move, req.books);
  } catch (failure) {
    if (failure.code === 'ACTION_REF_OPEN' && failure.action_id) return { action_id: failure.action_id, duplicate: true }; /* pressed again: the same wait, never a second one */
    throw failure;
  }
}

/** the books' own no, in its words, or the answer as it came */
function mustBeTaken(out) {
  if (!out || !out.ok) throw notTaken((out && (out.detail || out.message)) || 'The books did not take it.', out && out.code);
  return out;
}

async function onePair(req, pair, deps, chart) {
  const fault = pairFault(pair, deps.curOf(req)) || bankFault(chart, pair, deps.curOf(req));
  if (fault) throw notTaken(fault);
  const signed = await signedFault(deps.ctx(req), chart, pair);
  if (signed) throw notTaken(signed, 'BANK_MONTH_CLOSED_TO_MOVES');
  const waits = await heldFor(req, pair, deps);
  if (waits) return { waits };
  const out = pair.same_entry ? await takeBoth(req, pair, deps) : await postBoth(req, pair, deps);
  return mustBeTaken(out);
}

/** POST /bank/transfers/accept → { done: [{ index, entry_id, entry_no, duplicate }], held: [{ index, action_id, duplicate }], refused: [{ index, code, why, existing? }] }; pair after pair; a pair that posts is whole or not at all */
async function accept(req, body, deps) {
  const asked = askOf(body);
  if (asked.currency !== deps.curOf(req)) throw refuse('A move between accounts is recorded in the money of the books only. Nothing was posted.');
  const chart = await withEntity(deps.ctx(req), (handle) => require('./books-store').accounts(handle, deps.ctx(req)));
  const done = [], held = [], refused = [];
  for (const [index, pair] of asked.pairs.entries()) {
    try {
      const out = await onePair(req, pair, deps, chart);
      if (out.waits) held.push({ index, action_id: out.waits.action_id, duplicate: !!out.waits.duplicate });
      else done.push({ index, entry_id: out.entry_id, entry_no: out.entry_no, duplicate: !!out.duplicate });
    } catch (failure) {
      refused.push(refusedOf(index, failure));
    }
  }
  return { done, held, refused };
}

module.exports = { refuseSignedMove, list, accept, askOf, pairFault };
