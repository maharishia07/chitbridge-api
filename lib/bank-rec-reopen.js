'use strict';
// CALLED BY lib/bank-rec-log.js (the live-sign-off filter, the legacy words), routes/books.js POST /bank/statements/:seq/reopen
// @stage-note [BOOKS · REOPEN] Re-open a bank sign-off: a new insert-only row in bank_rec_log says "this sign-off is undone, by whom, when, why"; the sign-off row itself is never touched or deleted.
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-reopen.js - undo a bank reconciliation sign-off, the leaders' way, kept better (the owner 29 Nov 2026, lane reopen).
 * OWNER     cb-finance
 * LEADER    QuickBooks Online (Intuit help, read 29 Nov 2026): Reconcile > History > Action > Undo, by the Primary Admin (or the accountant), after a warning; the undo is "irreversible", it "permanently deletes
 *           associated reports and attachments", and "the reconciliation you chose, and any reconciliations completed after it, are undone". OURS: the same people (owner, in-house accountant, an adviser firm with a
 *           grant; the auditor never), a REASON is required, NOTHING is deleted (the sign-off stays in the history with who/when/why it was re-opened), and an earlier month is not re-opened while a later one
 *           is still signed (409 BANK_SIGNOFF_NOT_LATEST naming it): no silent cascade, the person re-opens the latest first.
 * FLOW      POST /bank/statements/:seq/reopen ──▶ lib/bank-rec-reopen-route ──▶ reopen (checks: latest live sign-off, reason ≥ MIN_REASON) ──▶ one insert-only note row in bank_rec_log ──▶ every reader filters with LIVE
 * OWNS      LIVE (the one SQL test "this sign-off was not re-opened") · reopenKey · isReopenKey · legacyDifferenceOf · reopenedOf (rows in, annotated rows out) · reopen (the write)
 * HOW       NO MIGRATION: a re-open is a row of kind 'mark', act 'note', line_key 'reopen:<seq of the sign-off>', note = the reason; the server stamps who (and the firm) and when. The key prefix is RESERVED: POST /bank/marks refuses it,
 *           so only this door can write one. Every reader of "signed" adds LIVE; the marks list never shows these rows (they are read here, on the sign-off they belong to).
 * RISK      money (what the books say is signed off) + access
 */
const PREFIX = 'reopen:';
const Reason = require('./books-reason'); /* ACC-210: the one length and the one refusal words */
const MAX_REASON = Reason.MAX_REASON;
const MIN_REASON = 3;
/** the line key a re-open row of sign-off `seq` carries (the reserved prefix + the sign-off number) */
const reopenKey = (seq) => PREFIX + String(seq);
/** is this line key a re-open row's (a key POST /bank/marks may not write)? */
const isReopenKey = (key) => String(key == null ? '' : key).startsWith(PREFIX);

/** the SQL test every reader of "signed off" adds, for a bank_rec_log row aliased `alias`: no re-open row names this sign-off. ONE place: a reader without it counts a re-opened month as signed. */
const LIVE = (alias) => `NOT EXISTS (SELECT 1 FROM bank_rec_log ro WHERE ro.entity_id = ${alias}.entity_id AND ro.kind = 'mark' AND ro.act = 'note' AND ro.line_key = '${PREFIX}' || ${alias}.seq::text)`;
/** the marks reader leaves these rows out (they belong to a sign-off, not to a statement line) */
const NOT_A_REOPEN = `COALESCE(line_key, '') NOT LIKE '${PREFIX}%'`;
/** "a live sign-off of this account" as SQL, for a read of another table; `days` { from, to } = one that holds that whole stretch. The row is named `alias`; entity, account and days are SQL expressions. */
const signOffHeldSql = (alias, entity, account, days) => `EXISTS (SELECT 1 FROM bank_rec_log ${alias} WHERE ${alias}.entity_id = ${entity} AND ${alias}.account_id = ${account} AND ${alias}.kind = 'statement' AND ${LIVE(alias)}${days ? ` AND ${alias}.period_from <= ${days.from} AND ${alias}.period_to >= ${days.to}${days.file ? ` AND (${alias}.made_at >= ${days.file}.created_at OR starts_with(${days.file}.sha256, ${alias}.file_hash))` : ''}` : ''})`;
/** the closing the person signed on a live sign-off of this account that ends on `day`, in `currency`; NULL when there is none. For a kept file that carries no closing of its own. */
const signedClosingSql = (entity, account, day, currency) => `(SELECT sc.closing_bank_minor FROM bank_rec_log sc WHERE sc.entity_id = ${entity} AND sc.account_id = ${account} AND sc.kind = 'statement' AND ${LIVE('sc')} AND sc.period_to = ${day} AND sc.currency IS NOT DISTINCT FROM ${currency} ORDER BY sc.seq DESC LIMIT 1)`;
/** one account's sign-off writes run one after the other until the transaction ends: two re-opens, a re-open and a re-sign, or the same sign-off sent twice at once */
const holdAccount = (db, accountId) => db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['bankrec-reopen:' + accountId]);

