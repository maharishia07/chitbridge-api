// @stage tested
// CALLED BY server.js (start() at boot) · tests call tick()
// @stage-note [BOOKS · BANK] The server's loop through a batch: it goes on when the page is closed and takes up again after a restart.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-batch-run.js - the loop that answers the lines of a batch
 * OWNS      tick() · start() · stop()
 * FLOW      shops with a running batch, longest waiting first ──▶ claim ONE batch of a shop by a lease (at most 2 leases in all, counted in the database) ──▶ up to 25 lines, one after another:
 *           the starter's right asked again → in the books by its own key? → signed month → a switched-on rule (lib/bank-rules-post oneLine, the one posting path) → otherwise it waits
 * ⭐ ONCE: an added line is marked in the SAME transaction as its entry, and the entry's own key refuses a second one. After a stop the loop takes the lines still "todo".
 * ⭐ NEVER A TOKEN: the person and grant are kept with the batch and asked about again at every line.
 * ⭐ PAGES FIRST: the loop stops between lines when the database pool is busy (the same test as the books reconciler).
 * OWNER     cb-finance
 * RISK      money (entries nobody presses for one by one)
 */
const Batch = require('./bank-batch');
const log = require('./logger');

const MOST_AT_ONCE = 2;
const LINES_A_TURN = 25;
const LEASE = "interval '30 seconds'"; /* renewed at every line: a server that died holds its batch no longer than this */
const MOST_TRIES = 3;
const EVERY_MS = 2000;
const SOON_MS = 25;

const seam = {
  busy: () => require('./books-reconcile')._D.busy(),
  withEntity: (shop, fn) => require('../db').withEntity(shop, fn),
  shops: async () => (await require('../db').query('SELECT entity_id::text AS entity_id FROM ops.f_bank_batches_due()')).rows.map((row) => row.entity_id)
};

/** how many batches any server holds now; asked under one lock, so two servers cannot both take the last place */
async function leasesHeld(shops) {
  let held = 0;
  for (const shop of shops) held += await seam.withEntity(shop, async (handle) => (await handle.query('SELECT count(*)::int AS n FROM bank_batch WHERE entity_id = $1 AND lease_until > now()', [shop])).rows[0].n);
  return held;
}

/** one batch of this shop, when the shop has none in hand → the row, or null */
async function claim(shop) {
  return seam.withEntity(shop, async (handle) => {
    await handle.query("SELECT pg_advisory_xact_lock(hashtext('bank-batch-claim'))");
    const taken = await handle.query(
      `UPDATE bank_batch SET lease_until = now() + ${LEASE}, turn_at = now()
        WHERE entity_id = $1 AND id = (SELECT id FROM bank_batch WHERE entity_id = $1 AND state = 'running' AND NOT EXISTS (SELECT 1 FROM bank_batch o WHERE o.entity_id = $1 AND o.lease_until > now())
                                        ORDER BY COALESCE(turn_at, created_at), id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id::text AS id, account_id::text AS account_id, account_code, currency, file_id::text AS file_id, by_id::text AS by_id, by_name, grant_id::text AS grant_id`, [shop]);
    return taken.rows[0] || null;
  });
}

/** an upload a firm started writes its entries as that firm would by hand: under the grant, with the firm's name (a request does this at the grant door; a run has no request) */
async function firmStamp(shop, batch) {
  if (!batch.grant_id) return (write) => write();
  const Grants = require('./books-grant');
  const firm = await seam.withEntity(shop, async (handle) => Grants.firmNameOf(handle, await Grants.granteeOf(handle, shop, batch.grant_id)));
  return (write) => require('./reqctx').runActingFor(batch.grant_id, write, { name: batch.by_name, firm });
}

/** what a whole turn reads once: the book's setting, the rules, the chart, and what the file repeats */
async function contextOf(shop, batch) {
  const Post = require('./bank-rules-post');
  const books = await seam.withEntity(shop, (handle) => require('./books').settingOf(handle, shop));
  const curOf = () => require('./books').curOf(books);
  const person = { identity_id: batch.by_id, display_name: batch.by_name };
  const req = { identity: person, realIdentity: person, acting_for_grant: batch.grant_id, books };
  const stamp = await firmStamp(shop, batch);
  const deps = { ctx: () => shop, byOf: () => batch.by_id, curOf, partyNames: require('./books-daybook').partyNames };
  const asked = { account: batch.account_code, currency: batch.currency, statement_file_id: batch.file_id };
  const posting = await Post.isOn();
  const loaded = await seam.withEntity(shop, async (handle) => {
    const rows = posting ? (await require('./bank-rules-rows').writtenRows(handle, shop, 200)).filter((row) => row.is_on) : [];
    const book = rows.some((row) => row.auto_at) ? await Post.bookOf(handle, shop, req, asked, deps) : null;
    const overlapped = (await handle.query(
      `SELECT EXISTS (SELECT 1 FROM bank_statement_file a JOIN bank_statement_file b ON b.entity_id = a.entity_id AND b.account_id = a.account_id AND b.id <> a.id AND b.period_from <= a.period_to AND b.period_to >= a.period_from
                       WHERE a.entity_id = $1 AND a.id = $2) AS yes`, [shop, batch.file_id])).rows[0].yes;
    return { rules: rows.map(Post.engineRule), book, overlapped };
  });
  return Object.assign({ shop, batch, req, deps, asked, posting, stamp, refs: new Map() }, loaded);
}

