// @stage tested
// CALLED BY lib/bank-batch-route.js (the doors) and lib/bank-batch-run.js (the loop) · lib/bank-statement-undo.js (runningOf)
// @stage-note [BOOKS · BANK] A kept statement the SERVER works through. Off unless BOOKS_BANK_BATCH=1 and b992 has run.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-batch.js - batch upload: what is kept and what is read (the owner, 30 Dec 2026).
 * OWNS      isOn() · linesOfFile(handle, entity, fileId, ledger, setting) · create(req, entity, body) · list(handle, entity, asked, seat) · setState(handle, entity, id, act, seat) · firmSeat(req) · runningOf(handle, entity, fileId)
 * FLOW      a kept file id ──▶ the SERVER reads the bytes with the one reader and the column map kept with the file ──▶ one row a line, keyed by the one line key ──▶ the loop answers them
 * ⭐ THE PAGE SENDS NO FIGURE: the lines that are posted are the lines in the kept file.
 * ⭐ THE COUNTS ARE READ, NEVER KEPT: added + already there + waiting + still to come = the file's lines, also after an entry is taken back or a waiting line is answered on the Bank page.
 * OWNER     cb-finance
 * RISK      money (what is queued here is posted by the loop)
 */
const Schema = require('./schema');

const MOST_LINES = 10000;
const MOST_OPEN_SHOWN = 50;
const FINISHED_SHOWN = 6;

const refused = (message, code, status) => Object.assign(new Error(message), { code, status, batch: true });

const BATCH_REASONS = {
  NO_RULE: 'No rule posts this line: answer it on the Bank page.',
  RULES_OFF: 'Rules do not post here: answer it on the Bank page.',
  TAKEN_BACK: 'Posted once and taken back: answer it on the Bank page.',
  REPEATED: 'The same line is in this file more than once and another statement covers these days: check it on the Bank page.',
  FAILED: 'This line could not be added after three tries: add it on the Bank page.'
};

/** the sentence of one waiting line's reason: the batch's own, then the rules' */
const sentenceFor = (reason) => BATCH_REASONS[reason] || require('./bank-rules-post').WAITS[reason] || BATCH_REASONS.NO_RULE;

/** is batch upload switched on for this server and this database? */
async function isOn() {
  return process.env.BOOKS_BANK_BATCH === '1' && (await Schema.hasTable('bank_batch'));
}

/** the kept file's row and its text; refused in words when it is not this account's or cannot be opened */
async function keptText(handle, entity, fileId, ledger) {
  const row = (await handle.query('SELECT id::text AS id, name, currency, attachment_id, layout_text FROM (SELECT f.id, f.name, f.currency, f.attachment_id, to_jsonb(f) ->> \'layout\' AS layout_text FROM bank_statement_file f WHERE f.id = $1 AND f.entity_id = $2 AND f.account_id = $3) x', [fileId, entity, ledger.account_id])).rows[0];
  if (!row) throw refused('That statement is not one kept for this bank account. Nothing was started.', 'NOT_FOUND', 404);
  const file = await require('./storage').getBlob(row.attachment_id, entity);
  if (!file || file.data == null) throw refused('The kept file could not be opened. Nothing was started; try again in a minute.', 'FILE_NOT_OPENED', 503);
  return Object.assign(row, { text: Buffer.isBuffer(file.data) ? file.data.toString('utf8') : String(file.data), layout: row.layout_text ? JSON.parse(row.layout_text) : {} });
}

/** why a kept line's amount cannot be posted, or null: the file never gave it, or gave it below zero (money out and money in are each 0 or more) */
function amountFault(line) {
  if (line.amount_missing) return 'no amount on this line';
  const { signMinor } = require('./books-money-ops');
  const out = signMinor(line.debit_minor),
    into = signMinor(line.credit_minor);
  return Math.min(out, into) < 0 ? 'an amount below zero' : null;
}

/** a row the reader could not take, or whose amount is missing or below zero, is said and nothing is started: it is never read as zero and never dropped quietly */
function saysEveryRow(parsed) {
  const faults = parsed.lines.map((line, at) => ({ row: line.row || at + 1, why: amountFault(line) })).filter((one) => one.why);
  const lost = (parsed.skipped || []).concat(faults);
  if (!lost.length) return;
  const more = lost.length > 1 ? ' ' + (lost.length - 1) + ' more like it.' : '';
  throw refused('Row ' + lost[0].row + ': ' + lost[0].why + '.' + more + ' Nothing was started. Put the file right and choose it again.', 'BOOKS_REFUSED', 422);
}