/** the FACT of a sign-off stored with a difference (made before rule 4, 29 Nov 2026: a month is signed only when bank = books): the difference as an absolute amount in minor units, null when there is none. The api carries the fact; the WEB alone composes the words in the shop's money format (one reader per fact, STEERING 3b). */
function legacyDifferenceOf(row) {
  const minor = Math.abs(Number(row && row.difference_minor ? row.difference_minor : 0));
  return minor ? minor : null;
}

/**
 * statements (as read, newest first) + the re-open rows of the account → { statements, reopened_statements }.
 * statements = the LIVE sign-offs only, so every consumer of the list (the Bank grid, the checks, an older web) sees a re-opened month as not signed with no change of its own; each carries `legacy_difference_minor`.
 * reopened_statements = the sign-offs that were re-opened, KEPT whole (figures, who signed, when) with `reopened` { by, by_name, by_firm, at, why }: the history, never deleted.
 */
function reopenedOf(statements, reopens) {
  const bySeq = new Map((reopens || []).filter((row) => isReopenKey(row.line_key)).map((row) => [String(row.line_key).slice(PREFIX.length), row]));
  const live = [], undone = [];
  for (const row of statements || []) {
    const found = bySeq.get(String(row.seq));
    row.legacy_difference_minor = legacyDifferenceOf(row);
    if (!found) { live.push(row); continue; }
    undone.push(Object.assign(row, { reopened: { by: found.by, by_name: found.by_name || null, by_firm: found.by_firm || null, at: found.at, why: found.note } }));
  }
  return { statements: live, reopened_statements: undone };
}

/** the reason, trimmed, 3 to 500 characters, or the refusal in words (422) */
function reasonOf(given) {
  const text = String(given == null ? '' : given).trim();
  const Signoff = require('./bank-rec-signoff');
  if (text.length < MIN_REASON) throw Object.assign(Signoff.refuse('Say why the sign-off is being re-opened (at least ' + MIN_REASON + ' characters). The reason is kept with the sign-off.', 'REOPEN_REASON_REQUIRED', 422), { field: 'reason' });
  if (text.length > MAX_REASON) throw Object.assign(Signoff.refuse(Reason.tooLongWords(text.length), 'REOPEN_REASON_REQUIRED', 422), { field: 'reason' });
  return text;
}

/** the ONE insert of a re-open row (insert-only; the acting stamp rides it when the columns exist) → the row as the log shows it */
async function insertReopen(db, facts) {
  const { e, account, number, reasonText, by, acting } = facts;
  const Log = require('./bank-rec-log');
  const stamp = await Log.actingStamp(acting);
  const row = (await db.query(
    `INSERT INTO bank_rec_log (entity_id, account_id, kind, line_key, act, note, made_by${stamp.on ? ', grant_id, by_name, by_firm' : ''}) VALUES ($1, $2, 'mark', $3, 'note', $4, $5${stamp.on ? ', $6, $7, $8' : ''}) RETURNING id, seq, line_key, note, made_by, made_at${stamp.on ? ', grant_id, by_name, by_firm' : ''}`,
    [e, account.account_id, reopenKey(number), reasonText, by || null].concat(stamp.on ? [stamp.grant_id, stamp.name, stamp.firm] : [])
  )).rows[0];
  const named = await Log.named(db, e, [row]);
  const shown = Log.shown(named[0]);
  return shown;
}

/**
 * re-open one signed statement of an account: checks, then ONE insert. Refusals in words: 404 BOOKS_NOT_FOUND (no such sign-off on this account) · 409 BANK_SIGNOFF_ALREADY_REOPENED · 409 BANK_SIGNOFF_NOT_LATEST
 * (a later sign-off of the account is still live: re-open that first) · 422 REOPEN_REASON_REQUIRED. → { statement, reopened } the sign-off as it now reads, with who/when/why.
 */
async function reopen(db, e, account, signoffSeq, reasonGiven, by, acting) {
  const Log = require('./bank-rec-log'),
    Signoff = require('./bank-rec-signoff');
  await Log.mustBeReady();
  const reasonText = reasonOf(reasonGiven),
    number = Number(signoffSeq);
  if (!Number.isSafeInteger(number) || number < 1) throw Signoff.refuse('Which sign-off? A whole number.', 'BOOKS_NOT_FOUND', 404);
  await holdAccount(db, account.account_id);
  const found = (await db.query(`SELECT seq, period_from::text AS period_from, period_to::text AS period_to FROM bank_rec_log WHERE entity_id = $1 AND account_id = $2 AND kind = 'statement' AND seq = $3`, [e, account.account_id, number])).rows[0];
  if (!found) throw Signoff.refuse('That sign-off was not found on ' + account.name + '.', 'BOOKS_NOT_FOUND', 404);
  const again = (await db.query(`SELECT seq FROM bank_rec_log WHERE entity_id = $1 AND kind = 'mark' AND act = 'note' AND line_key = $2 LIMIT 1`, [e, reopenKey(number)])).rows[0];
  if (again) throw Signoff.refuse('This sign-off (' + found.period_from + ' to ' + found.period_to + ') was already re-opened. Sign the month off again from the Bank page.', 'BANK_SIGNOFF_ALREADY_REOPENED', 409);
  const later = (await db.query(
    `SELECT b.period_to::text AS period_to FROM bank_rec_log b WHERE b.entity_id = $1 AND b.account_id = $2 AND b.kind = 'statement' AND ${LIVE('b')}
        AND (b.period_to > $3::date OR (b.period_to = $3::date AND b.seq > $4::bigint)) ORDER BY b.period_to DESC, b.seq DESC LIMIT 1`,
    [e, account.account_id, found.period_to, number]
  )).rows[0];
  if (later) throw Signoff.refuse('A later month is still signed off (to ' + later.period_to + '). Re-open the latest sign-off first, then this one: nothing is undone behind your back.', 'BANK_SIGNOFF_NOT_LATEST', 409);
  const shown = await insertReopen(db, { e, account, number, reasonText, by, acting });
  return { seq: number, period_from: found.period_from, period_to: found.period_to, reopened: { by: shown.by, by_name: shown.by_name, by_firm: shown.by_firm || null, at: shown.at, why: reasonText } };
}