/** the next line to answer, while the batch is still running; the lease is renewed with it */
async function nextLine(handle, shop, batchId) {
  const running = await handle.query(`UPDATE bank_batch SET lease_until = now() + ${LEASE} WHERE entity_id = $1 AND id = $2 AND state = 'running' RETURNING 1`, [shop, batchId]);
  if (!running.rows.length) return null;
  const line = (await handle.query(
    `SELECT n, ref, line_date::text AS date, side, amount_minor::text AS amount_minor, description, reference, tries FROM bank_batch_line WHERE entity_id = $1 AND batch_id = $2 AND state = 'todo' ORDER BY n LIMIT 1`, [shop, batchId])).rows[0];
  return line ? Object.assign(line, { amount_minor: Number(line.amount_minor) }) : { done: true };
}

const mark = (handle, ctx, n, state, reason, entryId) => handle.query(
  `UPDATE bank_batch_line SET state = $4, reason = $5, entry_id = $6, done_at = now() WHERE entity_id = $1 AND batch_id = $2 AND n = $3 AND state = 'todo'`,
  [ctx.shop, ctx.batch.id, n, state, reason || null, entryId || null]);

/** the references of this file's lines of the same side and amount: only those can be taken for this line */
const sameAmountRefs = async (handle, ctx, line) => {
  const key = line.side + line.amount_minor;
  if (!ctx.refs.has(key)) ctx.refs.set(key, (await handle.query('SELECT ref FROM bank_batch_line WHERE entity_id = $1 AND batch_id = $2 AND side = $3 AND amount_minor = $4', [ctx.shop, ctx.batch.id, line.side, line.amount_minor])).rows.map((row) => row.ref)); /* the file does not change: once a turn */
  return ctx.refs.get(key);
};

/** the same line twice in this file while another statement covers its days: which one is in the books cannot be told */
async function repeated(handle, ctx, line) {
  if (!ctx.overlapped) return false;
  const print = line.ref.replace(/-\d+$/, '-');
  return (await handle.query('SELECT count(*)::int AS n FROM bank_batch_line WHERE entity_id = $1 AND batch_id = $2 AND ref LIKE $3', [ctx.shop, ctx.batch.id, print + '%'])).rows[0].n > 1;
}

/** what is known before any rule is asked → { state, reason, entry_id } or null */
async function beforeRules(handle, ctx, line, refs) {
  if (await repeated(handle, ctx, line)) return { state: 'wait', reason: 'REPEATED' };
  const there = await require('./bank-line-in-books').lineInBooks(handle, ctx.shop, { ref: line.ref, account_id: ctx.batch.account_id, side: line.side, amount_minor: line.amount_minor, date: line.date, days: { typed: 45, line: 3 }, statement_refs: refs });
  if (there && there.why === 'posted_before') return there.reversed ? { state: 'wait', reason: 'TAKEN_BACK' } : { state: 'there', entry_id: there.entry_id };
  if ((await require('./bank-rec-log').signedOver(handle, ctx.shop, [ctx.batch.account_id], line.date)).length) return { state: 'wait', reason: 'RULE_WAIT_SIGNED_OFF' };
  if (there) return { state: 'wait', reason: 'RULE_WAIT_SAME_AMOUNT' };
  if (line.side !== 'out') return { state: 'wait', reason: 'NO_RULE' };
  if (!ctx.posting) return { state: 'wait', reason: 'RULES_OFF' };
  return ctx.book ? null : { state: 'wait', reason: 'NO_RULE' };
}

/** the rules' own answer for one line; an entry is marked inside its own transaction */
async function byRules(ctx, line, refs) {
  const hold = async (handle) => {
    const mine = await handle.query(`SELECT 1 FROM bank_batch_line WHERE entity_id = $1 AND batch_id = $2 AND n = $3 AND state = 'todo' FOR UPDATE`, [ctx.shop, ctx.batch.id, line.n]);
    if (!mine.rows.length) throw Object.assign(new Error('line already answered'), { ruleWait: 'RULE_WAIT_POSTED_BEFORE' });
  };
  const asked = Object.assign({}, ctx.asked, { statement_refs: refs, beforeWrite: hold, afterWrite: (handle, written) => mark(handle, ctx, line.n, 'added', null, written.entry_id) });
  const facts = { ref: line.ref, date: line.date, amount_minor: line.amount_minor, side: line.side, description: line.description || '', reference: line.reference || '' };
  const done = await require('./bank-rules-post').oneLine(ctx.req, facts, ctx.rules, ctx.book, asked, ctx.deps);
  if (done && done.posted) return; /* marked with the entry */
  await seam.withEntity(ctx.shop, (handle) => mark(handle, ctx, line.n, 'wait', done ? done.reason : 'NO_RULE'));
}

