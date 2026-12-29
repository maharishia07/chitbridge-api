'use strict';
// CALLED BY lib/bank-rec-log.js (dayOf, evidenceFields, sumByCurrency, unexplainedOf, unexplained, asAtOf, tbBankLine, signedAsAt, onTrialBalance), lib/books-practice.js (MOVED_SQL in the practice statement)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-status.js — BANKFIX2: the ONE status of a bank sign-off.
 * OWNS      dayOf · evidenceFields (what a sign-off rested on, moved here from bank-rec-log for size) · sumByCurrency · statusOfRow · MOVED_SQL · withMoved · laySinceItems · booksFields · WHY_WORDS · WHY_ORDER (no route, no state)
 * OWNER     cb-finance
 * RISK      a sign-off the books moved under must never read reconciled; a wrong amount here is a wrong figure on five screens (practice band, trial balance, Bank page, Home card, To do); moved is null (not comparable) across currencies, never zero
 * FLOW      sign-off row (LATEST_SQL) ──▶ withMoved / MOVED_SQL (books at the signed day now, less the books figure signed) ──▶ statusOfRow ──▶ every screen's words
 */
const Reopen = require('./bank-rec-reopen');
const { addMinor } = require('./books-money-ops');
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
  contradicted: 'A later statement ({file}) was worked after this sign-off. Open it, then sign off again.',
  books_moved: 'Books changed since the sign-off: {a} apart from the statement',
  earlier_untied: 'An earlier month is signed with {a} unexplained',
  not_comparable: 'The books could not be compared with the statement (another currency)'
};
const WHY_ORDER = ['unexplained', 'contradicted', 'books_moved', 'earlier_untied'];
/** FABLE-1130C-01: a reason that names NO figure. A sign-off a later kept statement was worked after (entries accepted from that file's lines) is not reconciled, but the server cannot give that file's own difference
 *  (it has no statement parser), so no screen may print a money figure beside it: the statement view is the one place with the open items. Every door asks THIS, none compares the word. */
const namesNoFigure = (why) => why === 'contradicted';
/** the words of a reason with its figure or file laid in: {a} from the money text, {file} from the later statement's name; a reason the caller does not know falls back to words with no figure (never blank) */
function wordsOf(why, amountText, later) {
  const text = WHY_WORDS[why];
  if (!text) return 'This account is not reconciled';
  return text.replace('{a}', amountText == null ? '' : amountText).replace('{file}', later && later.name ? later.name : 'a kept file');
}
/** the reason a sign-off is not reconciled, in the order of WHY_ORDER, with the amount that goes with it: { reason, amount } (reason null = nothing to say) */
function reasonOf(carried, moved, earlierN, earlier, later) {
  if (carried > 0) return { reason: 'unexplained', amount: carried };
  /* contradicted only QUALIFIES a moved book: nothing moved = nothing to say (the arithmetic of books_moved is unchanged, nothing is excluded, nothing hidden) */
  if (moved > 0) return { reason: later ? 'contradicted' : 'books_moved', amount: moved };
  return earlierN > 0 ? { reason: 'earlier_untied', amount: earlier } : { reason: null, amount: 0 };
}
/** the status word: not_reconciled with a reason; not_comparable when the figures were read and could not be compared (a line in another currency), never reconciled by silence; else reconciled */
function statusWord(reason, unread) {
  if (reason) return 'not_reconciled';
  return unread ? 'not_comparable' : 'reconciled';
}
/** PATTERN PA (one fact, one writer; R8-01): the three figures a sign-off stores, read from its row HERE and nowhere else: the bank's closing, the books' figure signed, the carried remainder (absolute).
 *  The Home line, the Bank page's line and the trial balance's line all call these, so one screen cannot say 75 where another says 0. */
