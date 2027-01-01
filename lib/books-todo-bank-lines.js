// FLOW      the kept statement files + the newest count each page stored ──▶ signed days left out ──▶ ONE To do row, the same on Home, To do and every device
// @stage tested
// OWNS      lineCounts · openOf(files, spans) · addBankLines(addRow, counts): the To do's row `bank_lines`.
// CALLED BY lib/books-todo.js (todo and its facts read).
// CARD      16-finance/books-todo
// ID        FIN-218
// OWNER     cb-finance
// RISK      money (reads only: a count of lines, nothing posts)
'use strict';
/**
 * lib/books-todo-bank-lines.js — THE OPEN BANK LINES, COUNTED IN ONE PLACE (FIN-218).
 *
 * The page that has read a statement stores how many of its lines have no entry (bank_statement_file_event, 'counted'; lib/bank-statement-file noteLines). This reads the newest count
 * of every kept file that is not signed off and adds them over the accounts. Nothing is computed from the statement itself here.
 * A line parked in Suspense is answered for the bank; Suspense has its own To do row (lib/books-todo-suspense).
 * A file no page has counted is SAID ("not counted yet"), never taken as 0. A file is signed when the account's sign-offs together cover its days with no gap (the Bank page's own rule, bkhDaysCovered).
 */
const DAY_MS = 86400000;
const dayMs = (iso) => Date.parse(iso + 'T00:00:00Z');

/** are the days from..to covered by these sign-off spans together, with no gap. Signed belongs to the statement that was signed (Athi 1 Jan 2027): given the kept statement (added_at, sha256), a sign-off made before it was added does not reach it, unless the sign-off holds its own fingerprint (a time that cannot be read reaches, as before) */
const sameFile = (span, file) => !!(file.sha256 && span.file_hash && String(file.sha256).startsWith(span.file_hash));
function covered(spans, from, to, file) {
  let next = dayMs(from);
  spans.filter((span) => !file || sameFile(span, file) || !(Date.parse(span.signed_at) < Date.parse(file.added_at))).map((span) => ({ from: dayMs(span.from || span.to), to: dayMs(span.to) })).sort((a, b) => a.from - b.from)
    .forEach((span) => { if (span.from <= next && span.to >= next) next = span.to + DAY_MS; });
  return next > dayMs(to);
}

/** files [{ account_id, from, to, open_lines }] and signed spans [{ account_id, from, to }] → { open, uncounted, accounts: [{ account_id, open_lines, uncounted }] } over the unsigned files */
function openOf(files, spans) {
  const accounts = new Map();
  files.filter((file) => !covered(spans.filter((span) => span.account_id === file.account_id), file.from, file.to, file)).forEach((file) => {
    const one = accounts.get(file.account_id) || { account_id: file.account_id, open_lines: 0, uncounted: 0 };
    if (file.behind || file.open_lines === null || file.open_lines === undefined) one.uncounted += 1; /* behind the books = not counted */
    else one.open_lines += Number(file.open_lines); /* sum-ok: a count of lines, not money */
    accounts.set(file.account_id, one);
  });
  const list = [...accounts.values()].filter((one) => one.open_lines > 0 || one.uncounted > 0);
  const counts = { open: 0, uncounted: 0, accounts: list };
  for (const one of list) {
    counts.open += one.open_lines;
    counts.uncounted += one.uncounted;
  }
  return counts;
}

/** the two columns the count is made from (files, signed), written once: lineCounts reads them for one shop, the firm's bank facts splice them per client (`entity` = a $n) */
const countsColumns = (entity) => `(SELECT json_agg(x) FROM (SELECT f.account_id, f.period_from::text AS "from", f.period_to::text AS "to", f.sha256, f.created_at AS added_at,
        (SELECT ${require('./bank-statement-file').NEWEST_OPEN_LINES} FROM bank_statement_file_event v WHERE v.entity_id = f.entity_id AND v.file_id = f.id) AS open_lines, ${require('./bank-statement-file').countBehindSql('f')} AS behind
        FROM bank_statement_file f WHERE f.entity_id = ${entity} ORDER BY f.period_from DESC, f.seq DESC LIMIT 500) x) AS files,
      (SELECT json_agg(y) FROM (${require('./bank-rec-reopen').signedSpansSql(entity)}) y) AS signed`;

/** one read: the kept files with their newest count, and the live sign-offs; null before the migrations that keep them */
async function readCounts(handle, entity) {
  const schema = require('./schema');
  if (!(await schema.hasColumn('bank_statement_file_event', 'open_lines')) || !(await schema.hasTable('bank_rec_log'))) return null;
  const found = await handle.query(
    `SELECT ${countsColumns('$1')}`,
    [entity]
  );
  const row = (found.rows && found.rows[0]) || {};
  return { files: row.files || [], signed: row.signed || [] };
}

/** the same read counted per account over the unsigned files; null as above */
async function lineCounts(handle, entity) {
  const kept = await readCounts(handle, entity);
  return kept ? openOf(kept.files, kept.signed) : null;
}

/** the row's sentence: the lines open, the files nobody has counted */
function wordsOf(counts) {
  const lines = counts.open === 1 ? '1 bank line is' : counts.open + ' bank lines are';
  const statements = counts.uncounted === 1 ? '1 statement has' : counts.uncounted + ' statements have';
  if (!counts.open) return statements + ' lines not counted yet. Open Bank and read ' + (counts.uncounted === 1 ? 'it' : 'them') + '.';
  const also = counts.uncounted ? ' ' + statements + ' lines not counted yet.' : '';
  return lines + ' still to answer.' + also + ' Open Bank and answer them.';
}

/** the To do's row; with nothing open and every file counted there is none */
function addBankLines(addRow, counts) {
  if (!counts || (!counts.open && !counts.uncounted)) return;
  addRow('bank_lines', counts.open || counts.uncounted, wordsOf(counts), { label: 'Open Bank', screen: 'bank', call: 'GET /api/books/bank/statement-files' }, counts.accounts);
}
/**
 * RW1-04/23/24 (26 Nov): the bank's unexplained difference is one thing that needs the owner, said once: the SAME read the Bank home and the Home Bank card use (bank-rec-log.unexplained,
 * the newest signed run per account, the absolute remainder), in the Bank page's words: "A$354.32 unexplained". By currency, never added across (CUR-1).
 */
function addBankUnexplained(addRow, unexplained) {
  const lines = (unexplained && unexplained.by_currency) || [];
  if (!lines.length) return;
  /* the sentence carries no figure: the page draws the amount itself in the money unit, in the Bank page's words ("A$354.32 unexplained"); `items` carry the minor units and the currency */
  addRow('bank_unexplained', 1, 'The bank statement leaves a difference nobody has explained. Open Bank and answer the lines, or sign off with the reason.', { label: 'Open Bank', screen: 'bank', call: 'GET /api/books/bank/statement-files' }, lines.map((line) => ({ currency: line.currency, why: line.why, later_statement: line.later_statement || null, unexplained_minor: line.unexplained_minor, to: line.to })));
}
module.exports = { covered, openOf, countsColumns, readCounts, lineCounts, addBankLines, addBankUnexplained };