/** a fault that is not the books saying no: counted; after three tries the line waits, so one bad line never holds the batch */
async function failedLine(ctx, line, failure) {
  log.warn('bank batch line failed', { entity: ctx.shop, batch: ctx.batch.id, line: line.n, tries: line.tries + 1, error: String(failure && failure.message).slice(0, 200) });
  await seam.withEntity(ctx.shop, async (handle) => {
    await handle.query('UPDATE bank_batch_line SET tries = tries + 1 WHERE entity_id = $1 AND batch_id = $2 AND n = $3', [ctx.shop, ctx.batch.id, line.n]);
    if (line.tries + 1 >= MOST_TRIES) await mark(handle, ctx, line.n, 'wait', 'FAILED');
  });
}

const LOST_RIGHT = 'The person who started it can no longer add bank lines here. Nothing more was added.';

/** one line → false when the batch has nothing more to do this turn */
async function oneLine(ctx) {
  const step = await seam.withEntity(ctx.shop, async (handle) => {
    const who = { auto_by: ctx.batch.by_id, auto_grant_id: ctx.batch.grant_id };
    if (!(await require('./bank-rules-post').stillAllowed(handle, ctx.shop, who))) {
      await handle.query(`UPDATE bank_batch SET state = 'paused', why = $3 WHERE entity_id = $1 AND id = $2 AND state = 'running'`, [ctx.shop, ctx.batch.id, LOST_RIGHT]);
      return null;
    }
    const line = await nextLine(handle, ctx.shop, ctx.batch.id);
    if (line && line.done) await handle.query(`UPDATE bank_batch SET state = 'finished', finished_at = now() WHERE entity_id = $1 AND id = $2 AND state = 'running'`, [ctx.shop, ctx.batch.id]);
    return line && !line.done ? line : null;
  });
  if (!step) return false;
  try {
    const refs = await seam.withEntity(ctx.shop, (handle) => sameAmountRefs(handle, ctx, step));
    const early = await seam.withEntity(ctx.shop, async (handle) => {
      const found = await beforeRules(handle, ctx, step, refs);
      if (found) await mark(handle, ctx, step.n, found.state, found.reason, found.entry_id);
      return found;
    });
    if (!early) await ctx.stamp(() => byRules(ctx, step, refs));
  } catch (failure) {
    await failedLine(ctx, step, failure);
  }
  return true;
}

/** one turn of one claimed batch; the lease is given back at the end, whatever happened */
async function turn(shop, batch) {
  try {
    const ctx = await contextOf(shop, batch);
    for (let at = 0; at < LINES_A_TURN && !seam.busy(); at++) if (!(await oneLine(ctx))) break;
  } finally {
    await seam.withEntity(shop, (handle) => handle.query('UPDATE bank_batch SET lease_until = NULL WHERE entity_id = $1 AND id = $2', [shop, batch.id]));
  }
}

const STUCK = 'The server could not go on with this file. Nothing more was added by the last tries. Press Go on to try again.';
const faults = new Map(); /* batch id -> turns in a row that failed; one server's memory is enough: a restart tries again */
/** a turn that fails is never silent: the third in a row pauses the batch and says so on the page */
async function failedTurn(shop, batch, failure) {
  const times = (faults.get(batch.id) || 0) + 1;
  faults.set(batch.id, times);
  log.warn('bank batch turn failed', { entity: shop, batch: batch.id, times, error: String(failure && failure.message).slice(0, 200) });
  if (times < MOST_TRIES) return;
  faults.delete(batch.id);
  await seam.withEntity(shop, (handle) => handle.query(`UPDATE bank_batch SET state = 'paused', why = $3 WHERE entity_id = $1 AND id = $2 AND state = 'running'`, [shop, batch.id, STUCK]));
}

let running = 0;
/** take what there is room for → the number of turns run (awaited: a test can drive the loop) */
async function tick() {
  if (!(await Batch.isOn()) || seam.busy()) return 0;
  const shops = await seam.shops();
  const turns = [];
  let room = MOST_AT_ONCE - (await leasesHeld(shops));
  for (const shop of shops) {
    if (room <= 0 || running >= MOST_AT_ONCE) break;
    const batch = await claim(shop);
    if (!batch) continue;
    room--;
    running++;
    turns.push(turn(shop, batch).then(() => faults.delete(batch.id), (failure) => failedTurn(shop, batch, failure)).finally(() => { running--; }));
  }
  await Promise.all(turns);
  return turns.length;
}

let timer = null;
let stopped = true;
/** the loop: again at once while there was work, else in two seconds */
function again(ms) {
  if (stopped) return;
  timer = setTimeout(() => {
    tick().then((did) => again(did ? SOON_MS : EVERY_MS)).catch((failure) => { log.warn('bank batch loop failed', { error: String(failure && failure.message).slice(0, 200) }); again(EVERY_MS * 5); });
  }, ms);
  timer.unref();
}
function start() {
  if (!stopped || process.env.BOOKS_BANK_BATCH !== '1' || require('./dev-otp').isTestRun()) return false;
  stopped = false;
  again(5000);
  return true;
}
function stop() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = { tick, start, stop, _D: seam, MOST_AT_ONCE, LINES_A_TURN };