/* G-6 (bank 1201): a figure the row does not carry is null, never 0 (a projected row, e.g. the practice door's jsonb, has no closing_bank_minor; a real 0 stays 0). The sign-off table itself forbids null on a statement (b864). */
const figureOf = (value) => (value == null || value === '' ? null : Number(value));
const statementMinor = (row) => figureOf(row.closing_bank_minor);
const booksSignedMinor = (row) => figureOf(row.closing_books_minor);
const unexplainedMinor = (row) => Math.abs(Number(row.difference_minor || 0));
/** the later kept statement laid on a row by withMoved: { name, period_from, period_to }, or null */
const laterOf = (row) => (row.later_name ? { name: row.later_name, period_from: row.later_from || null, period_to: row.later_to || null } : null);
/** the status of ONE sign-off row (rows of LATEST_SQL laid with withMoved/MOVED_SQL): { status, why, apart_minor (the amount not reconciled, absolute), unexplained_minor, moved_minor, earlier_untied_n, earlier_untied_minor } */
function statusOfRow(row) {
  const movedKnown = row.moved_minor != null && row.moved_minor !== '',
    carried = unexplainedMinor(row),
    earlierN = Number(row.earlier_untied_n || 0),
    earlier = Math.abs(Number(row.earlier_untied_minor || 0));
  const later = laterOf(row);
  const { reason, amount } = reasonOf(carried, movedKnown ? Math.abs(Number(row.moved_minor)) : 0, earlierN, earlier, later);
  return { status: statusWord(reason, !!row.moved_read && !movedKnown), why: reason, apart_minor: amount, unexplained_minor: carried, moved_minor: movedKnown ? Math.abs(Number(row.moved_minor)) : null, moved_signed_minor: movedKnown ? Number(row.moved_minor) : null, earlier_untied_n: earlierN, earlier_untied_minor: earlier, later_statement: reason === 'contradicted' ? later : null };
}
/** the SQL columns every reader of the newest sign-off needs beside LATEST_SQL's own: moved_minor · earlier_untied_n · earlier_untied_minor. `alias` is the row's alias (it carries seq), `entityParam` the entity. One correlated read per row, no trial balance. */
const EARLIER_FROM = (alias, entityParam) =>
  `FROM (SELECT DISTINCT ON (o.period_to) o.difference_minor FROM bank_rec_log o JOIN bank_rec_log me ON me.entity_id = o.entity_id AND me.seq = ${alias}.seq WHERE o.entity_id = ${entityParam} AND o.kind = 'statement' AND ${Reopen.LIVE('o')} AND o.account_id = me.account_id AND o.period_to < me.period_to ORDER BY o.period_to DESC, o.seq DESC) q WHERE q.difference_minor <> 0`;
const MOVED_SQL = (alias, entityParam) =>
  `(SELECT CASE WHEN bool_and(li.currency = ms.currency) IS FALSE THEN NULL ELSE COALESCE(SUM(li.dr_minor - li.cr_minor), 0) - ms.closing_books_minor END::bigint FROM bank_rec_log ms JOIN journal_entry en ON en.entity_id = ms.entity_id AND en.posting_date <= ms.period_to JOIN journal_line li ON li.entry_id = en.entry_id AND li.entity_id = en.entity_id AND li.account_id = ms.account_id WHERE ms.entity_id = ${entityParam} AND ms.seq = ${alias}.seq GROUP BY ms.closing_books_minor) AS moved_minor, `
  + `(SELECT count(*)::int ${EARLIER_FROM(alias, entityParam)}) AS earlier_untied_n, `
  + `(SELECT COALESCE(sum(abs(q.difference_minor)), 0)::bigint ${EARLIER_FROM(alias, entityParam)}) AS earlier_untied_minor`;
/**
 * ⭐ ONE DEFINITION of "this accept mark still stands" (critic 30 Nov, hole A): an accept of a line with NO later accept or undo of the SAME line key in the SAME account and the SAME file (file_hash; both null counts as the same).
 * A line key is date|side|amount|ref, so the same line has the same key in two files and two accounts: an undo in the q2 file must not kill the accept of that line in the October file.
 * `m` is the alias of the mark row; the caller supplies its own entity/kind filter. Used by laterStatements and by bank-rec-log acceptedFromBankLineSql.
 */
