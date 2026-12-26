'use strict';
/**
 * lib/books-period-again.js — A TAX PERIOD CLOSED AGAIN AFTER AN AMENDMENT (ACC-656, step 1).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      pendingAmendment · closeAgain · closeIfAmended · carryRow · replayRow (the newest record a close of a period carried).
 * CALLED BY lib/books-period.js (closeOne · carriedClose), which hands in its own close steps so there is ONE close calculation.
 * FLOW      a month opened "Tax close amended" after the newest record → the SAME close calculation on what is left in the ledgers → only the new set-off is posted under
 *           gstclose:<key>:again<n> (nothing to set off: a change-log row carries the figures) → the opened months lock again. The first entry is never reversed or edited.
 * CARD      14-accounting/README
 * ⭐ The input a later period's close has used is not used twice: the set-off takes at most the LOWEST input balance from the period's last day to now.
 * ⭐ A period that holds a surplus as tax paid in advance is refused in words (netting it needs an entry that is not built): our limit, not a rule of law.
 * Not yet read from the newest record (step 2): the lodged periods, the closed state of a year declared lodged.
 */
const books = require('./books');
const store = require('./books-store');
const { monthsCovered } = require('./books-period-lock');
const { joinWords } = require('./books-reason');

const MARK = { table: 'tax_close', field: 'closed_again' };
const AMENDED_LIKE = joinWords('open', 'Tax close amended') + '%';
const NOTHING_NEW = 'Already closed. Nothing new to set off.',
  CLOSED_AGAIN = 'Closed again. Nothing new to set off.';

/** a change-log row's carried figures; an unreadable row is said in the log and counts as none */
function readCarry(row) {
  try {
    return JSON.parse(row.new);
  } catch (error) {
    require('./logger').fellBack('a tax period closed again: its recorded figures could not be read', error, 'warn');
    return null;
  }
}

/** every close record of one period, oldest first: the first entry and each later one (entry or change-log row) → [{ n, at, entry_id, entry_no, carry }] */
async function records(handle, entity, base) {
  const ready = await store.taxColumnsReady();
  if (!ready.close) return [];
  const entries = await handle.query(
      `SELECT source_ref AS ref, entry_id, entry_no, created_at AS at, tax_close AS carry FROM journal_entry WHERE entity_id = $1 AND (source_ref = $2 OR starts_with(source_ref, $2 || ':'))`,
      [entity, base]
    ),
    marks = await handle.query(`SELECT row_id AS ref, at, new FROM books_change_log WHERE entity_id = $1 AND table_name = $2 AND field = $3 AND starts_with(row_id, $4)`, [entity, MARK.table, MARK.field, base + ':again']);
  const numberOf = (ref) => Number((/:again(\d+)/.exec(ref) || [0, 0])[1]);
  return entries.rows
    .concat(marks.rows.map((row) => ({ ref: row.ref, at: row.at, carry: readCarry(row) })))
    .map((row) => Object.assign(row, { n: numberOf(row.ref) }))
    .sort((first, second) => first.n - second.n || new Date(first.at) - new Date(second.at));
}

/** the newest record that carries figures, else null */
const newestOf = (list) => list.filter((item) => item.carry && item.carry.answer).pop() || null;

/** was a month of the period opened as an amendment after `at` — the one trigger for closing again */
async function openedSince(handle, entity, shop, span, at) {
  const months = await monthsCovered(handle, entity, shop, span),
    ids = months.map((month) => month.fiscal_year + '/' + month.period),
    found = await handle.query(`SELECT 1 FROM books_change_log WHERE entity_id = $1 AND table_name = 'fiscal_period' AND field = 'status' AND row_id = ANY($2::text[]) AND new LIKE $3 AND at > $4 LIMIT 1`, [entity, ids, AMENDED_LIKE, at]);
  return found.rows.length > 0;
}

/** → { list, newest } when this period has to be closed again, else null */
async function pendingAmendment(handle, entity, shop, span, base) {
  const list = await records(handle, entity, base),
    newest = newestOf(list),
    since = newest || list[0];
  return since && (await openedSince(handle, entity, shop, span, since.at)) ? { list, newest } : null;
}

/** when this period was last closed: its newest record's time (the first close's when it was never closed again); null when the close left no record */
async function lastClosedAt(handle, entity, base) {
  const list = await records(handle, entity, base),
    record = newestOf(list) || list[0];
  return record ? new Date(record.at).toISOString() : null;
}

/** what is held as tax paid in advance under this period's own entries, in minor units (0 = nothing) */
async function heldInAdvance(handle, entity, base, heads) {
  const roles = heads.map((item) => item.advance).filter(Boolean);
  if (!roles.length) return 0;
  const found = await handle.query(
    `SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS held FROM journal_entry x JOIN journal_line l ON l.entity_id = x.entity_id AND l.entry_id = x.entry_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
      WHERE x.entity_id = $1 AND (x.source_ref = $2 OR starts_with(x.source_ref, $2 || ':')) AND a.role = ANY($3::text[])`,
    [entity, base, roles]
  );
  return Number(found.rows[0].held);
}

