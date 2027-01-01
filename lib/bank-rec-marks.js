'use strict';
// CALLED BY lib/bank-rec-log.js appendMarks
// @stage-note [BOOKS · BNK-new-4] The repeat-mark check, split out of bank-rec-log.js; no figure, no rule, no write.
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-marks.js - BNK-new-4 (14 Dec 2026): a mark sent again right after itself is not a second row (split out of lib/bank-rec-log.js to keep it under its size limit). It reads; the write is lib/bank-rec-log.js insertMarks.
 * OWNER     cb-finance
 * OWNS      markOf (one mark as it came, checked, as the row's columns; moved here from bank-rec-log.js, 1 Jan 2027) - sameMark (two marks carry the same fields) - newestMarks (the newest mark of each line key, one bounded read) - marksToWrite (which marks of a body are new); the INSERT stays in lib/bank-rec-log.js (insertMarks), where the handler's own file shows the write
 * CALLED BY lib/bank-rec-log.js appendMarks; the log passes in its own column list, so nothing here knows the table's shape beyond the mark rows.
 * FLOW      appendMarks (bank-rec-log) ──▶ marksToWrite (newestMarks: one read; sameMark: equal to the line's newest mark?) ──▶ the new marks back to appendMarks, which writes them (insertMarks, in bank-rec-log)
 * RISK      money (the bank record; no figure is computed here)
 */
const Reopen = require('./bank-rec-reopen'),
  { refuse } = require('./bank-rec-signoff');

const ACTS = ['accept', 'undo', 'note', 'attach'];
const MARK_KEYS = ['act', 'key', 'how', 'chits', 'ledger', 'text', 'ref', 'bank_line'];
const MAX_IDS = 50;
const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
function ids(list, what) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || !item || item.length > 80) || list.length > MAX_IDS)
    throw refuse(what + ' must be a list of at most ' + MAX_IDS + ' ids.');
  return list;
}
const fileHash = (value) => {
  const hash = text(value, 129);
  if (hash.length > 128) throw refuse('The file hash is too long.');
  return hash || null;
};

/** the note or attached-file reference a mark carries (the other acts carry neither) */
function wordsOf(given) {
  if (given.act === 'note') {
    const note = text(given.text, 501);
    if (!note || note.length > 500) throw refuse('A note is 1 to 500 characters.');
    return { note, attach_ref: null };
  }
  if (given.act === 'attach') {
    const attachRef = text(given.ref, 201);
    if (!attachRef || attachRef.length > 200) throw refuse('An attached file needs its reference (1 to 200 characters), not its name.');
    return { note: null, attach_ref: attachRef };
  }
  return { note: null, attach_ref: null };
}
/** a mark that is an object of known keys with a known act, or the sentence it is refused with */
function checkedMark(given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw refuse('A mark is an object: { act, key, … }.');
  const unknown = Object.keys(given).filter((name) => !MARK_KEYS.includes(name));
  if (unknown.length) throw refuse('A mark does not take ' + unknown.join(', ') + ' (who and when are set by the server).', 'UNKNOWN_FIELD');
  if (!ACTS.includes(given.act)) throw refuse('A mark is one of: ' + ACTS.join(', ') + '.');
  return given;
}
/** the line key and the "how" of a mark, each within its length */
function lineOf(given) {
  const key = text(given.key, 201);
  if (!key || key.length > 200 || Reopen.isReopenKey(key)) throw refuse(Reopen.isReopenKey(key) ? 'That key is reserved for re-opening a sign-off.' : 'Which statement line? A key of 1 to 200 characters.', Reopen.isReopenKey(key) ? 'RESERVED_KEY' : undefined);
  const method = text(given.how, 41) || null;
  if (method && method.length > 40) throw refuse('How is at most 40 characters.');
  return { key, how: method };
}
/** one mark as the engine's step takes it → the row's columns, or the sentence it is refused with */
function markOf(given) {
  const mark = checkedMark(given);
  return Object.assign({ act: mark.act, entry_ids: ids(mark.ledger, 'ledger'), chit_ids: ids(mark.chits, 'chits'), bank_line: require('./bank-line-accept').bankLineOfMark(mark) }, lineOf(mark), wordsOf(mark));
}

/** the same mark again: every field a mark carries is equal (a retry after a failed send, or the same mark twice in one body) */
const sameMark = (left, right) => ['act', 'how', 'note', 'attach_ref', 'file_hash'].every((name) => (left[name] || null) === (right[name] || null)) && JSON.stringify(left.entry_ids || []) === JSON.stringify(right.entry_ids || []) && JSON.stringify(left.chit_ids || []) === JSON.stringify(right.chit_ids || []);
/** the newest mark of each given line key of this account → Map(line key → row), one bounded read */
async function newestMarks(db, e, account, keys, COLS) {
  const found = await db.query(`SELECT DISTINCT ON (line_key) ${COLS} FROM bank_rec_log WHERE entity_id = $1 AND account_id = $2 AND kind = 'mark' AND ${Reopen.NOT_A_REOPEN} AND line_key = ANY($3::text[]) ORDER BY line_key, seq DESC`, [e, account.account_id, keys]);
  return new Map(found.rows.map((row) => [row.line_key, row]));
}
/**
 * BNK-new-4 (14 Dec 2026): a mark sent again right after itself (the page retries a failed send) is NOT a second row. Each mark is compared with the newest mark of its line (a row already kept, or the one just before it in this body);
 * an equal one answers that row and writes nothing, so the log and the accepted links never change. A DIFFERENT mark on the line (accept, undo, a new accept) is a new row as before.
 * Limit: two identical requests that arrive at the same instant both read "nothing yet" and may write two equal rows; the newest-wins rule gives the same answer, and only a unique index (a migration) would close it.
 * → { fresh: the marks to write, plan: per mark in the body's order, either a kept row or the index into fresh }
 */
async function marksToWrite(db, e, account, marks, hash, COLS) {
  const last = await newestMarks(db, e, account, marks.map((mark) => mark.key), COLS),
    fresh = [],
    plan = marks.map((mark) => {
      const before = last.get(mark.key);
      if (before && sameMark(before, Object.assign({}, mark, { file_hash: hash }))) return before.fresh ? { at: before.at } : { row: before };
      fresh.push(mark);
      last.set(mark.key, Object.assign({}, mark, { file_hash: hash, fresh: true, at: fresh.length - 1 }));
      return { at: fresh.length - 1 };
    });
  return { fresh, plan };
}

module.exports = { text, fileHash, markOf, sameMark, newestMarks, marksToWrite };
