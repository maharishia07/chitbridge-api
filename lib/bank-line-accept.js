'use strict';
/**
 * lib/bank-line-accept.js — AN ACCEPTED MATCH HOLDS ITS BANK LINE (FIN-255 part A)
 * OWNS      bankLineOfMark(given) → the mark's bank line, checked | null · holdAccepted(db, entity, marks): accept takes the line's claim, Undo gives it back
 * OWNER     cb-finance with cb-accounting
 * CALLED BY lib/bank-rec-log.js markOf, appendMarks (POST /bank/marks, the same transaction as the marks)
 * FLOW      accept { bank_line, ledger } ──▶ the line's lock ──▶ the one look (liveEntryOfBankLine): a posted entry under the line that is not one named → 409 ──▶ claim (accepted) · undo → the accepted claim goes
 * CARD      14-accounting/books-posting
 * RISK      money: without it a matched line can still be posted as a second entry from another page or a retry
 *
 * A mark with no bank_line (an older page) or naming only chits claims nothing. The line name is not kept in bank_rec_log: the claim is where it lives.
 */
const SHAPE = /^bank:[0-9a-f]{24}-\d{1,6}$/;

function bankLineOfMark(given) {
  if (given.bank_line === undefined || given.bank_line === null || given.bank_line === '') return null;
  const line = String(given.bank_line);
  if (!SHAPE.test(line)) throw require('./bank-rec-signoff').refuse('That is not a bank statement line reference.');
  return line;
}

/** the posted entries a mark names, in the mark's order */
async function entriesOf(db, entity, mark) {
  const keys = require('./bank-source-ref').entryKeysOf(mark);
  if (!keys.length) return [];
  const found = (await db.query(
    `SELECT entry_id, entry_no, source_ref FROM journal_entry WHERE entity_id = $1 AND reverses_entry_id IS NULL AND (entry_no = ANY($2::text[]) OR entry_id::text = ANY($2::text[]))`,
    [entity, keys]
  )).rows;
  return keys.map((key) => found.find((row) => row.entry_no === key || String(row.entry_id) === key)).filter(Boolean);
}

/** nothing was inserted and nobody holds THIS line: that side of the transfer already has a line. A sale that waits does hold the line, and keeps the books' own words */
async function sideHeld(db, entity, line, entries) {
  const waiting = (await db.query('SELECT 1 FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [entity, line])).rows.length > 0;
  if (waiting) return require('./books-event-guard').lineTaken({ entry_id: null, entry_no: null });
  return Object.assign(new Error('That side of this transfer already has a bank line. Nothing was changed.'), { code: 'BANK_TRANSFER_STANDS', refused: true, existing: entries.map((entry) => ({ entry_id: entry.entry_id, entry_no: entry.entry_no, may_be_same: false })) });
}

async function acceptOne(db, entity, mark, account) {
  const entries = await entriesOf(db, entity, mark);
  if (!entries.length) return;
  const posted = await require('./bank-source-ref').liveEntryOfBankLine(db, entity, mark.bank_line, {});
  const named = posted && entries.some((entry) => entry.entry_id === posted.entry_id || entry.source_ref === posted.source_ref);
  const held = posted && !named ? posted : await require('./bank-line-claim').accept(db, entity, mark.bank_line, entries, await require('./own-transfer').sideFor(db, entity, entries[0].entry_id, account));
  if (!held) return;
  if (!held.entry_id && !held.entry_no) throw await sideHeld(db, entity, mark.bank_line, entries);
  throw require('./books-event-guard').lineTaken(held);
}

/** marks = the NEW ones only. Lines are locked in name order, so two batches cannot wait on each other. One refusal refuses the whole request (one transaction). */
async function holdAccepted(db, entity, marks, account) {
  const mine = marks.filter((mark) => mark.bank_line && (mark.act === 'accept' || mark.act === 'undo'));
  for (const line of [...new Set(mine.map((mark) => mark.bank_line))].sort()) await require('./books-store').lockSourceRef(db, entity, null, line);
  for (const mark of mine) {
    if (mark.act === 'undo') await require('./bank-line-claim').release(db, entity, mark.bank_line);
    else await acceptOne(db, entity, mark, account);
  }
}

module.exports = { bankLineOfMark, holdAccepted };
