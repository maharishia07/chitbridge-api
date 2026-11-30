'use strict';
// CALLED BY lib/bank-rec-log.js (unexplainedOf, unexplained, asAtOf, tbBankLine, signedAsAt, onTrialBalance), lib/books-practice.js (MOVED_SQL in the practice statement)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-status.js — BANKFIX2: the ONE status of a bank sign-off.
 * OWNS      statusOfRow · MOVED_SQL · withMoved · laySinceItems · booksFields · WHY_WORDS · WHY_ORDER (no route, no state)
 * OWNER     cb-finance
 * RISK      a sign-off the books moved under must never read reconciled; a wrong amount here is a wrong figure on five screens (practice band, trial balance, Bank page, Home card, To do); moved is null (not comparable) across currencies, never zero
 * FLOW      sign-off row (LATEST_SQL) ──▶ withMoved / MOVED_SQL (books at the signed day now, less the books figure signed) ──▶ statusOfRow ──▶ every screen's words
 */
const Reopen = require('./bank-rec-reopen');
/**
 * ⭐ BANK FIX 2 (30 Nov, cold walk FABLE-1130-1/-2/-3): ONE STATUS OF A SIGN-OFF, read by every screen. A sign-off stores the difference it was signed with (difference_minor) and the books figure it
 * was signed on (closing_books_minor); the books may change after it (a back-dated entry, a reversal). The status of an account is therefore NEVER the carried difference alone:
 *   unexplained     the newest sign-off carries a difference (signed before rule 4, or an old web) · amount = that difference
 *   books_moved     the sign-off was clean but the books at its day are not what was signed (entries made after it, dated on or before its day) · amount = |moved|
 *   earlier_untied  the newest sign-off is clean but an earlier live month still carries a difference · amount = those differences
 *   reconciled      none of the above. Only this reads "reconciled", "nothing unexplained" or "no difference".
 * moved_minor = the account's books now at the sign-off day (every line dated on or before it) MINUS the books figure signed (signed; no made_at test, so a seeded or legacy row cannot hide a difference; null when a line is in another currency = not comparable), read in bulk SQL (MOVED_SQL), never by a trial balance per client.
 * A row without the figures (not read yet) is judged on its carried difference alone and says so with `moved_minor: null`.
 */
const WHY_WORDS = {
  unexplained: '{a} unexplained',
  books_moved: 'Books changed since the sign-off: {a} apart from the statement',
  earlier_untied: 'An earlier month is signed with {a} unexplained',
  not_comparable: 'The books could not be compared with the statement (another currency)'
};
const WHY_ORDER = ['unexplained', 'books_moved', 'earlier_untied'];
/** the reason a sign-off is not reconciled, in the order of WHY_ORDER, with the amount that goes with it: { reason, amount } (reason null = nothing to say) */
function reasonOf(carried, moved, earlierN, earlier) {
  if (carried > 0) return { reason: 'unexplained', amount: carried };
  if (moved > 0) return { reason: 'books_moved', amount: moved };
  return earlierN > 0 ? { reason: 'earlier_untied', amount: earlier } : { reason: null, amount: 0 };
}
/** the status word: not_reconciled with a reason; not_comparable when the figures were read and could not be compared (a line in another currency), never reconciled by silence; else reconciled */
function statusWord(reason, unread) {
  if (reason) return 'not_reconciled';
  return unread ? 'not_comparable' : 'reconciled';
}
/** PATTERN PA (one fact, one writer; R8-01): the three figures a sign-off stores, read from its row HERE and nowhere else: the bank's closing, the books' figure signed, the carried remainder (absolute).
 *  The Home line, the Bank page's line and the trial balance's line all call these, so one screen cannot say 75 where another says 0. */
const statementMinor = (row) => Number(row.closing_bank_minor || 0);
const booksSignedMinor = (row) => Number(row.closing_books_minor || 0);
const unexplainedMinor = (row) => Math.abs(Number(row.difference_minor || 0));
/** the status of ONE sign-off row (rows of LATEST_SQL laid with withMoved/MOVED_SQL): { status, why, apart_minor (the amount not reconciled, absolute), unexplained_minor, moved_minor, earlier_untied_n, earlier_untied_minor } */
function statusOfRow(row) {
  const movedKnown = row.moved_minor != null && row.moved_minor !== '',
    carried = unexplainedMinor(row),
    earlierN = Number(row.earlier_untied_n || 0),
    earlier = Math.abs(Number(row.earlier_untied_minor || 0));
  const { reason, amount } = reasonOf(carried, movedKnown ? Math.abs(Number(row.moved_minor)) : 0, earlierN, earlier);
  return { status: statusWord(reason, !!row.moved_read && !movedKnown), why: reason, apart_minor: amount, unexplained_minor: carried, moved_minor: movedKnown ? Math.abs(Number(row.moved_minor)) : null, moved_signed_minor: movedKnown ? Number(row.moved_minor) : null, earlier_untied_n: earlierN, earlier_untied_minor: earlier };
}
/** the SQL columns every reader of the newest sign-off needs beside LATEST_SQL's own: moved_minor · earlier_untied_n · earlier_untied_minor. `alias` is the row's alias (it carries seq), `entityParam` the entity. One correlated read per row, no trial balance. */
const EARLIER_FROM = (alias, entityParam) =>
  `FROM (SELECT DISTINCT ON (o.period_to) o.difference_minor FROM bank_rec_log o JOIN bank_rec_log me ON me.entity_id = o.entity_id AND me.seq = ${alias}.seq WHERE o.entity_id = ${entityParam} AND o.kind = 'statement' AND ${Reopen.LIVE('o')} AND o.account_id = me.account_id AND o.period_to < me.period_to ORDER BY o.period_to DESC, o.seq DESC) q WHERE q.difference_minor <> 0`;
