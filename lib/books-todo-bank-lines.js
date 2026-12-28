// FLOW      the kept statement files + the newest count each page stored ──▶ signed days left out ──▶ ONE To do row, the same on Home, To do and every device
// @stage tested
// OWNS      lineCounts(handle, entity, setting?) · parkedOf(items) · openOf(files, spans) · addBankLines(addRow, counts): the To do's row `bank_lines`.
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
 * A PARKED line has an entry (into Suspense), so no file count holds it, yet it is still to answer: lib/books-suspense.itemsAsAt (the one reader of Suspense) adds it until the park is cleared or reversed.
 * A file no page has counted is SAID ("not counted yet"), never taken as 0. A file is signed when the account's sign-offs together cover its days with no gap (the Bank page's own rule, bkhDaysCovered).
 */
const DAY_MS = 86400000;
const dayMs = (iso) => Date.parse(iso + 'T00:00:00Z');

/** are the days from..to covered by these sign-off spans together, with no gap */
function covered(spans, from, to) {
  let next = dayMs(from);
  spans.map((span) => ({ from: dayMs(span.from || span.to), to: dayMs(span.to) })).sort((a, b) => a.from - b.from)
    .forEach((span) => { if (span.from <= next && span.to >= next) next = span.to + DAY_MS; });
  return next > dayMs(to);
}

/** files [{ account_id, from, to, open_lines }] and signed spans [{ account_id, from, to }] → { open, uncounted, accounts: [{ account_id, open_lines, uncounted }] } over the unsigned files */
function openOf(files, spans) {
  const accounts = new Map();
  files.filter((file) => !covered(spans.filter((span) => span.account_id === file.account_id), file.from, file.to)).forEach((file) => {
    const one = accounts.get(file.account_id) || { account_id: file.account_id, open_lines: 0, uncounted: 0 };
    if (file.open_lines === null || file.open_lines === undefined) one.uncounted += 1;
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
const countsColumns = (entity) => `(SELECT json_agg(x) FROM (SELECT f.account_id, f.period_from::text AS "from", f.period_to::text AS "to", f.sha256,
        (SELECT ${require('./bank-statement-file').NEWEST_OPEN_LINES} FROM bank_statement_file_event v WHERE v.entity_id = f.entity_id AND v.file_id = f.id) AS open_lines
        FROM bank_statement_file f WHERE f.entity_id = ${entity} ORDER BY f.period_from DESC, f.seq DESC LIMIT 500) x) AS files,
      (SELECT json_agg(y) FROM (${require('./bank-rec-reopen').signedSpansSql(entity)}) y) AS signed`;

/** open Suspense items that came from a statement line → [{ account_id, parked_lines }] (the account is the bank ledger the park moved) */
function parkedOf(items) {
  const accounts = new Map();
  items.filter((item) => item.open_minor !== 0 && /^bank:/.test(String(item.line))).forEach((item) => {
    const id = (item.accounts || [])[0] || null;
    accounts.set(id, (accounts.get(id) || 0) + 1);
  });
  return [...accounts.entries()].map(([id, lines]) => ({ account_id: id, parked_lines: lines }));
}

/** the parked lines, from the one reader of Suspense, over all postings (so a clear dated ahead answers its line) */
async function readParked(handle, entity, setting) {
  const Books = require('./books');
  const chart = await Books.chartOf(handle, entity);
  const answer = await require('./books-suspense').itemsAsAt(handle, entity, chart.chart, '9999-12-31', Books.curOf(setting));
  return parkedOf(answer.items);
}

/** the parked lines laid onto the file counts, one row an account */
function withParked(counts, parked) {
  counts.parked = 0;
  for (const one of parked) {
    const held = counts.accounts.find((account) => account.account_id === one.account_id);
    if (held) held.parked_lines = one.parked_lines;
    else counts.accounts.push({ account_id: one.account_id, open_lines: 0, uncounted: 0, parked_lines: one.parked_lines });
    counts.parked += one.parked_lines; /* sum-ok: a count of lines, not money */
  }
  return counts;
}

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

/** the same read counted per account over the unsigned files, and (given the shop's setting) the parked lines; null as above */
async function lineCounts(handle, entity, setting) {
  const kept = await readCounts(handle, entity);
  if (!kept) return null;
  const counts = openOf(kept.files, kept.signed);
  return setting ? withParked(counts, await readParked(handle, entity, setting)) : counts;
}

/** the lines to answer, in sentences: the open ones, then the parked ones */
function linesSaid(counts) {
  const said = [];
  if (counts.open) said.push((counts.open === 1 ? '1 bank line is' : counts.open + ' bank lines are') + ' still to answer.');
  if (counts.parked) said.push((counts.parked === 1 ? '1 bank line is' : counts.parked + ' bank lines are') + ' parked in Suspense.');
  return said;
}

/** the row's sentence: the lines open, the lines parked, the files nobody has counted */
function wordsOf(counts) {
  const statements = counts.uncounted === 1 ? '1 statement has' : counts.uncounted + ' statements have';
  const said = linesSaid(counts);
  if (!said.length) return statements + ' lines not counted yet. Open Bank and read ' + (counts.uncounted === 1 ? 'it' : 'them') + '.';
  if (counts.uncounted) said.push(statements + ' lines not counted yet.');
  return said.join(' ') + ' Open Bank and answer them.';
}

/** the To do's row; with nothing open or parked and every file counted there is none */
function addBankLines(addRow, counts) {
  if (!counts) return;
  const toAnswer = counts.open + (counts.parked || 0);
  if (!toAnswer && !counts.uncounted) return;
  addRow('bank_lines', toAnswer || counts.uncounted, wordsOf(counts), { label: 'Open Bank', screen: 'bank', call: 'GET /api/books/bank/statement-files' }, counts.accounts);
}
module.exports = { covered, parkedOf, openOf, countsColumns, readCounts, lineCounts, addBankLines };