const LIVE_ACCEPT = (m) => `${m}.act = 'accept' AND NOT EXISTS (SELECT 1 FROM bank_rec_log nx WHERE nx.entity_id = ${m}.entity_id AND nx.kind = 'mark' AND nx.account_id = ${m}.account_id AND nx.file_hash IS NOT DISTINCT FROM ${m}.file_hash AND nx.line_key = ${m}.line_key AND nx.act IN ('accept', 'undo') AND nx.seq > ${m}.seq)`;
/** the date a mark's line carries (its key starts YYYY-MM-DD|); null for a key without one (a re-open note), so it never falls inside a period */
const LINE_DATE = (m) => `(CASE WHEN ${m}.line_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[|]' THEN left(${m}.line_key, 10)::date END)`;
/**
 * FABLE-1130C-01: the kept statement a sign-off was overtaken by: per sign-off seq, the newest kept file (period_to, then id) of the SAME account, not the file the sign-off rests on (sha256 differs; both hashes present, else fail closed to books_moved),
 * that holds a LIVE accept mark (LIVE_ACCEPT) made AFTER the sign-off for a line DATED INSIDE the signed period (critic 30 Nov: the marked line's date, not the file's period: a card cycle with one November line never contradicts October,
 * and October lines never contradict a sign-off that ended in September). A file nobody worked on never contradicts.
 * One trip; Map(seq -> { name, period_from, period_to }); an empty Map while the statements box is not migrated.
 */
