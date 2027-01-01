'use strict';
/**
 * lib/bank-line-claim.js — ONE BANK LINE, ONE HOLDER, HELD BY THE DATABASE (FIN-207 slice 2, b971)
 * OWNS      claim(handle, entity, line, holder, self) → null (the line is this one's) | the other holder · claimColumn · accept · release (FIN-255) · ownSide (which line of a two-account move each account's list names)
 * OWNER     cb-accounting
 * CALLED BY lib/books-event-guard (the one posting writer) · lib/bank-line-once (the sale door) · lib/bank-line-accept (the Bank page's marks) · lib/bank-rec-log (ownSide)
 * FLOW      INSERT books_bank_line (entity, line, ONE holder id) ON CONFLICT on the primary key DO NOTHING ──▶ nothing inserted? read the holder ──▶ the asker's own (same transaction, same
 *           sale, payment or entry reference) → pass · a sale cancelled or rejected with nothing posted → its claim is dropped and taken · anything else → the holder is answered, the caller refuses
 * CARD      14-accounting/books-posting
 * RISK      money
 *
 * No table (b971 not run) → null: slice 1's look (lib/bank-source-ref) stands alone. The claim is no replacement for that look: a line with two rows (a loan's principal and interest) has one claim.
 * Release: a reversal is released by the database (b971's trigger); a cancelled sale is released here, when somebody else asks for the line. Adopting a sale's claim writes nothing.
 */
const TABLE = 'books_bank_line';
const COLUMNS = ['entry_id', 'chit_id'];

const claimColumn = (holder) => COLUMNS.find((column) => holder[column]);

/** side (b988, lib/own-transfer): { account_id, transfer } | null = unknown. ON CONFLICT names no key: a second line of one account on one move (the side index) is answered "not inserted" too. */
async function insert(handle, entity, line, holder, accepted, side) {
  const column = claimColumn(holder);
  const sided = !!side && (await require('./schema').hasColumn(TABLE, 'account_id'));
  const done = await handle.query(
    `INSERT INTO ${TABLE} (entity_id, bank_line, ${column}${accepted ? ', accepted' : ''}${sided ? ', account_id, transfer_side' : ''}) VALUES ($1, $2, $3${accepted ? ', TRUE' : ''}${sided ? ', $4, $5' : ''}) ON CONFLICT DO NOTHING RETURNING bank_line`,
    [entity, line, holder[column]].concat(sided ? [side.account_id, !!side.transfer] : [])
  );
  return done.rows.length > 0;
}

/** is this line's claim already this entry's */
async function holds(handle, entity, line, entryId) {
  if (!(await require('./schema').hasTable(TABLE))) return false;
  return (await handle.query(`SELECT 1 FROM ${TABLE} WHERE entity_id = $1 AND bank_line = $2 AND entry_id = $3`, [entity, line, entryId])).rows.length > 0;
}

/** the line's holder with what says whose it is and whether it still stands */
const HELD = `SELECT b.accepted, b.entry_id,b.payment_id, b.chit_id, b.made_at = now() AS mine, j.entry_no, j.posting_date::text AS posting_date, COALESCE(j.entry_id, b.entry_id) AS live_entry, j.source_ref,
    (SELECT h.business_json ->> 'client_ref' FROM chit_header h WHERE h.entity_id = b.entity_id AND h.chit_id = b.chit_id LIMIT 1) AS client_ref,
    (b.chit_id IS NOT NULL AND j.entry_id IS NULL AND EXISTS (SELECT 1 FROM chit_status s WHERE s.entity_id = b.entity_id AND s.chit_id = b.chit_id AND s.current_status IN ('cancelled', 'rejected'))) AS stale
  FROM ${TABLE} b LEFT JOIN journal_entry j ON j.entity_id = b.entity_id
   AND (j.entry_id = b.entry_id OR (j.reverses_entry_id IS NULL AND (j.source_ref = 'pay:' || b.payment_id::text OR j.source_ref = 'chit:' || b.chit_id::text)))
 WHERE b.entity_id = $1 AND b.bank_line = $2 ORDER BY j.created_at LIMIT 1`;

/** self: { source_ref?, client_ref? } — how the asker names itself */
function isOwn(held, holder, self) {
  if (held.mine) return true; /* made in this transaction: one line posting two rows */
  if (holder.chit_id && (held.chit_id === holder.chit_id || (self.client_ref && held.client_ref === self.client_ref))) return true; /* the same sale, or its replay: the bill's own key answers that */
  const ref = self.source_ref;
  return !!ref && (ref === held.source_ref || ref === 'chit:' + held.chit_id || ref === 'pay:' + held.payment_id);
}

/** a stale holder is dropped → true when the line may be asked for again */
async function freed(handle, entity, line, held) {
  if (!held) return true;
  if (!held.stale) return false;
  await handle.query(`DELETE FROM ${TABLE} WHERE entity_id = $1 AND bank_line = $2`, [entity, line]);
  return true;
}
const answerOf = (held) => (held ? { entry_id: held.live_entry, entry_no: held.entry_no, posting_date: held.posting_date } : { entry_id: null, entry_no: null });

/** the line already had a claim: the asker's own passes, a stale one is taken, anything else is answered */
async function contested(handle, entity, line, holder, self, side) {
  const held = (await handle.query(HELD, [entity, line])).rows[0];
  if (held && isOwn(held, holder, self)) return null;
  if ((await freed(handle, entity, line, held)) && (await insert(handle, entity, line, holder, false, side))) return null;
  return answerOf(held);
}

