// @guard
'use strict';
/**
 * A0-12 · move-in under load: the long writes take turns (lib/limits bulkSlot), a waiter past its patience answers the pool's own 503 SERVER_BUSY,
 * and the api keeps an idle connection longer than a proxy does (tuneServer, no more "connection reset by peer" 502s).
 * A retry of a finished import answering "added 0" is proved by tests/move-in.test.cjs (the same file again, client_ref: again.added === 0).
 * Run: node tests/movein-turns.test.cjs
 */
process.env.API_BULK_SLOTS = '2';
process.env.API_BULK_WAIT_MS = '400';
const assert = require('assert'), http = require('http'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const limits = require(path.join(API, 'lib', 'limits'));
const K = require(path.join(API, 'lib', 'knownerr'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let live = 0, peak = 0;
const work = (ms) => async () => { live += 1; peak = Math.max(peak, live); await pause(ms); live -= 1; return 'done'; };

(async () => {
  // 6 at once, 2 places: never more than 2 inside, all six finish in turn
  const six = await Promise.all([1, 2, 3, 4, 5, 6].map(() => limits.bulkSlot(work(50))));
  assert.strictEqual(six.length, 6);
  assert.strictEqual(peak, 2, 'at most API_BULK_SLOTS inside at once');
  assert.deepStrictEqual(limits.bulkState(), { active: 0, waiting: 0, slots: 2 }, 'every place given back');

  // a waiter past its patience: busy, and the answer is the pool's 503 SERVER_BUSY with Retry-After; the working ones are not hurt
  const holders = [limits.bulkSlot(work(900)), limits.bulkSlot(work(900))];
  await pause(20);
  const late = await limits.bulkSlot(work(1)).then(() => null, (e) => e);
  assert.ok(late && late.busy === true, 'the third waits, then is refused as busy');
  const said = K.known(late);
  assert.strictEqual(said.status, 503);
  assert.strictEqual(said.body.code, 'SERVER_BUSY');
  assert.ok(said.body.params.retry_after_seconds > 0);
  assert.ok(K.isPoolBusy(late), 'the idempotency middleware reads the same predicate');
  assert.deepStrictEqual(await Promise.all(holders), ['done', 'done']);

  // a thrown job gives its place back
  await limits.bulkSlot(async () => { throw new Error('boom'); }).catch(() => {});
  await limits.bulkSlot(async () => { throw new Error('boom'); }).catch(() => {});
  assert.strictEqual(limits.bulkState().active, 0, 'a refusal frees its place');

  // the route door: 5 callers, 2 places, 300 ms of work, 400 ms patience: four are answered 200 in turn, the fifth 503 SERVER_BUSY with Retry-After
  const app = require('express')();
  app.post('/slow', limits.bulkTurn, async (req, res) => { await pause(300); res.json({ ok: true }); });
  const listener = await new Promise((up) => { const l = app.listen(0, () => up(l)); });
  const hit = () => new Promise((done) => { const q = http.request({ port: listener.address().port, path: '/slow', method: 'POST', agent: false }, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => done({ status: r.statusCode, retry: r.headers['retry-after'], body: d })); }); q.end(); });
  const five = await Promise.all([1, 2, 3, 4, 5].map(hit));
  listener.close();
  assert.deepStrictEqual(five.map((r) => r.status).sort(), [200, 200, 200, 200, 503]);
  assert.ok(/SERVER_BUSY/.test(five.find((r) => r.status === 503).body));
  assert.deepStrictEqual(limits.bulkState().active, 0, 'every door place given back');

  // the keep-alive: longer than any proxy's idle reuse, headers one second more
  const srv = limits.tuneServer(http.createServer());
  assert.ok(srv.keepAliveTimeout >= 60000 && srv.headersTimeout === srv.keepAliveTimeout + 1000, 'idle connections are kept past 5 s');
  const server = fs.readFileSync(path.join(API, 'server.js'), 'utf8');
  assert.ok(/tuneServer\(app\.listen\(/.test(server), 'server.js tunes the listener it opens');
  const books = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
  assert.ok(/router\.post\('\/move-in\/import', [^\n]*bulkTurn/.test(books) && /router\.post\('\/move-in\/preview', [^\n]*bulkTurn/.test(books), 'preview and import take turns');
  console.log('movein-turns: ok');
})().catch((e) => { console.error(e); process.exitCode = 1; });