/** the money lines of a kept file as the books read them → { file, lines: [{ n, ref, date, side, amount_minor, description, reference }] } */
async function linesOfFile(handle, entity, fileId, ledger, setting) {
  const file = await keptText(handle, entity, fileId, ledger);
  const country = require('./books').packOf(setting).country;
  const parsed = require('./bank-recon').parse(file.text, { format: 'auto', preset: file.layout.preset, mapping: file.layout.columns, country });
  if (!parsed || !parsed.ok) throw refused('The server could not read the lines of this file. Open it on the Bank page and check its columns, then start again.', 'BOOKS_REFUSED', 422);
  saysEveryRow(parsed);
  const refs = require('./bank-project').refsOf(parsed.lines, ledger.code, parsed.lines);
  const { isZeroMinor } = require('./books-money-ops');
  const lines = parsed.lines.map((line, at) => ({
    ref: refs[at], date: line.date, side: line.debit_minor ? 'out' : 'in', amount_minor: line.debit_minor || line.credit_minor || 0,
    description: String(line.narration || '').slice(0, 500), reference: String(line.ref || '').slice(0, 140)
  })).filter((line) => !isZeroMinor(line.amount_minor)); /* a zero here is one the file states (0.00): no money moved, nothing to post; a missing or negative amount was refused above */
  return { file, lines: lines.map((line, at) => Object.assign({ n: at + 1 }, line)) };
}

/** the batch and its lines, in the caller's one transaction */
async function insert(handle, entity, batch, lines) {
  const made = (await handle.query(
    `INSERT INTO bank_batch (entity_id, account_id, account_code, currency, file_id, file_name, total_lines, by_id, by_name, grant_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text AS id`,
    [entity, batch.account_id, batch.account_code, batch.currency, batch.file_id, batch.file_name, lines.length, batch.by_id, batch.by_name, batch.grant_id])).rows[0];
  const column = (name) => lines.map((line) => line[name]);
  await handle.query(
    `INSERT INTO bank_batch_line (entity_id, batch_id, currency, n, ref, line_date, side, amount_minor, description, reference)
     SELECT $1, $2, $10, * FROM unnest($3::int[], $4::text[], $5::date[], $6::text[], $7::bigint[], $8::text[], $9::text[])`,
    [entity, made.id, column('n'), column('ref'), column('date'), column('side'), column('amount_minor'), column('description'), column('reference'), batch.currency]);
  return made.id;
}

/** POST /bank/batches { account, file_id } → { id, total }: the person must be one whose own entries post (the same question the loop asks again at every line) */
async function create(req, entity, body) {
  const asked = body || {};
  if (Object.keys(asked).some((name) => !['account', 'file_id'].includes(name)) || typeof asked.account !== 'string' || !require('./bank-statement-undo').fileIdOf({ statement_file_id: asked.file_id })) throw refused('Send { account, file_id }.', 'UNKNOWN_FIELD', 400);
  const real = req.realIdentity || req.identity || {};
  const starter = { auto_by: real.identity_id, auto_grant_id: req.acting_for_grant || null };
  return require('../db').withEntity(entity, async (handle) => {
    if (!(await require('./bank-rules-post').stillAllowed(handle, entity, starter))) throw refused('Your entries do not post by themselves here, so a batch cannot run for you. Add the lines on the Bank page. Nothing was started.', 'RULES_MAY_NOT_POST', 403);
    const ledger = (await require('./books-store').accounts(handle, entity)).find((account) => account.code === asked.account);
    if (!ledger) throw refused('That bank account is not in this book. Nothing was started.', 'BOOKS_NOT_FOUND', 404);
    const { file, lines } = await linesOfFile(handle, entity, asked.file_id, ledger, req.books);
    const currency = require('./books').curOf(req.books);
    if (file.currency !== currency) throw refused('That file is not in the book\'s currency. Nothing was started.', 'CURRENCY_MISMATCH', 409);
    if (!lines.length) throw refused('There are no money lines in that file.', 'BOOKS_REFUSED', 422);
    if (lines.length > MOST_LINES) throw refused('That file has more than ' + MOST_LINES + ' lines. Load a shorter period. Nothing was started.', 'BOOKS_REFUSED', 422);
    try {
      const id = await insert(handle, entity, { account_id: ledger.account_id, account_code: ledger.code, currency, file_id: file.id, file_name: file.name, by_id: starter.auto_by, by_name: real.display_name || null, grant_id: starter.auto_grant_id }, lines);
      return { id, total: lines.length };
    } catch (failure) {
      if (failure.code === '23505') throw refused('This statement has a batch that is not finished, so a second one was not started.', 'BATCH_ALREADY_RUNNING', 409);
      throw failure;
    }
  });
}

