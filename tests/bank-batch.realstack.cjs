'use strict';
/**
 * tests/bank-batch.realstack.cjs - batch upload: the server reads a kept statement and works through it, on a REAL Postgres as cb_app (RLS on).
 * HAND-COMPUTED  AU shop, one rule "paperco" (money out, bank_charges, GST free) that posts up to 100.00. One file of 44 money lines:
 *   30 PAPERCO at 11.00          -> added 30 = 330.00
 *   10 UNKNOWN SHOP at 20.00     -> wait (no rule)
 *    2 money in at 50.00         -> wait (no rule)
 *    1 PAPERCO at 200.00         -> wait (over the rule's limit)
 *    1 PAPERCO at 33.00, the same 33.00 typed by hand before -> wait (same amount)
 *   so: added 30 · there 0 · wait 14 · to come 0 = 44.
 *   The same file again: added 0 · there 30 · wait 14. One entry taken back: the first batch reads added 29 · wait 15.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-batch.realstack.cjs   (needs b980, b982, b992)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankbatch_test_secret_at_least_32_chars_pad_';
process.env.BOOKS_BANK_CONDITIONS = '1';
process.env.BOOKS_BANK_AUTOPOST = '1';
process.env.BOOKS_BANK_BATCH = '1';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => { if (req.identity) return next(); /* the grant front already signed in and put the client's identity on */ try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const EXPECTED = 40; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 900))); } };
const RUN = 'bb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = (back) => shopDayAt(-back, 'Australia/Sydney');
const au = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);

async function call(who, method, route, body, more) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bb-' + crypto.randomUUID(), ...more };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf() {
  const bridgeId = 'CB' + RUN;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Batch ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id, name: identity.display_name };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));
  return biz;
}
/** a CSV of lines [{ date, words, cents }] (cents below 0 = money out) */
const csvOf = (lines) => 'Date,Description,Amount\n' + lines.map((one) => au(one.date) + ',' + one.words + ',' + (one.cents === null ? '' : (one.cents / 100).toFixed(2))).join('\n') + '\n';