const MOVED_SQL = (alias, entityParam) =>
  `(SELECT CASE WHEN bool_and(li.currency = ms.currency) IS FALSE THEN NULL ELSE COALESCE(SUM(li.dr_minor - li.cr_minor), 0) - ms.closing_books_minor END::bigint FROM bank_rec_log ms JOIN journal_entry en ON en.entity_id = ms.entity_id AND en.posting_date <= ms.period_to JOIN journal_line li ON li.entry_id = en.entry_id AND li.entity_id = en.entity_id AND li.account_id = ms.account_id WHERE ms.entity_id = ${entityParam} AND ms.seq = ${alias}.seq GROUP BY ms.closing_books_minor) AS moved_minor, `
  + `(SELECT count(*)::int ${EARLIER_FROM(alias, entityParam)}) AS earlier_untied_n, `
  + `(SELECT COALESCE(sum(abs(q.difference_minor)), 0)::bigint ${EARLIER_FROM(alias, entityParam)}) AS earlier_untied_minor`;
/** the rows of LATEST_SQL with their moved_minor / earlier_untied_* laid on, in ONE trip (rows come back unchanged, figures null, while there are none) */
async function withMoved(db, e, rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return rows;
  const found = await db.query(`SELECT l.seq, ${MOVED_SQL('l', '$1')} FROM unnest($2::bigint[]) AS l(seq)`, [e, list.map((row) => row.seq)]);
  const bySeq = new Map((found.rows || []).map((row) => [String(row.seq), row]));
  return rows.map((row) => {
    const own = row && bySeq.get(String(row.seq));
    return own ? Object.assign({}, row, { moved_read: true, moved_minor: own.moved_minor, earlier_untied_n: own.earlier_untied_n, earlier_untied_minor: own.earlier_untied_minor }) : row;
  });
}
const SINCE_MAX = 10; /* how many entries the Bank page lists */
/** the entries that make up a difference since the sign-off (bankfix2, FABLE-1130-3): per account whose books moved, the entries made after the sign-off, dated on or before its day, touching that account (newest first, SINCE_MAX of them; since_n = how many). One trip for all accounts. */
async function laySinceItems(db, e, rows, accounts) {
  const moved = (rows || []).filter((row) => row && Number(row.moved_minor || 0) !== 0);
  if (!moved.length) return accounts;
  const found = await db.query(
    `SELECT ms.account_id, en.entry_no, en.posting_date::text AS posting_date, en.narration, SUM(li.dr_minor - li.cr_minor)::bigint AS amount_minor, en.created_at::text AS made_at
       FROM bank_rec_log ms JOIN journal_entry en ON en.entity_id = ms.entity_id AND en.posting_date <= ms.period_to AND en.created_at > ms.made_at
       JOIN journal_line li ON li.entry_id = en.entry_id AND li.entity_id = en.entity_id AND li.account_id = ms.account_id
      WHERE ms.entity_id = $1 AND ms.seq = ANY($2::bigint[]) GROUP BY ms.account_id, en.entry_id, en.entry_no, en.posting_date, en.narration, en.created_at ORDER BY en.created_at DESC LIMIT 200`,
    [e, moved.map((row) => row.seq)]
  );
  for (const account of accounts) {
    const mine = (found.rows || []).filter((item) => String(item.account_id) === String(account.account_id));
    if (mine.length) Object.assign(account, { since_n: mine.length, since: mine.slice(0, SINCE_MAX).map((item) => ({ entry_no: item.entry_no, date: item.posting_date, narration: item.narration || null, amount_minor: Number(item.amount_minor), made_at: item.made_at })) });
  }
  return accounts;
}
/**
 * bankfix2: the books side of a sign-off, from the ONE status (statusOfRow): books_now_minor = the books figure signed + moved_minor (books at the SIGNED day as they stand now, never a later day's), moved_minor absolute,
 * stale/tied false when they moved, status/why for the words. moved_minor null (not read, or another currency) = not comparable: status 'not_comparable' only when the figures could not be read, never "reconciled" by silence.
 */
function booksFields(row) {
  const st = statusOfRow(row), signed = Number(row.closing_books_minor || 0), known = st.moved_signed_minor != null;
  return {
    books_now_minor: known ? signed + st.moved_signed_minor : null, moved_minor: st.moved_minor, moved_signed_minor: st.moved_signed_minor,
    stale: known && st.moved_signed_minor !== 0, status: st.status, why: st.why, apart_now_minor: st.apart_minor, earlier_untied_n: st.earlier_untied_n, earlier_untied_minor: st.earlier_untied_minor
  };
}
/** the ONE status object every door carries (practice client bank, Home card, the reader): { status, why, words ({a} template), moved_minor, moved_signed_minor } from an unexplainedOf answer; the moved figures only when ONE account is in play (never added across accounts) */
function statusSlice(sum) {
  const one = sum.accounts.length === 1 ? sum.accounts[0] : null;
  return { status: sum.status, why: sum.why, words: sum.why ? WHY_WORDS[sum.why] : null, moved_minor: one ? one.moved_minor : null, moved_signed_minor: one ? one.moved_signed_minor : null };
}
module.exports = { statementMinor, booksSignedMinor, unexplainedMinor, statusSlice, statusOfRow, MOVED_SQL, WHY_WORDS, WHY_ORDER, withMoved, laySinceItems, booksFields };
