// @stage tested
// CALLED BY the posting-by-rules door (lib/bank-rules-post) and the own-transfer match (lane cashnote)
// @stage-note [BOOKS · BANK] "Is this statement line already in the books?": one read, asked before a line is posted or matched.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-line-in-books.js - is this bank statement line already in the books?
 * OWNS      lineInBooks(handle, entity, line) → null | { why, entry_id, entry_no, posting_date, kind, reversed, claimed_by }
 * FLOW      the line's own reference, any door, reversed ones too (why posted_before) ──▶ else money of the same amount, side and account inside the days given (why same_payment: free;
 *           why held_by_line: another statement line already stands on that leg)
 * ⭐ IT WRITES NOTHING AND TAKES NO LOCK. THE CALLER HOLDS THE LOCK (one per book and bank account) and makes this look inside the transaction that posts, or two people both see "not there".
 * ⭐ A LEG IS OFFERED ONCE: an entry claimed (b971) by another statement line is never `same_payment` for this one, unless the entry moves money between two accounts and the claim is taken to be the other side.
 *   `statement_refs` = the lines of THIS account the caller knows: an entry from one of them is another payment (two equal fees on one day) and is not reported. `taken` = entry ids already offered in this run.
 * OWNER     cb-finance (the tables are cb-accounting's)
 * RISK      money (a payment posted twice)
 */
const Source = require('./bank-source-ref');

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOST = 20; /* candidates read for one line */

/** days: a number, or { typed, line } → how far either side to look for an entry typed by hand, and for one posted from a statement line */
function windowOf(days) {
  const given = typeof days === 'number' ? { typed: days, line: days } : days || {};
  const whole = (value) => Number.isInteger(value) && value >= 0 && value <= 400;
  if (!whole(given.typed) || !whole(given.line)) throw new Error('bank-line-in-books: say the days to look over: a number, or { typed, line }, 0 to 400');
  return given;
}
/** the line as asked, checked: nothing is defaulted, a missing figure is the caller's fault */
function askOf(line) {
  const ok = line && /^bank:/.test(String(line.ref)) && line.account_id && ['in', 'out'].includes(line.side) && Number.isSafeInteger(line.amount_minor) && require('./books-money-ops').signMinor(line.amount_minor) === 1 && ISO_DAY.test(String(line.date));
  if (!ok) throw new Error('bank-line-in-books: a line is { ref: "bank:…", account_id, side: "in"|"out", amount_minor, date, days }');
  return Object.assign({}, line, { days: windowOf(line.days), statement_refs: new Set(line.statement_refs || []), taken: new Set((line.taken || []).map(String)) });
}
/** every source_ref a door may have written for this line */
const formsOf = (ref) => Source.exactFormsOf(ref);

const ENTRY = 'j.entry_id::text AS entry_id, j.entry_no, j.posting_date::text AS posting_date, j.event_type AS kind, j.source_ref, EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id) AS reversed';
/** the line's own reference, live or reversed: by the doors' exact forms and by the payment that keeps it */
const OWN_SQL = `SELECT ${ENTRY} FROM (
    SELECT unnest($2::text[]) AS ref UNION ALL SELECT 'pay:' || payment_id::text FROM books_payment WHERE entity_id = $1 AND client_ref = $3) f
  CROSS JOIN LATERAL (SELECT * FROM journal_entry e WHERE e.entity_id = $1 AND e.source_ref = f.ref OFFSET 0) j
  WHERE j.reverses_entry_id IS NULL ORDER BY reversed, j.created_at, j.entry_id LIMIT 1`;
/** the entry a person (or a door) has already claimed this very line for (b971): an accepted match keeps no reference of its own on the entry */
const CLAIM_SQL = `SELECT ${ENTRY} FROM books_bank_line b JOIN journal_entry j ON j.entity_id = b.entity_id AND j.entry_id = b.entry_id WHERE b.entity_id = $1 AND b.bank_line = $2 LIMIT 1`;
/**
 * live entries with money of this amount on this account and side, near the day, with the line that claims each and whether it moves money on a second account.
 * ⭐ What cannot be this line (taken · made from another line of this statement · outside its days) is left out BEFORE the nearest ${MOST} are kept: among many equal amounts the statement's own
 *   entries would otherwise fill the list and a payment typed by hand would not be seen, and be posted twice. nearAnswer asks the same three again, in words.
 */
const nearSql = (claims, sides) => `SELECT * FROM (SELECT c.*, COALESCE(c.claimed_by, ${Source.bankRefSql('c.source_ref', 'c.pay_ref')}) AS from_ref FROM (SELECT ${ENTRY}, j.created_at, abs(j.posting_date - $5::date) AS gap,
    ${claims ? '(SELECT b.bank_line FROM books_bank_line b WHERE b.entity_id = j.entity_id AND b.entry_id = j.entry_id' + (sides ? ' AND (b.account_id = $2 OR b.account_id IS NULL) ORDER BY b.account_id NULLS LAST' : '') + ' LIMIT 1)' : 'NULL::text'} AS claimed_by,
    (SELECT c.client_ref FROM books_payment c WHERE c.entity_id = j.entity_id AND j.source_ref = 'pay:' || c.payment_id::text AND c.client_ref LIKE 'bank:%' LIMIT 1) AS pay_ref,
    EXISTS (SELECT 1 FROM journal_line o JOIN ledger_account a ON a.entity_id = o.entity_id AND a.account_id = o.account_id WHERE o.entity_id = j.entity_id AND o.entry_id = j.entry_id AND o.account_id <> $2 AND (a.role = 'bank_od' OR ${require('./books-store-sql').cashLedgerSql('a', '$1')})) AS two_accounts
  FROM journal_entry j
  WHERE j.entity_id = $1 AND j.posting_date BETWEEN $5::date - $6::int AND $5::date + $6::int AND j.reverses_entry_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
    AND EXISTS (SELECT 1 FROM journal_line l WHERE l.entity_id = j.entity_id AND l.entry_id = j.entry_id AND l.account_id = $2 AND (CASE WHEN $3 = 'in' THEN l.dr_minor ELSE l.cr_minor END) = $4)) c) f
  WHERE NOT (f.entry_id = ANY($7::text[])) AND (f.from_ref IS NULL OR NOT (f.from_ref = ANY($8::text[]))) AND f.gap <= CASE WHEN f.from_ref IS NULL THEN $9::int ELSE $10::int END
  ORDER BY (f.claimed_by IS NOT NULL AND NOT f.two_accounts), f.gap, f.created_at, f.entry_id LIMIT ${MOST}`; /* a free leg before a held one */

const answer = (why, row, claimedBy) => ({ why, entry_id: row.entry_id, entry_no: row.entry_no, posting_date: row.posting_date, kind: row.kind, reversed: !!row.reversed, claimed_by: claimedBy || null });
/** what one near entry means for this line: null = it is some other payment */
function nearAnswer(asked, row) {
  if (asked.taken.has(row.entry_id)) return null;
  const from = row.claimed_by || Source.bankRefIn(row.source_ref, row.pay_ref);
  if (from && asked.statement_refs.has(from)) return null; /* another line of this statement has its own entry */
  if (Number(row.gap) > (from ? asked.days.line : asked.days.typed)) return null;
  return answer(row.claimed_by && !row.two_accounts ? 'held_by_line' : 'same_payment', row, from);
}

/** → null when nothing in the books is this line; else what is, and why it counts. A free leg is answered before a held one. */
async function lineInBooks(handle, entity, line) {
  const asked = askOf(line);
  const posted = (await handle.query(OWN_SQL, [entity, formsOf(asked.ref), asked.ref])).rows[0];
  if (posted) return answer('posted_before', posted, asked.ref);
  const claims = await require('./schema').hasTable('books_bank_line');
  const claimed = claims ? (await handle.query(CLAIM_SQL, [entity, asked.ref])).rows[0] : null;
  if (claimed) return answer('posted_before', claimed, asked.ref);
  const reach = Math.max(asked.days.typed, asked.days.line);
  const found = (await handle.query(nearSql(claims, claims && (await require('./schema').hasColumn('books_bank_line', 'account_id'))), [entity, asked.account_id, asked.side, asked.amount_minor, asked.date, reach, [...asked.taken], [...asked.statement_refs], asked.days.typed, asked.days.line])).rows;
  const answers = found.map((row) => nearAnswer(asked, row)).filter(Boolean);
  return answers.find((one) => one.why === 'same_payment') || answers[0] || null;
}

module.exports = { lineInBooks, nearAnswer, askOf };