/** → null when the line is now (or already was) the asker's; else { entry_id, entry_no, posting_date } of who holds it (entry_no null: a sale not yet in the books). The caller holds the line's lock. */
async function claim(handle, entity, line, holder, self, side) {
  if (!line || !(await require('./schema').hasTable(TABLE))) return null;
  if (await insert(handle, entity, line, holder, false, side)) return null;
  return contested(handle, entity, line, holder, self || {}, side);
}

/** the holder is one of the entries the person says the line is (by the entry, or by the reference that entry was posted under) */
const isOneOf = (held, entries) => entries.some((entry) => entry.entry_id === held.live_entry || isOwn(held, {}, { source_ref: entry.source_ref }));

/**
 * FIN-255: "this line is that entry" holds the line as a posting does. entries = [{ entry_id, source_ref }]; the FIRST one holds it (one claim a line: reversing it frees the line).
 * Held by any of them → nothing written. An earlier accept of this line is replaced. Anything else is answered as claim() answers it. The caller holds the line's lock.
 */
async function accept(handle, entity, line, entries, side) {
  if (!entries.length || !(await require('./schema').hasTable(TABLE))) return null;
  const holder = { entry_id: entries[0].entry_id };
  if (await insert(handle, entity, line, holder, true, side)) return null;
  const held = (await handle.query(HELD, [entity, line])).rows[0];
  if (held && isOneOf(held, entries)) return null;
  if (held && held.accepted) await release(handle, entity, line);
  else if (!(await freed(handle, entity, line, held))) return answerOf(held);
  return (await insert(handle, entity, line, holder, true, side)) ? null : answerOf(held);
}

/** Undo gives back only what an accept took: a posting's own claim stays */
async function release(handle, entity, line) {
  if (!(await require('./schema').hasTable(TABLE))) return;
  await handle.query(`DELETE FROM ${TABLE} WHERE entity_id = $1 AND bank_line = $2 AND accepted`, [entity, line]);
}

/**
 * A move between two own bank accounts is ONE entry with a line on each statement. Each account's list names ITS line (books_bank_line, b988): the maker's line of the other account is never given as this account's, else
 * the page takes the entry for another file's and asks about the arriving line again. The arriving line not claimed yet: the entry is left out of this account's list, so its line meets it by amount and day.
 */
async function ownSide(db, e, account, rows) {
  if (!rows.length || !(await require('./schema').hasColumn(TABLE, 'transfer_side'))) return rows;
  const claimed = (await db.query(`SELECT entry_id::text AS entry_id, bank_line, account_id::text AS account_id FROM ${TABLE} WHERE entity_id = $1 AND entry_id = ANY($2::uuid[]) AND transfer_side AND account_id IS NOT NULL`, [e, rows.map((row) => row.entry_id)])).rows;
  const sides = new Map();
  claimed.forEach((side) => sides.set(side.entry_id, (sides.get(side.entry_id) || []).concat(side)));
  return rows.flatMap((row) => {
    const both = sides.get(String(row.entry_id));
    if (!both) return [row];
    const own = both.find((side) => side.account_id === String(account.account_id));
    return own ? [Object.assign({}, row, { source_ref: require('./bank-source-ref').sourceRefOf('manual', own.bank_line) })] : [];
  });
}

/** FIN-236: the lines a returned cheque holds. The entry is a reversal and names no line itself, so without this the line reads open on a reload while every answer to it is refused */
async function returnedLineRefs(db, e, account, { from, to, journalActing }) {
  if (!(await require('./schema').hasTable('books_bank_line'))) return [];
  const acting = journalActing ? ', en.by_name AS by_name, en.by_firm AS by_firm' : '';
  const rows = (await db.query(
    `SELECT DISTINCT ON (en.entry_id) en.entry_id, en.entry_no, b.bank_line, en.posting_date::text AS posting_date, en.doc_date::text AS doc_date, en.total_minor, en.currency, en.created_at::text AS made_at, en.created_by${acting}
       FROM books_bank_line b JOIN journal_entry en ON en.entity_id = b.entity_id AND en.entry_id = b.entry_id AND en.reverses_entry_id IS NOT NULL
       JOIN journal_line li ON li.entity_id = en.entity_id AND li.entry_id = en.entry_id AND li.account_id = $2
      WHERE b.entity_id = $1 AND (($3::date IS NULL OR en.posting_date >= $3::date) AND ($4::date IS NULL OR en.posting_date <= $4::date))
      ORDER BY en.entry_id LIMIT 500`,
    [e, account.account_id, from, to]
  )).rows;
  const names = await require('./books-store').namesOf(db, e, rows.map((row) => row.created_by)); /* the ONE names reader (W15-71) */
  return rows.map((row) => Object.assign({}, row, { made_by: names.get(String(row.created_by)) || null, source_ref: require('./bank-source-ref').sourceRefOf('manual', row.bank_line), reversed: false, returned: true }));
}
/** an account's posted lines: this side's own claim, and (FIN-236) the lines a returned cheque holds */
async function linesOf(db, e, account, rows, asked) {
  return (await ownSide(db, e, account, rows)).concat(await returnedLineRefs(db, e, account, asked));
}

module.exports = { holds, claim, claimColumn, accept, release, ownSide, linesOf };