async function main() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const Batch = require(path.join(API, 'lib', 'bank-batch.js'));
  const Run = require(path.join(API, 'lib', 'bank-batch-run.js'));
  try {
    const M = await shopOf();
    const bank = (await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [M.id]))).rows[0].code;
    const rule = { act: 'save', id: crypto.randomUUID(), side: 'out', when: { match: 'all', text: [{ field: 'description', op: 'has', value: 'paperco' }] }, answer: { type: 'expense', class: 'bank_charges', paid_from: 'bank', tax_kind: 'gst_free' }, pack: 'AU@1.0.0' };
    const saved = await call(M.own, 'POST', '/api/books/bank/rules', { conditions: [rule] });
    const on = await call(M.own, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'post_on', id: rule.id, limit_minor: 10000 }] });
    if (saved.status !== 201 || on.status !== 201) throw new Error('rule ' + JSON.stringify([saved, on]));
    const typed = await call(M.own, 'POST', '/api/books/events', { kind: 'expense', class: 'bank_charges', date: day(10), amount_minor: 3300, narration: 'Typed by hand', paid_from: 'bank' });
    if (typed.status !== 200) throw new Error('typed ' + JSON.stringify(typed));
    /* the books must start before the month signed below (a month before the books start cannot be signed): a cash entry, the bank stays untouched */
    const earliest = await call(M.own, 'POST', '/api/books/events', { kind: 'expense', class: 'bank_charges', date: day(130), amount_minor: 1000, narration: 'The books begin', paid_from: 'cash' });
    if (earliest.status !== 200) throw new Error('earliest ' + JSON.stringify(earliest));

    const lines = [];
    for (let at = 0; at < 30; at++) lines.push({ date: day(40 - at), words: 'PAPERCO ORDER N' + at, cents: -1100 });
    for (let at = 0; at < 10; at++) lines.push({ date: day(40 - at), words: 'UNKNOWN SHOP N' + at, cents: -2000 });
    lines.push({ date: day(20), words: 'CUSTOMER ONE', cents: 5000 }, { date: day(19), words: 'CUSTOMER TWO', cents: 5000 });
    lines.push({ date: day(18), words: 'PAPERCO BIG', cents: -20000 }, { date: day(10), words: 'PAPERCO SMALL', cents: -3300 });

    const keep = async (name, set) => {
      const text = csvOf(set), dates = set.map((one) => one.date).sort();
      const done = await call(M.own, 'POST', '/api/books/bank/statement-files', { account: bank, currency: 'AUD', name, text, period_from: dates[0], period_to: dates[dates.length - 1], sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex') });
      if (done.status !== 201) throw new Error('keep ' + JSON.stringify(done));
      return done.body.file.id;
    };
    const fileId = await keep('spring.csv', lines);
    const asOwner = async () => ({ identity: M.own, books: await withEntity(M.id, (h) => require(path.join(API, 'lib', 'books.js')).settingOf(h, M.id)) });
    const start = async (id) => Batch.create(await asOwner(), M.id, { account: bank, file_id: id });
    const read = async (id) => (await withEntity(M.id, (h) => Batch.list(h, M.id, {}))).rows.find((row) => row.id === id);
    const drain = async () => { for (let at = 0; at < 2000; at++) if (!(await Run.tick())) return; };
    const entries = async () => (await withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry e JOIN bank_rule_run run ON run.entity_id = e.entity_id AND run.entry_id = e.entry_id WHERE e.entity_id = $1 AND e.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = e.entity_id AND r.reverses_entry_id = e.entry_id)", [M.id]))).rows[0].n;
    const figures = (row) => [row.total, row.added, row.there, row.wait, row.todo, row.amount_minor, row.state];
    const same = (one, two) => JSON.stringify(one) === JSON.stringify(two);

    const first = await start(fileId);
    ok('start: the server read 44 lines from the kept file, nothing posted in the answer', first.total === 44 && (await entries()) === 0, first);
    let twice = null;
    await start(fileId).catch((failure) => { twice = failure.code; });
    ok('the same file while it is unfinished is refused', twice === 'BATCH_ALREADY_RUNNING', twice);
    await Run.tick();
    const part = await read(first.id);
    ok('one turn is 25 lines, and the numbers add to the file', part.todo === 19 && part.added + part.there + part.wait + part.todo === 44, figures(part));
    await withEntity(M.id, (h) => Batch.setState(h, M.id, first.id, 'pause'));
    ok('paused: a tick adds nothing', (await Run.tick()) === 0 && (await read(first.id)).todo === 19);
    await withEntity(M.id, (h) => Batch.setState(h, M.id, first.id, 'go'));
    await withEntity(M.id, (h) => h.query("UPDATE bank_batch SET lease_until = now() + interval '1 minute' WHERE entity_id = $1 AND id = $2", [M.id, first.id]));
    ok('a lease another server holds is not taken', (await Run.tick()) === 0 && (await read(first.id)).todo === 19);
    await withEntity(M.id, (h) => h.query("UPDATE bank_batch SET lease_until = now() - interval '1 second' WHERE entity_id = $1 AND id = $2", [M.id, first.id])); /* the other server died */
    await drain();
    const done = await read(first.id);
    ok('a lapsed lease is taken up and finishes: 30 added = 330.00, 14 wait', same(figures(done), [44, 30, 0, 14, 0, 33000, 'finished']) && (await entries()) === 30, figures(done));
    const reasons = Object.fromEntries(done.reasons.map((one) => [one.reason, one.lines]));
    ok('the reasons: 12 no rule, 1 over the limit, 1 same amount', reasons.NO_RULE === 12 && reasons.RULE_WAIT_OVER_LIMIT === 1 && reasons.RULE_WAIT_SAME_AMOUNT === 1, reasons);

    const second = await start(fileId);
    await drain();
    const re = await read(second.id);
    ok('the same file again: 0 added, 30 already there, no new entry', same(figures(re), [44, 0, 30, 14, 0, 0, 'finished']) && (await entries()) === 30, figures(re));

    const one = (await withEntity(M.id, (h) => h.query('SELECT entry_id::text AS id FROM bank_batch_line WHERE entity_id = $1 AND batch_id = $2 AND entry_id IS NOT NULL ORDER BY n LIMIT 1', [M.id, first.id]))).rows[0];
    const back = await call(M.own, 'POST', '/api/books/entries/' + one.id + '/reverse', { reason: 'wrong' });
    const after = await read(first.id);
    ok('an entry taken back: its line waits again', back.status === 200 && same([after.added, after.wait, after.amount_minor], [29, 15, 31900]), figures(after));
    const third = await start(fileId);
    await drain();
    const re3 = await read(third.id);
    ok('loaded again after the reversal: that line waits, it is not posted again', re3.added === 0 && re3.there === 29 && re3.wait === 15, figures(re3));

    const viaDoor = await call(M.own, 'POST', '/api/books/bank/batches', { account: bank, file_id: fileId });
    const paused = await call(M.own, 'POST', '/api/books/bank/batches/' + viaDoor.body.id + '/state', { act: 'pause' });
    const seen = await call(M.own, 'GET', '/api/books/bank/batches?limit=2');
    ok('the doors: started (201), paused, listed with counts and the bank accounts', viaDoor.status === 201 && viaDoor.body.total === 44 && paused.body.state === 'paused' && seen.status === 200 && seen.body.on === true && seen.body.counts.all === 4 && seen.body.counts.open === 1 && seen.body.rows.length === 3 && seen.body.accounts.some((one) => one.code === bank), [viaDoor, paused, seen.body && seen.body.counts, seen.body && seen.body.rows && seen.body.rows.length]);

    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, false, 'act') RETURNING identity_id, display_name", ['CB' + RUN + 'e', 'Person e ' + RUN, M.id, ('CB' + RUN + 'e').toLowerCase()]);
    const staff = { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: 'CB' + RUN, display_name: row.display_name };
    const refusedList = await call(staff, 'GET', '/api/books/bank/batches');
    const refusedStart = await call(staff, 'POST', '/api/books/bank/batches', { account: bank, file_id: fileId });
    ok('a seat without access: 403, no row and no count', refusedList.status === 403 && refusedList.body.rows === undefined && refusedList.body.running === undefined && refusedStart.status === 403, [refusedList, refusedStart]);

    const back7 = day(100).slice(0, 7), /* inside this financial year, a month with no entry: it signs at zero */ monthEnd = new Date(Date.UTC(Number(back7.slice(0, 4)), Number(back7.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const signed = await call(M.own, 'POST', '/api/books/bank/statements', { account: bank, period_from: back7 + '-01', period_to: monthEnd, opening_minor: 0, closing_bank_minor: 0, closing_books_minor: 0, difference_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: 'a'.repeat(64) });
    const oldLines = [{ date: back7 + '-10', words: 'PAPERCO OLD A', cents: -1400 }, { date: back7 + '-11', words: 'PAPERCO OLD B', cents: -1500 }];
    const oldBatch = await start(await keep('old.csv', oldLines));
    await drain();
    const old = await read(oldBatch.id);
    ok('a signed month: nothing added, both lines wait and say why', signed.status === 201 && old.added === 0 && old.wait === 2 && old.reasons.length === 1 && old.reasons[0].reason === 'RULE_WAIT_SIGNED_OFF', [signed, figures(old), old.reasons]);

    const books = require(path.join(API, 'lib', 'books.js')), real = books.settingOf;
    const brokenBatch = await start(await keep('broken.csv', [{ date: day(3), words: 'PAPERCO BROKEN', cents: -1600 }]));
    books.settingOf = async () => { throw new Error('the database went away'); };
    for (let at = 0; at < 3; at++) await Run.tick();
    books.settingOf = real;
    const broken = await read(brokenBatch.id);
    ok('three turns that fail: paused and said, nothing added', broken.state === 'paused' && /could not go on/.test(String(broken.why)) && broken.todo === 1, [broken.state, broken.why, broken.todo]);

    let notYours = null;
    await Batch.create({ identity: { identity_id: crypto.randomUUID(), identity_type: 'actor', parent_entity_id: M.id }, books: (await asOwner()).books }, M.id, { account: bank, file_id: fileId }).catch((failure) => { notYours = failure.status; });
    ok('a person who is not there cannot start a batch', notYours === 403, notYours);

    const more = [];
    for (let at = 0; at < 3; at++) more.push({ date: day(5 - at), words: 'PAPERCO LATER N' + at, cents: -1200 });
    const laterFile = await keep('later.csv', more);
    const later = await start(laterFile);
    let held = null;
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'bank-statement-undo.js')).undo(h, M.id, laterFile, { reason: 'wrong file', entry_ids: [crypto.randomUUID()] }, M.id)).catch((failure) => { held = failure.code; });
    ok('"Undo this statement" waits while its batch is running', held === 'BATCH_ALREADY_RUNNING', held);
    const post = require(path.join(API, 'lib', 'bank-rules-post.js')), allowed = post.stillAllowed;
    post.stillAllowed = async () => false; /* the starter is gone */
    await drain();
    post.stillAllowed = allowed;
    const lost = await read(later.id);
    ok('the starter lost the right: paused with the reason, nothing added', lost.state === 'paused' && /no longer add/.test(String(lost.why)) && lost.todo === 3, [lost.state, lost.why, lost.todo]);

    /* STOP THIS UPLOAD · by hand: 30 lines of 17.00, one turn adds 25, stopped there; the same file again: 25 already there, 5 added, 30 entries in all, none twice */
    const stop = (id) => call(M.own, 'POST', '/api/books/bank/batches/' + id + '/state', { act: 'stop' });
    const thirty = [];
    for (let at = 0; at < 30; at++) thirty.push({ date: day(70 - at), words: 'PAPERCO STOP N' + at, cents: -1700 });
    const thirtyFile = await keep('thirty.csv', thirty), before = await entries();
    const half = await start(thirtyFile);
    await Run.tick();
    const early = await stop(half.id);
    ok('a running batch is not stopped: pause it first', early.status === 409 && early.body.code === 'BATCH_CANNOT_STOP' && early.body.detail === 'Pause it first, then stop it.' && early.body.title === 'Cannot stop this upload' && (await read(half.id)).state === 'running', early);
    await withEntity(M.id, (h) => Batch.setState(h, M.id, half.id, 'pause'));
    const halted = await stop(half.id);
    await drain();
    const gone = await read(half.id);
    ok('stop this upload: 25 of 30 added stay, the rest is let go, nothing more is added', halted.status === 200 && halted.body.state === 'stopped' && same([gone.total, gone.added, gone.todo, gone.state], [30, 25, 5, 'stopped']) && (await entries()) === before + 25, [halted, figures(gone)]);
    const again = await start(thirtyFile);
    await drain();
    const anew = await read(again.id);
    ok('the same file loads again: 25 already there, 5 added, each line once', same([anew.added, anew.there, anew.wait, anew.state], [5, 25, 0, 'finished']) && (await entries()) === before + 30, figures(anew));
    const waiting = await stop(first.id), noWait = await stop(again.id);
    const counted = (await withEntity(M.id, (h) => Batch.list(h, M.id, {}))).counts;
    ok('a waiting batch can be stopped too, a finished one with nothing waiting cannot', waiting.status === 200 && (await read(first.id)).state === 'stopped' && noWait.status === 409 && noWait.body.detail === 'This upload is finished. There is nothing to stop.' && counted.open >= 0, [waiting, noWait, counted]);

    const unknown = await stop(crypto.randomUUID()), noFile = await call(M.own, 'POST', '/api/books/bank/batches', { account: bank, file_id: crypto.randomUUID() });
    ok('an unknown upload and an unkept statement answer 404 in words about them, never "Bank account not found"', unknown.status === 404 && /upload/.test(unknown.body.detail) && unknown.body.title === 'Not found' && noFile.status === 404 && noFile.body.title === 'Not found' && /statement/.test(noFile.body.detail), [unknown, noFile]);

    /* a line with NO amount is said, never read as zero; a line the file states at 0.00 moves no money and is not queued */
    const blankFile = await keep('blank.csv', [{ date: day(4), words: 'PAPERCO GOOD', cents: -1800 }, { date: day(3), words: 'PAPERCO BLANK', cents: null }]);
    const atBlank = await entries(), refusedBlank = await call(M.own, 'POST', '/api/books/bank/batches', { account: bank, file_id: blankFile });
    await drain();
    ok('a line without an amount: nothing is started, the row is named', refusedBlank.status === 422 && /[Rr]ow \d+/.test(String(refusedBlank.body.detail)) && /Nothing was started/.test(refusedBlank.body.detail) && (await entries()) === atBlank, refusedBlank);
    const nil = await start(await keep('nil.csv', [{ date: day(4), words: 'PAPERCO NIL', cents: 0 }, { date: day(3), words: 'PAPERCO AFTER NIL', cents: -1900 }]));
    ok('a line stated at 0.00 is not queued: 1 line of 2', nil.total === 1, nil);
    const keepText = async (name, text) => (await call(M.own, 'POST', '/api/books/bank/statement-files', { account: bank, currency: 'AUD', name, text, period_from: day(6), period_to: day(2), sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex') })).body.file.id;
    const balances = await start(await keepText('balances.csv', 'Date,Description,Amount\nOpening balance,,100.00\n' + au(day(4)) + ',PAPERCO BETWEEN,-21.00\nClosing balance,,79.00\n'));
    ok('a file with opening and closing balance rows still starts: 1 money line', balances.total === 1, balances);
    const belowFile = await keepText('below.json', JSON.stringify([{ date: day(4), description: 'PAPERCO BELOW', debit_minor: -2200, credit_minor: 0 }, { date: day(3), description: 'PAPERCO ABOVE', debit_minor: 2300, credit_minor: 0 }]));
    const below = await call(M.own, 'POST', '/api/books/bank/batches', { account: bank, file_id: belowFile });
    ok('an amount below zero: nothing is started, it is said, never dropped', below.status === 422 && /below zero/.test(String(below.body.detail)) && /Nothing was started/.test(below.body.detail), below);

    /* AN ACCOUNTANT'S FIRM · by hand: 2 lines of 13.00 = 26.00, added by the firm that may post; who may answer bank lines may upload, nobody else */
    const net = require(path.join(API, 'src', 'services', 'network'));
    const firmId = 'CB' + RUN + 'p';
    const { rows: [made] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [firmId, 'Firm ' + RUN, firmId.toLowerCase()]);
    const firm = { identity_id: made.identity_id, bridge_id: firmId, identity_type: 'entity', parent_entity_id: null, display_name: made.display_name };
    const node = await net.nodeOf(made.identity_id, { ensure: true }), shopNode = await net.nodeOf(M.id, { ensure: true });
    const asked = await net.requestConnect({ parentId: node.id, childId: shopNode.id }, node);
    await net.approve({ edgeId: asked.id }, shopNode);
    const give = async (terms) => { const g = await call(M.own, 'POST', '/api/books-grants', Object.assign({ grantee: made.identity_id, purpose: 'bank lines', consent: true }, terms)); if (g.status !== 201) throw new Error('grant ' + JSON.stringify(g)); return g.body.grant_id; };
    const end = (id) => call(M.own, 'POST', '/api/books-grants/' + id + '/revoke', {});
    const asFirm = (method, route, body, role) => call(firm, method, route, body, { 'x-books-for': M.id, 'x-books-role': role || 'adviser' });
    const firmFile = await keep('firm.csv', [{ date: day(2), words: 'PAPERCO FIRM A', cents: -1300 }, { date: day(2), words: 'PAPERCO FIRM B', cents: -1300 }]);
    const may = await give({ preset: 'adviser', posting: 'adviser_posts' });
    await drain(); /* the uploads the checks above started and left running finish first, so the count below is the firm's own */
    const atFirm = await entries();
    const firmStart = await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: firmFile });
    const firmId2 = (firmStart.body || {}).id;
    const firmPause = await asFirm('POST', '/api/books/bank/batches/' + firmId2 + '/state', { act: 'pause' });
    const firmGo = await asFirm('POST', '/api/books/bank/batches/' + firmId2 + '/state', { act: 'go' });
    await drain();
    const firmList = await asFirm('GET', '/api/books/bank/batches');
    const firmRow = firmList.status === 200 ? firmList.body.rows.find((row) => row.id === firmId2) : null;
    ok('the firm that may post starts, pauses, resumes and reads an upload: 2 added = 26.00', firmStart.status === 201 && firmPause.status === 200 && firmGo.status === 200 && !!firmRow && same(figures(firmRow), [2, 2, 0, 0, 0, 2600, 'finished']) && (await entries()) === atFirm + 2, [firmStart, firmPause, firmGo, firmList.status, firmRow && figures(firmRow), firmRow && firmRow.why]);
    /* the firm's name and grant are on each entry, as on an entry it posts by hand */
    const stamped = (await withEntity(M.id, (h) => h.query('SELECT e.grant_id::text AS grant_id, e.by_firm FROM bank_batch_line l JOIN journal_entry e ON e.entity_id = l.entity_id AND e.entry_id = l.entry_id WHERE l.entity_id = $1 AND l.batch_id = $2', [M.id, firmId2]))).rows;
    ok('each entry the upload added carries the grant and the firm\'s name', stamped.length === 2 && stamped.every((row) => row.grant_id === may && row.by_firm === made.display_name), stamped);
    /* access ended in the middle · by hand: 30 lines of 14.50, one turn adds 25, the grant ends, the other 5 are never added */
    const half30 = [];
    for (let at = 0; at < 30; at++) half30.push({ date: day(75 - at), words: 'PAPERCO MID N' + at, cents: -1450 });
    const midStart = await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: await keep('mid.csv', half30) });
    const atMid = await entries();
    await Run.tick();
    await end(may);
    await drain();
    const mid = await read((midStart.body || {}).id);
    ok('a grant ended in the middle of a run: 25 added stay, the rest is not added, the upload is paused and says why', midStart.status === 201 && !!mid && same([mid.added, mid.todo, mid.state], [25, 5, 'paused']) && /no longer add/.test(String(mid.why)) && (await entries()) === atMid + 25, [midStart, mid && figures(mid), mid && mid.why]);
    const blindSeat = await give({ preset: 'adviser', posting: 'adviser_posts', can_see_costs: false });
    const blindList = await asFirm('GET', '/api/books/bank/batches'), blindStart = await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: firmFile });
    const blindFiles = await asFirm('GET', '/api/books/bank/statement-files');
    ok('a firm without cost sight cannot start an upload, and reads the list exactly as far as it reads the kept statements today', blindStart.status === 403 && blindList.status === blindFiles.status, { list: blindList.status, keptStatements: blindFiles.status, start: blindStart.status });
    console.log('  .. without cost sight: upload list ' + blindList.status + ', kept statements ' + blindFiles.status + ', start ' + blindStart.status);
    await end(blindSeat);
    const ended =await asFirm('GET', '/api/books/bank/batches');
    ok('after its access ends the firm reads nothing', ended.status === 403 && ended.body.rows === undefined, ended);
    const approves = await give({ preset: 'adviser', posting: 'owner_approves' });
    const held2 = await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: firmFile });
    ok('a firm whose lines the owner approves first cannot start an upload', held2.status === 403, held2);
    await end(approves);
    const audit = await give({ preset: 'auditor' });
    const auditList = await asFirm('GET', '/api/books/bank/batches', undefined, 'auditor'), auditStart = await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: firmFile }, 'auditor');
    ok('an auditor neither reads nor starts an upload', auditList.status === 403 && auditList.body.rows === undefined && auditStart.status === 403, [auditList, auditStart]);
    await end(audit);

    /* WHO MAY PAUSE, STOP OR SET GOING an upload: the owner any; a firm only one its own live access started, and only while it may post */
    const owners = await keep('owners.csv', [{ date: day(2), words: 'PAPERCO OWN A', cents: -1550 }, { date: day(2), words: 'PAPERCO OWN B', cents: -1550 }]);
    const ownId = (await call(M.own, 'POST', '/api/books/bank/batches', { account: bank, file_id: owners })).body.id;
    const stateOf = (id) => '/api/books/bank/batches/' + id + '/state';
    await call(M.own, 'POST', stateOf(ownId), { act: 'pause' });
    const atOwn = await entries();
    const tries = async (asWho, id) => { const got = []; for (const act of ['go', 'pause', 'stop']) got.push((await asWho('POST', stateOf(id), { act })).status); return got; };
    const untouched = async () => (await read(ownId)).state === 'paused' && (await entries()) === atOwn;
    const rowSeen = async (asWho, id) => ((await asWho('GET', '/api/books/bank/batches')).body.rows || []).find((row) => row.id === id) || {};
    for (const [who, terms] of [['a firm whose lines the owner approves first', { preset: 'adviser', posting: 'owner_approves' }], ['a firm with a limit per entry', { preset: 'adviser', posting: 'adviser_posts', posting_cap_minor: 100000, posting_cap_currency: 'AUD' }], ['a posting firm, on the owner\'s upload,', { preset: 'adviser', posting: 'adviser_posts' }]]) {
      const held = await give(terms);
      const got = await tries(asFirm, ownId), seen = await rowSeen(asFirm, ownId);
      ok(who + ' cannot pause, stop or set it going: not found, and its row offers nothing', same(got, [404, 404, 404]) && seen.steer === false && (await untouched()), { got, steer: seen.steer });
      await call(M.own, 'POST', stateOf(ownId), { act: 'pause' });
      await end(held);
    }
    const first1 = await give({ preset: 'adviser', posting: 'adviser_posts' });
    const firmsFile = await keep('firms-own.csv', [{ date: day(2), words: 'PAPERCO MINE A', cents: -1650 }, { date: day(2), words: 'PAPERCO MINE B', cents: -1650 }]);
    const theirs = (await asFirm('POST', '/api/books/bank/batches', { account: bank, file_id: firmsFile })).body.id;
    const paused1 = await asFirm('POST', stateOf(theirs), { act: 'pause' }), seen1 = await rowSeen(asFirm, theirs);
    ok('its own upload a posting firm steers, and the row says so', paused1.status === 200 && seen1.steer === true, [paused1, seen1.steer]);
    const secondId = 'CB' + RUN + 'q';
    const { rows: [made2] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [secondId, 'Firm two ' + RUN, secondId.toLowerCase()]);
    const firm2 = { identity_id: made2.identity_id, bridge_id: secondId, identity_type: 'entity', parent_entity_id: null, display_name: made2.display_name };
    const node2 = await net.nodeOf(made2.identity_id, { ensure: true });
    await end(first1);
    await net.disconnect({ edgeId: asked.id }, shopNode); /* a business has one firm at a time: the first one leaves */
    const asked2 =await net.requestConnect({ parentId: node2.id, childId: shopNode.id }, node2);
    await net.approve({ edgeId: asked2.id }, shopNode);
    const grant2 = await call(M.own, 'POST', '/api/books-grants', { grantee: made2.identity_id, purpose: 'bank lines', consent: true, preset: 'adviser', posting: 'adviser_posts' });
    const asSecond = (method, route, body) => call(firm2, method, route, body, { 'x-books-for': M.id, 'x-books-role': 'adviser' });
    const got2 = await tries(asSecond, theirs), seen2 = await rowSeen(asSecond, theirs);
    ok('a second posting firm cannot touch the first firm\'s upload', grant2.status === 201 && same(got2, [404, 404, 404]) && seen2.steer === false && (await read(theirs)).state === 'paused', { grant: grant2.status, got2, steer: seen2.steer });
    const mayOf = async (asWho) => (await asWho('GET', '/api/books/bank/batches')).body.may_start;
    const saidMay = [await mayOf(asSecond), await mayOf((method, route) => call(M.own, method, route)), blindList.body.may_start];
    ok('a firm is told whether it may start one: yes when it posts, no without cost sight; the owner is told nothing', same(saidMay, [true, undefined, false]), saidMay);
    const ownerRow = await rowSeen((method, route) => call(M.own, method, route), theirs), ownerStops = await call(M.own, 'POST', stateOf(theirs), { act: 'stop' });
    ok('the owner steers any upload, and the owner\'s rows carry no restriction', ownerStops.status === 200 && ownerRow.steer === undefined, [ownerStops, ownerRow.steer]);
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