/** the re-open rows of an account, as the log reads them (oldest first), for reopenedOf */
async function readOf(db, e, accountId) {
  const Log = require('./bank-rec-log');
  const COLS = await Log.colsOf();
  const rows = (await db.query(`SELECT ${COLS} FROM bank_rec_log WHERE entity_id = $1 AND account_id = $2 AND kind = 'mark' AND act = 'note' AND line_key LIKE '${PREFIX}%' ORDER BY seq LIMIT 1000`, [e, accountId])).rows;
  return (await Log.named(db, e, rows)).map(Log.shown);
}

/** bank4: the status keys of a sign-off row (lib/bank-status booksFields), null on an UNDONE sign-off: it is history, not a reconciliation, and is compared with no books */
const UNJUDGED = { status: null, why: null, apart_now_minor: null, moved_minor: null, moved_signed_minor: null, books_now_minor: null, stale: null, earlier_untied_n: null, earlier_untied_minor: null };
/** FIN-218: the days of every live sign-off of one shop, account by account, as one SELECT a caller's read can hold (the To do counts its open bank lines beside it) */
/** ⭐ THE ONE "THE DAYS BEFORE THIS STATEMENT ARE CLOSED" TEST (FW4-03): it opens with the very figure the statement before it closed on (same currency, not zero). The run rule (bank-rec-log) and the signed spans below both ask it */
const carriesOnSql = (p) => `${p}.prev_close IS NOT NULL AND ${p}.opening_minor IS NOT NULL AND ${p}.opening_minor <> 0 AND ${p}.opening_minor = ${p}.prev_close AND ${p}.currency IS NOT DISTINCT FROM ${p}.prev_cur`;
/* FW4-03 (22 Dec): a start after the end of the signed run is a HOLE unless the bank says there is none: this statement opens with the exact figure the earlier signed statement closed on (opening_minor = the prior closing_bank_minor, same currency, not zero), so the days between hold no bank movement (a gap of 18 Nov to 2 Dec with 11,195.00 on both sides joins; a different opening stays a hole; September unsigned and October signed is still to 31 Aug). The books are never the evidence: an unbooked bank day has no journal line. */
const RUN_GAP_AT = `CASE WHEN p.period_from > p.prev_end + 1 AND NOT (${carriesOnSql('p')}) THEN p.period_to END AS gap_at `;
/** the live sign-offs: account_id · "from" and "to" as signed · counts_from, the day a month's cover may count it from: the day after the sign-off before it where it carries on from that one and no kept statement has a day between, also one that runs on into these days (a kept, unsigned one is never passed over) */
const signedSpansSql = (entityParam) => `SELECT p.account_id, p.period_from::text AS "from", p.period_to::text AS "to", (CASE WHEN p.period_from > p.prev_end + 1 AND ${carriesOnSql('p')} AND NOT EXISTS (SELECT 1 FROM bank_statement_file g WHERE g.entity_id = ${entityParam} AND g.account_id = p.account_id AND g.period_to > p.prev_end AND g.period_from < p.period_from) THEN p.prev_end + 1 ELSE p.period_from END)::text AS counts_from, p.made_at AS signed_at, p.file_hash FROM (SELECT b.account_id, b.period_from, b.period_to, b.made_at, b.file_hash, b.opening_minor, b.currency, LAG(b.period_to) OVER w AS prev_end, LAG(b.closing_bank_minor) OVER w AS prev_close, LAG(b.currency) OVER w AS prev_cur FROM bank_rec_log b WHERE b.entity_id = ${entityParam} AND b.kind = 'statement' AND ${LIVE('b')} WINDOW w AS (PARTITION BY b.account_id ORDER BY b.period_to, b.seq)) p`;
module.exports = { carriesOnSql, RUN_GAP_AT, signedSpansSql, signOffHeldSql, signedClosingSql, holdAccount, UNJUDGED, PREFIX, LIVE, NOT_A_REOPEN, reopenKey, isReopenKey, legacyDifferenceOf, reopenedOf, reasonOf, reopen, readOf };
