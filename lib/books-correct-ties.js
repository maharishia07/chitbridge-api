// @stage built
// @stage-note [BOOKS · CORRECT AN ENTRY] what an entry is tied to (a bank statement line, a document of the shop) is carried to the new entry or the correction is refused, never dropped
'use strict';
/**
 * lib/books-correct-ties.js — the ties of an entry being corrected
 * OWNER     cb-accounting
 * RISK      money (a bank line that opens again is posted a second time)
 * OWNS      MOVES_CODE · tiesOf · refuseBefore · refuseIfLineMoves · carryMatches
 * CALLED BY lib/books-correct.js
 * FLOW      the old entry ──▶ its statement line (own reference · claim · a match the person accepted) ──▶ the new entry must move the same money on the same day ──▶ the line is linked to the new entry by the writer that linked it
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const Books = require('./books');
const Store = require('./books-store');
const Source = require('./bank-source-ref');
const CashRoles = require('./cash-roles');
const isoDay = require('./books-engines').ymd;

const MOVES_CODE = 'ENTRY_BANK_LINE_CHANGES';
const WAY_OUT = ' Undo the line on the Bank page, then post it again. Nothing was changed.';
const refusal = (status, code, words) => Object.assign(new Error(words), { status, code, words });

/** the bank reference the entry itself or its payment keeps → 'bank:…' | null */
async function ownRefOf(handle, entity, original) {
  const paid = /^pay:/.test(String(original.source_ref || ''));
  const found = paid ? await handle.query('SELECT client_ref FROM books_payment WHERE entity_id = $1 AND payment_id::text = $2', [entity, original.source_ref.slice(4)]) : null;
  return Source.bankRefIn(original.source_ref, found && found.rows[0] && found.rows[0].client_ref);
}
/** the statement line claimed for the entry (b971), or null */
async function claimOf(handle, entity, entryId) {
  if (!(await require('./schema').hasTable('books_bank_line'))) return null;
  const found = await handle.query('SELECT bank_line FROM books_bank_line WHERE entity_id = $1 AND entry_id = $2 LIMIT 1', [entity, entryId]);
  return (found.rows[0] && found.rows[0].bank_line) || null;
}
const namesEntry = (mark, entryNo, entryId) => (mark.entry_ids || []).some((one) => [String(entryNo), String(entryId)].includes(String(one).split('#')[0]));
/** the matches a person accepted on the Bank page that name the entry and still stand */
async function matchesOf(handle, entity, original) {
  if (!(await require('./schema').hasTable('bank_rec_log'))) return [];
  const found = await handle.query(
    `WITH hit AS (SELECT DISTINCT line_key FROM bank_rec_log WHERE entity_id = $1 AND kind = 'mark' AND act = 'accept' AND EXISTS (SELECT 1 FROM unnest(entry_ids) x WHERE split_part(x, '#', 1) = ANY($2::text[])))
     SELECT m.seq, m.account_id, m.line_key, m.act, m.how, m.entry_ids, m.chit_ids, m.note, m.attach_ref, m.file_hash
       FROM bank_rec_log m JOIN hit ON hit.line_key = m.line_key WHERE m.entity_id = $1 AND m.kind = 'mark' AND m.act IN ('accept', 'undo') ORDER BY m.seq LIMIT 500`,
    [entity, [String(original.entry_no), String(original.entry_id)]]
  );
  return [...Source.liveAcceptsOf(found.rows).values()].filter((mark) => namesEntry(mark, original.entry_no, original.entry_id));
}

/** → { ownRef, claim, matches, tied } — read before the old entry is reversed (the reversal releases a claim) */
async function tiesOf(handle, entity, original) {
  const ownRef = await ownRefOf(handle, entity, original), claim = await claimOf(handle, entity, original.entry_id), matches = await matchesOf(handle, entity, original);
  return { ownRef, claim, matches, tied: !!(ownRef || claim || matches.length) };
}

/** refused before anything is written: a document's entry, a payment made from a bank line, a tax credit still waiting for its invoice */
async function refuseBefore(handle, entity, original, ties, settings, currency) {
  if (original.source_chit_id || /^chit:/.test(String(original.source_ref || ''))) throw Books.refuse('This entry was made from a document, and a correction would drop that link. Reverse it and make the document again. Nothing was changed.');
  if (ties.ownRef && /^pay:/.test(String(original.source_ref))) throw refusal(409, MOVES_CODE, 'This entry is a payment taken from a bank statement line, and a correction would leave the line open.' + WAY_OUT);
  const waiting = await require('./books-evidence').flaggedAmong(handle, entity, { pack: Books.packOf(settings), cur: currency }, [original.entry_id]);
  if (waiting.length) throw Books.refuse('The tax credit of this entry is waiting for the supplier\'s tax invoice, and a correction would claim it without one. Confirm you hold the invoice first, or reverse and post again. Nothing was changed.');
}

/** the money legs of an entry, as one comparable text: account, debit, credit */
function moneyLegs(chart, entry) {
  const money = new Set(chart.filter((item) => CashRoles.MONEY_ROLES.includes(item.role) || CashRoles.isBankLedger(chart, item)).map((item) => String(item.account_id)));
  return entry.lines.filter((line) => money.has(String(line.account_id))).map((line) => [line.account_id, Number(line.dr_minor), Number(line.cr_minor)].join('|')).sort().join(';');
}
/** a tied entry: the new one has the same bank ledger, side, amount and day, or nothing stands */
async function refuseIfLineMoves(handle, entity, original, next, ties) {
  if (!ties.tied) return;
  const chart = await Store.accounts(handle, entity);
  if (moneyLegs(chart, original) === moneyLegs(chart, next) && isoDay(original.posting_date) === isoDay(next.posting_date)) return;
  throw refusal(409, MOVES_CODE, 'This entry answers a bank statement line, and the new one changes the bank ledger, the side, the amount or the date.' + WAY_OUT);
}

/** '<old number>#<line>' → '<new number>#<the new entry's line on the same account>' */
function movedId(id, original, next) {
  const [name, lineNo] = String(id).split('#');
  if (![String(original.entry_no), String(original.entry_id)].includes(name)) return id;
  const old = original.lines.find((line) => String(line.line_no) === lineNo);
  const now = old && next.lines.find((line) => line.account_id === old.account_id && Number(line.dr_minor) === Number(old.dr_minor) && Number(line.cr_minor) === Number(old.cr_minor));
  return next.entry_no + (now ? '#' + now.line_no : '');
}
/** the accepted matches are accepted again on the new entry, by the one writer of a mark */
async function carryMatches(handle, entity, ties, original, next, by) {
  const Log = require('./bank-rec-log');
  for (const mark of ties.matches) {
    const given = { act: 'accept', key: mark.line_key, how: mark.how, ledger: mark.entry_ids.map((id) => movedId(id, original, next)), chits: mark.chit_ids || [], text: mark.note || undefined, ref: mark.attach_ref || undefined };
    await Log.appendMarks(handle, entity, { account_id: mark.account_id }, { file_hash: mark.file_hash, marks: [given] }, by, null);
  }
}

module.exports = { MOVES_CODE, tiesOf, refuseBefore, refuseIfLineMoves, carryMatches };