/** { head: the lowest balance of the head's input ledger at the end of a LATER period that has a close } — what may still be set off without using what that close used; no later close = no cap */
async function lowestInput(handle, entity, heads, end) {
  const lowest = {};
  for (const item of heads) {
    const found = await handle.query(
      `SELECT MIN(COALESCE((SELECT SUM(l.dr_minor - l.cr_minor) FROM journal_entry x JOIN journal_line l ON l.entity_id = x.entity_id AND l.entry_id = x.entry_id
                 JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE x.entity_id = $1 AND a.role = $2 AND x.posting_date <= later.day), 0))::bigint AS smallest
         FROM (SELECT DISTINCT posting_date AS day FROM journal_entry WHERE entity_id = $1 AND starts_with(source_ref, 'gstclose:') AND posting_date > $3::date) later`,
      [entity, item.input, end]
    );
    const smallest = found.rows.length ? found.rows[0].smallest : null;
    if (smallest !== null && smallest !== undefined) lowest[item.head] = Math.max(0, Number(smallest));
  }
  return lowest;
}

/** what the whole period has set off: the earlier record's lines and this close's new ones */
const utilisedSoFar = (earlier, now) => (earlier || []).concat(now || []);

/** posts this close's new set-off and surplus, or records its figures on a change-log row when there is nothing to post */
async function writeAgain(handle, entity, by, parts, steps) {
  const { setOff, hasSurplus, narration, ref, carry } = parts,
    posted = setOff.utilised.length ? await steps.postOwn(handle, entity, Object.assign({}, setOff.event, { narration, source_ref: ref, tax_close: carry }), by, true, true) : { ok: true, nothing_to_set_off: true };
  if (!posted.ok) return posted;
  if (hasSurplus) await steps.holdSurplus(handle, entity, by, Object.assign({ posted, source_ref: ref }, parts));
  if (!setOff.utilised.length && !hasSurplus) await store.logChange(handle, entity, { by, table_name: MARK.table, row_id: ref, field: MARK.field, old: 'closed', new: JSON.stringify(carry) });
  return posted;
}

/**
 * closeAgain(handle, entity, shop, pack, span, by, pending, steps) → the close answer for a period opened as an amendment.
 * `steps` = books-period's own { headsOf, closeFigures, surplusOf, holdSurplus, postOwn, closeCarryOf, recordClaims, lockCovered, refuse, lockHeads }.
 */
async function closeAgain(handle, entity, shop, pack, span, by, pending, steps) {
  const currency = books.curOf(shop),
    base = 'gstclose:' + span.key,
    heads = steps.headsOf(pack);
  const held = await heldInAdvance(handle, entity, base, heads);
  if (held > 0)
    throw steps.refuse(
      span.label + ' holds ' + require('./money-words').moneyWords(held, currency) + ' paid in advance, so it cannot be closed a second time here yet. Lock the month again at Period end, then ask your tax agent whether to revise this return or correct it on your next one.'
    );
  const turn = Math.max(0, ...pending.list.map((item) => item.n)) + 1,
    ref = base + ':again' + turn,
    narration = ((pack.messages || {}).setOffNarration || 'Tax set-off') + ' ' + span.label;
  if (!pending.newest) throw steps.refuse('This period was closed before its figures were carried, so it cannot be closed a second time here. Ask your tax agent how to correct the return.');
  const { named, setOff, out, position } = await steps.closeFigures(handle, entity, shop, pack, span, { closed: true, inputCap: await lowestInput(handle, entity, heads, span.end) });
  if (!named.ok) throw steps.refuse('The payments for ' + span.label + ' could not be read, so it was not closed again and nothing was changed. Try again.'); /* a second close can wait: it never shows the whole figure as owed */
  const { surplus, hasSurplus } = steps.surplusOf(pack, out, named, currency),
    carry = steps.closeCarryOf(currency, pack, named, Object.assign({}, out, { utilised: utilisedSoFar(pending.newest.carry.answer.utilised, out.utilised) }));
  const posted = await writeAgain(handle, entity, by, { setOff, hasSurplus, narration, ref, carry, span, out, surplus, named, currency }, steps);
  if (!posted.ok) return Object.assign(out, posted);
  await steps.recordClaims(handle, entity, by, base, span.key, position);
  const answer = Object.assign(out, { utilised: carry.answer.utilised }, posted, { locked: await steps.lockCovered(handle, entity, shop, span, by) });
  return posted.entry_id ? answer : Object.assign(answer, { closed_note: CLOSED_AGAIN });
}

/** the close of a period that was opened as an amendment since its newest record, else null (the first close and the double tap go on as before) */
async function closeIfAmended(handle, entity, shop, span, by, steps) {
  await steps.lockHeads(handle, entity, steps.headsOf(books.packOf(shop, span.start)).map((item) => item.head)); /* ACC-275: the key a tax payment and a close take, held BEFORE what is pending is read (two presses) */
  const pending = await pendingAmendment(handle, entity, shop, span, 'gstclose:' + span.key);
  return pending ? closeAgain(handle, entity, shop, books.packOf(shop, span.start), span, by, pending, steps) : null;
}

/** the carried figures a replay reads: the newest record's, with the note a period closed again answers with; null when the period was never closed again */
async function replayRow(handle, entity, base) {
  const list = await records(handle, entity, base),
    newest = newestOf(list);
  if (!newest || !newest.n) return null;
  const first = list[0];
  return { entry_id: newest.entry_id || first.entry_id, entry_no: newest.entry_no || first.entry_no, tax_close: newest.carry, words: { closed_note: NOTHING_NEW } };
}

/** what carriedClose reads: the newest record of a period closed again, else the row of the entry it was closed with */
async function carryRow(handle, entity, base, seen, ready) {
  return (await replayRow(handle, entity, base)) || store.taxCloseOf(handle, entity, seen.source_ref || base, ready.close);
}

module.exports = { lastClosedAt, pendingAmendment, closeAgain, closeIfAmended, replayRow, carryRow };