async function laterStatements(db, e, rows) {
  const seqs = (rows || []).map((row) => Number(row.seq)).filter(Number.isFinite);
  if (!seqs.length || !(await require('./schema').hasTable('bank_statement_file'))) return new Map();
  const found = await db.query(
    `SELECT s.seq, f.name, f.period_from::text AS period_from, f.period_to::text AS period_to
       FROM bank_rec_log s
       JOIN LATERAL (SELECT bf.id, bf.name, bf.period_from, bf.period_to FROM bank_statement_file bf
          WHERE bf.entity_id = s.entity_id AND bf.account_id = s.account_id AND s.file_hash IS NOT NULL AND bf.sha256 <> s.file_hash
            AND EXISTS (SELECT 1 FROM bank_rec_log m WHERE m.entity_id = s.entity_id AND m.account_id = s.account_id AND m.kind = 'mark' AND ${LIVE_ACCEPT('m')} AND m.file_hash = bf.sha256 AND m.seq > s.seq
                          AND ${LINE_DATE('m')} BETWEEN s.period_from AND s.period_to)
          ORDER BY bf.period_to DESC, bf.id DESC LIMIT 1) f ON true
      WHERE s.entity_id = $1 AND s.seq = ANY($2::bigint[]) AND ${Reopen.LIVE('s')}`,
    [e, seqs]
  );
  return new Map((found.rows || []).map((row) => [String(row.seq), row]));
}
/** the rows of LATEST_SQL with their moved_minor / earlier_untied_* laid on, in ONE trip (rows come back unchanged, figures null, while there are none) */
async function withMoved(db, e, rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return rows;
  const found = await db.query(`SELECT l.seq, ${MOVED_SQL('l', '$1')} FROM unnest($2::bigint[]) AS l(seq)`, [e, list.map((row) => row.seq)]);
  const bySeq = new Map((found.rows || []).map((row) => [String(row.seq), row]));
  const lateBySeq = await laterStatements(db, e, list);
  return rows.map((row) => {
    const own = row && bySeq.get(String(row.seq)), late = row && lateBySeq.get(String(row.seq));
    return own ? Object.assign({}, row, { moved_read: true, moved_minor: own.moved_minor, earlier_untied_n: own.earlier_untied_n, earlier_untied_minor: own.earlier_untied_minor }, late ? { later_name: late.name, later_from: late.period_from, later_to: late.period_to } : {}) : row;
  });
}
const SINCE_MAX = 10; /* how many entries the Bank page lists */
/** the entries that make up a difference since the sign-off (bankfix2, FABLE-1130-3): per account whose books moved, the entries made after the sign-off, dated on or before its day, touching that account (newest first, SINCE_MAX of them; since_n = how many). One trip for all accounts. */
async function laySinceItems(db, e, rows, accounts) {
  const moved = (rows || []).filter((row) => row && Number(row.moved_minor || 0) !== 0 && !row.later_name /* a contradicted sign-off lists no entries: they are the later statement's, its own page names them */);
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
  const st = statusOfRow(row), signed = booksSignedMinor(row), known = st.moved_signed_minor != null && signed != null && !!row.currency; /* CUR-1 D0: a row with no currency is not comparable, never read in the shop's */
  return {
    books_now_minor: known ? addMinor(signed, st.moved_signed_minor, row.currency) : null, moved_minor: namesNoFigure(st.why) ? null : st.moved_minor, moved_signed_minor: namesNoFigure(st.why) ? null : st.moved_signed_minor,
    stale: known && st.moved_signed_minor !== 0, status: st.status, why: st.why, ...(st.later_statement ? { later_statement: st.later_statement } : {}), apart_now_minor: namesNoFigure(st.why) ? null : st.apart_minor, earlier_untied_n: st.earlier_untied_n, earlier_untied_minor: st.earlier_untied_minor
  };
}
/** the ONE status object every door carries (practice client bank, Home card, the reader): { status, why, words ({a} template), moved_minor, moved_signed_minor } from an unexplainedOf answer; the moved figures only when ONE account is in play (never added across accounts) */
function statusSlice(sum) {
  const one = sum.accounts.length === 1 ? sum.accounts[0] : null;
  return { status: sum.status, why: sum.why, words: sum.why ? WHY_WORDS[sum.why] || null : null, later_statement: one ? one.later_statement || null : null, moved_minor: one && !namesNoFigure(sum.why) ? one.moved_minor : null, moved_signed_minor: one && !namesNoFigure(sum.why) ? one.moved_signed_minor : null };
}
/** one account in the reader's answer: its status figures, the later statement, and no moved or apart figure when the reason names none */
const accountLineOf = (row) => {
  const figure = (value) => (namesNoFigure(row.why) ? null : value);
  return { account_id: row.account_id, currency: row.currency, later_statement: row.later_statement || null, unexplained_minor: row.unexplained_minor, moved_minor: figure(row.moved_minor), moved_signed_minor: figure(row.moved_signed_minor), status: row.status, why: row.why, apart_minor: figure(row.apart_minor), earlier_untied_n: row.earlier_untied_n, earlier_untied_minor: row.earlier_untied_minor, to: row.to };
};
/** the one amount of the answer: the single currency's, null when there are several or a line names no figure */
const headlineOf = (single, lines) => (single && !lines.some((line) => namesNoFigure(line.why)) ? single.unexplained_minor : null);
/** the not-reconciled line per currency: the reason in WHY_ORDER, the amount (null for a reason that names no figure) and the later statement that overtook the sign-off */
function linesOf(list, sums) {
  const mine = (line) => list.filter((row) => row.currency === line.currency);
  return sums.filter((line) => line.unexplained_minor > 0 || mine(line).some((row) => namesNoFigure(row.why))).map((line) => {
    const why = WHY_ORDER.find((one) => mine(line).some((row) => row.why === one)) || 'unexplained';
    const late = mine(line).find((row) => namesNoFigure(row.why));
    return Object.assign(line, { why, unexplained_minor: namesNoFigure(why) ? null : line.unexplained_minor, later_statement: late ? late.later_statement : null });
  });
}
/** the unexplained amounts summed per currency (never across): [{ currency, unexplained_minor, to (the earliest period end) }] */
function sumByCurrency(list) {
  const by = new Map();
  for (const row of list) {
    if (!row.currency) continue; /* CUR-1 D0: no currency = not comparable, never added into a bucket (unexplainedOf marks the row) */
    const line = by.get(row.currency) || { currency: row.currency, unexplained_minor: 0, to: null };
    line.unexplained_minor = addMinor(line.unexplained_minor, row.unexplained_minor, row.currency);
    if (row.to && (!line.to || row.to < line.to)) line.to = row.to;
    by.set(row.currency, line);
  }
  return [...by.values()];
}
/** a day as YYYY-MM-DD: a `date` column is already text (db/index.js, pg type 1082); the ONE reader (books-engines.ymd) also reads a Date made in code by its calendar parts, never String(date) ("Sat Oct 31", R4-1) */
const dayOf = (v) => require('./books-engines').ymd(v) || null;
/**
 * walk AU-R5 P1 (b916): what a sign-off RESTED ON, said once for every reader. statement_end = the statement's last day as the device sent it (null: not recorded, every older row);
 * signed_to = the day the sign-off may claim = the earlier of period_to and statement_end (period_to alone where no end was recorded); open_lines = lines still open when signed (null: not counted).
 * evidence_words is the one sentence for a row that cannot prove its end or its lines; null when it can. Pure: a row in, three figures and a sentence out.
 */