/** where each line stands NOW, read from the line and the books: an entry taken back waits again; a waiting line answered on the Bank page has moved over */
const effectiveSql = (claims) => `SELECT l.batch_id, l.side, l.amount_minor, l.reason, l.line_date,
    CASE WHEN l.state = 'todo' THEN 'todo'
         WHEN l.entry_id IS NOT NULL AND EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id) THEN 'wait'
         ${claims ? "WHEN l.state = 'wait' AND h.bank_line IS NOT NULL THEN CASE WHEN h.accepted THEN 'there' ELSE 'added' END" : ''}
         ELSE l.state END AS stands
  FROM bank_batch_line l ${claims ? 'LEFT JOIN books_bank_line h ON h.entity_id = l.entity_id AND h.bank_line = l.ref' : ''}
  WHERE l.entity_id = $1 AND l.batch_id = ANY($2::uuid[])`;

/** one grouped row of the read, added into its batch's figures */
function addFigures(figures, row) {
  figures[row.stands] += row.n;
  if (row.stands === 'added') figures.amount_minor = Number(row.out_minor); /* money out only: rules post nothing else, and in and out are never added together */
  if (row.stands !== 'wait') return;
  const month = String(row.first_day || '').slice(0, 7), reason = row.reason || 'TAKEN_BACK';
  if (month && (!figures.wait_month || month < figures.wait_month)) figures.wait_month = month; /* where the Bank page opens to answer them */
  figures.reasons.push({ reason, lines: row.n, why: sentenceFor(reason) });
}

/** the figures of some batches, one read: batch id → { added, there, wait, todo, amount_minor, reasons } */
async function figuresOf(handle, entity, ids) {
  const claims = await Schema.hasTable('books_bank_line');
  const found = ids.length ? (await handle.query(
    `SELECT batch_id::text AS id, stands, CASE WHEN stands = 'wait' THEN reason END AS reason, count(*)::int AS n, min(line_date)::text AS first_day,
            COALESCE(sum(amount_minor) FILTER (WHERE side = 'out'), 0)::text AS out_minor
       FROM (${effectiveSql(claims)}) e GROUP BY 1, 2, 3`, [entity, ids])).rows : [];
  const by = new Map(ids.map((id) => [id, { added: 0, there: 0, wait: 0, todo: 0, amount_minor: 0, reasons: [], wait_month: null }]));
  for (const row of found) addFigures(by.get(row.id), row);
  return by;
}

const COLS = `id::text AS id, account_id::text AS account_id, account_code, currency, source, file_id::text AS file_id, file_name, total_lines AS total, state, why, by_name, by_id::text AS by_id, grant_id::text AS grant_id, created_at, finished_at, (lease_until > now()) AS busy`;

/** how many batches of each kind there are, over all of them, not only the rows on show → { all, open, wait, finished } */
async function countsOf(handle, entity) {
  const rows = (await handle.query('SELECT id::text AS id, state FROM bank_batch WHERE entity_id = $1', [entity])).rows;
  const figures = await figuresOf(handle, entity, rows.map((row) => row.id));
  const done = rows.filter((row) => row.state === 'finished' || row.state === 'stopped');
  const waiting = done.filter((row) => row.state === 'finished').filter((row) => figures.get(row.id).wait > 0).length;
  return { all: rows.length, open: rows.length - done.length, wait: waiting, finished: done.length - waiting };
}

