'use strict';
// CALLED BY lib/bank-rec-log.js appendMarks
// @stage-note [BOOKS · BNK-new-4] The repeat-mark check and the marks INSERT, split out of bank-rec-log.js; no figure, no rule.
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-marks.js - BNK-new-4 (14 Dec 2026): a mark sent again right after itself is not a second row (split out of lib/bank-rec-log.js to keep it under its size limit).
 * OWNER     cb-finance
 * OWNS      sameMark (two marks carry the same fields) - newestMarks (the newest mark of each line key, one bounded read) - marksToWrite (which marks of a body are new)
 * CALLED BY lib/bank-rec-log.js appendMarks; the log passes in its own column list, so nothing here knows the table's shape beyond the mark rows.
 * FLOW      appendMarks (bank-rec-log) ──▶ marksToWrite (newestMarks: one read; sameMark: equal to the line's newest mark?) ──▶ insertMarks (one INSERT of the new marks only) ──▶ rows back to appendMarks
 * RISK      money (the bank record; no figure is computed here)
 */
const Reopen = require('./bank-rec-reopen');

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

/** write the new marks in ONE INSERT (the server stamps who: `by`, and the adviser's `stamp` when b871 is on) → the written rows; none when nothing is new */
async function insertMarks(db, e, account, marks, hash, by, stamp, COLS) {
  const args = [],
    values = marks.map((mark) => {
      const first = args.length;
      args.push(e, account.account_id, 'mark', mark.key, mark.act, mark.how, mark.entry_ids, mark.chit_ids, mark.note, mark.attach_ref, hash, by || null);
      if (stamp.on) args.push(stamp.grant_id, stamp.name, stamp.firm);
      return '(' + Array.from({ length: stamp.on ? 15 : 12 }, (_, offset) => '$' + (first + offset + 1)).join(',') + ')';
    });
  return marks.length ? (await db.query(
    `INSERT INTO bank_rec_log (entity_id, account_id, kind, line_key, act, how, entry_ids, chit_ids, note, attach_ref, file_hash, made_by${stamp.on ? ', grant_id, by_name, by_firm' : ''}) VALUES ${values.join(',')} RETURNING ${COLS}`,
    args
  )).rows : [];
}

module.exports = { sameMark, newestMarks, marksToWrite, insertMarks };