const NOT_RECORDED = 'the last day of the statement was not recorded';
const NOT_COUNTED = 'lines still open were not counted';
function evidenceFields(row) {
  const end = row.statement_to ? dayOf(row.statement_to) : null,
    to = dayOf(row.period_to),
    open = row.open_lines == null ? null : Number(row.open_lines);
  const words = [end ? null : NOT_RECORDED, open === null ? NOT_COUNTED : null].filter(Boolean).join(' · ');
  return { statement_end: end, signed_to: end && to && end < to ? end : to, open_lines: open, evidence_words: words || null, legacy_difference_minor: Reopen.legacyDifferenceOf(row) /* signed with a difference before rule 4: the fact, the web says it */ };
}
/** the unexplained difference of the latest signed statements (rows of LATEST_SQL): per account, per currency, and the single-currency headline when there is one currency only.
 * by_currency is the amount NOT RECONCILED (bankfix2): the carried difference, else how far the books moved since the sign-off, else an earlier month's difference; `why` on each line says which (WHY_WORDS carries the sentence). */
function unexplainedOf(rows) {
  const list = (rows || []).filter(Boolean).map((row) => Object.assign({ account_id: row.account_id || null, to: evidenceFields(row).signed_to, currency: row.currency || null }, statusOfRow(row))).map((row) => (row.currency ? row : Object.assign(row, { status: 'not_comparable', why: null }))); /* CUR-1 D0: a row with no currency is never added into a bucket (sumByCurrency skips it), so it reads not_comparable */
  /* FABLE-1130C-01: a contradicted sign-off adds NO figure to a sum (the server cannot give that account's difference); its line says so with the later statement and a null amount, never a 0 or a moved figure */
  const sums = sumByCurrency(list.map((row) => Object.assign({}, row, { unexplained_minor: namesNoFigure(row.why) ? 0 : row.apart_minor })));
  const lines = linesOf(list, sums), single = sums.length === 1 ? sums[0] : null;
  const dates = list.map((row) => row.to).filter(Boolean).sort();
  return {
    accounts: list.map(accountLineOf),
    by_currency: lines,
    currency: single ? single.currency : null,
    unexplained_minor: headlineOf(single, lines),
    why: lines.length ? lines[0].why : list.some((row) => row.status === 'not_comparable') ? 'not_comparable' : null,
    status: lines.length ? 'not_reconciled' : list.some((row) => row.status === 'not_comparable') ? 'not_comparable' : 'reconciled',
    to: dates[0] || null,
    count: list.length
  };
}
module.exports = { dayOf, evidenceFields, sumByCurrency, figureOf, accountLineOf, headlineOf, linesOf, namesNoFigure, wordsOf, laterStatements, LIVE_ACCEPT, statementMinor, booksSignedMinor, unexplainedMinor, statusSlice, statusOfRow, MOVED_SQL, WHY_WORDS, WHY_ORDER, withMoved, laySinceItems, booksFields, unexplainedOf };