/** every unfinished batch, then one page of the finished ones, newest first → { rows, running, finished_total, page, limit }; for a firm each row says whether it may steer it */
async function list(handle, entity, asked, seat) {
  const posts = seat ? await maySteer(handle, entity, seat) : false;
  const limit = Math.min(Math.max(Number(asked.limit) || FINISHED_SHOWN, 1), 100);
  const page = Math.max(Number(asked.page) || 1, 1);
  const open = (await handle.query(`SELECT ${COLS} FROM bank_batch WHERE entity_id = $1 AND state IN ('running', 'paused') ORDER BY created_at DESC LIMIT ${MOST_OPEN_SHOWN}`, [entity])).rows;
  const done = (await handle.query(`SELECT ${COLS}, count(*) OVER ()::int AS all_finished FROM bank_batch WHERE entity_id = $1 AND state IN ('finished', 'stopped') ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [entity, limit, (page - 1) * limit])).rows;
  const rows = open.concat(done);
  const figures = await figuresOf(handle, entity, rows.map((row) => row.id));
  const chart = await require('./books-store').accounts(handle, entity);
  const names = new Map(chart.map((account) => [String(account.account_id), account.name]));
  const { isBankLedger } = require('./cash-roles');
  return {
    accounts: chart.filter((account) => !account.is_group && isBankLedger(chart, account)).map((account) => ({ code: account.code, name: account.name })),
    ...(seat ? { may_start: posts } : {}), /* a firm is told whether an upload of its own would be taken, so the page offers nothing the server refuses */
    counts: await countsOf(handle, entity),
    rows: rows.map((row) => { const out = Object.assign({}, row, figures.get(row.id), { account_name: names.get(row.account_id) || row.account_code }); delete out.all_finished; out.by_owner = row.by_id === entity; delete out.by_id; delete out.grant_id; if (seat) out.steer = posts && row.grant_id === seat.auto_grant_id; return out; }),
    running: open.filter((row) => row.state === 'running').length,
    finished_total: done.length ? done[0].all_finished : 0,
    page,
    limit
  };
}

/** an accountant's firm as the caller → { auto_by, auto_grant_id }; null for the business's own people, who steer any upload */
const firmSeat = (req) => (req.acting_for_grant ? { auto_by: (req.realIdentity || req.identity || {}).identity_id, auto_grant_id: req.acting_for_grant } : null);
/** may this firm steer uploads at all: the same posting terms as starting one, asked now */
const maySteer = (handle, entity, seat) => require('./bank-rules-post').stillAllowed(handle, entity, seat);

/** pause or go on; a finished batch is left as it is → { id, state }. A firm reaches only an upload its own live access started; any other reads as not there */
async function setState(handle, entity, id, act, seat) {
  if (seat && !((await maySteer(handle, entity, seat)) && (await handle.query('SELECT 1 FROM bank_batch WHERE entity_id = $1 AND id = $2 AND grant_id = $3', [entity, id, seat.auto_grant_id])).rows.length)) throw refused('That upload was not found here. Nothing was changed.', 'NOT_FOUND', 404);
  if (act === 'stop') return stop(handle, entity, id);
  if (!['pause', 'go'].includes(act)) throw refused('Send { act: pause }, { act: go } or { act: stop }.', 'UNKNOWN_FIELD', 400);
  const row = (await handle.query(`UPDATE bank_batch SET state = $3, why = NULL WHERE entity_id = $1 AND id = $2 AND state IN ('running', 'paused') RETURNING id::text AS id, state`, [entity, id, act === 'go' ? 'running' : 'paused'])).rows[0];
  if (!row) throw refused('No unfinished upload like that was found here. Nothing was changed.', 'NOT_FOUND', 404);
  return row;
}

/**
 * "Stop this upload", for a paused batch or one with lines waiting: what is in the books stays (each with its own Undo), the rest is let go, the batch stays listed as stopped and the same file may be loaded again.
 * No line is written: the counts are still read from the lines and the books.
 */
async function stop(handle, entity, id) {
  const now = (await handle.query('SELECT state FROM bank_batch WHERE entity_id = $1 AND id = $2 FOR UPDATE', [entity, id])).rows[0];
  if (!now) throw refused('That upload was not found here. Nothing was changed.', 'NOT_FOUND', 404);
  if (now.state === 'running') throw refused('Pause it first, then stop it.', 'BATCH_CANNOT_STOP', 409);
  const may = now.state === 'paused' || (now.state === 'finished' && (await figuresOf(handle, entity, [id])).get(id).wait > 0);
  if (!may) throw refused('This upload is finished. There is nothing to stop.', 'BATCH_CANNOT_STOP', 409);
  return (await handle.query(`UPDATE bank_batch SET state = 'stopped', finished_at = now(), why = NULL WHERE entity_id = $1 AND id = $2 RETURNING id::text AS id, state`, [entity, id])).rows[0];
}

/** is a batch of this kept file still adding lines? ("Undo this statement" waits for it) */
async function runningOf(handle, entity, fileId) {
  if (!(await Schema.hasTable('bank_batch'))) return false;
  return (await handle.query(`SELECT 1 FROM bank_batch WHERE entity_id = $1 AND file_id = $2 AND state = 'running'`, [entity, fileId])).rows.length > 0;
}

module.exports = { isOn, linesOfFile, create, list, figuresOf, setState, firmSeat, runningOf, refused, MOST_LINES };
