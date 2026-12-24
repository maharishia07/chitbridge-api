'use strict';
// @type: unit
// @guard
/**
 * tests/held-door-libs.test.cjs - five small doors no test reached: peer money on a chit round (lib/chit-proposal-money.js), voice to text (lib/transcribe.js),
 * auto-raise (lib/autoraise.js), the root link of a new shop (lib/rootlink.js) and the stand-alone network app (src/app.js).
 *
 * OWNS      their behaviour with db, capture, events and the network replaced by scripted stand-ins: what is refused, what is sent, what is never thrown.
 * CALLED BY scripts/guards.cjs (offline; nothing reaches a network: fetch is replaced for every outbound call).
 * CARD      28-platform-and-operations/README
 */
const assert = require('assert');
const ROOT = '00000000-0000-4000-8000-000000000001';
process.env.PLATFORM_ROOT_ENTITY = ROOT;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-for-auth-guards';
process.env.CB_SELF_URL = 'http://self.invalid';
process.env.WHISPER_URL = 'http://whisper.invalid/';

const stub = (mod, exports) => { const p = require.resolve(mod); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let dbScript = [], dbCalls = [], emitted = [], converted = [], structure, payload;
const next = (entity, sql, params) => { dbCalls.push({ entity, sql, params }); const r = dbScript.shift(); if (r instanceof Error) throw r; return r || { rows: [] }; };
stub('../db', { query: async (s, p) => next(null, s, p), withEntity: async (id, fn) => fn({ query: async (s, p) => next(id, s, p) }) });
stub('../lib/capture', { structureCapture: async () => structure(), raisePayload: async () => payload(), markConverted: async (...a) => { converted.push(a); } });
stub('../lib/events', { emit: (...a) => emitted.push(a) });

const money = require('../lib/chit-proposal-money');
const voice = require('../lib/transcribe');
const auto = require('../lib/autoraise');
const root = require('../lib/rootlink');

const realFetch = global.fetch;
let sent = [], replies = [];
const fakeFetch = async (url, opts) => { sent.push({ url, opts }); const r = replies.shift(); if (r instanceof Error) throw r; return { ok: r.status < 400, status: r.status, json: async () => r.body }; };

let n = 0, failed = 0;
const ok = async (what, fn) => { n++; dbScript = []; dbCalls = []; sent = []; replies = []; emitted = []; converted = []; try { await fn(); console.log('  ok ' + n + '  ' + what); } catch (e) { failed++; console.log('  FAIL ' + n + '  ' + what + '\n       ' + e.message); } };
const refusedWith = (fn, code) => assert.throws(fn, (e) => e.status === 400 && e.code === code && e.refused === true);
const shop = { rows: [{ identity_id: 'e1', bridge_id: 'CB1', display_name: 'Shop', email: 's@test.chitbridge' }] };
const raisable = () => ({ recipients: ['r'], subject: 's', line_items: [{ name: 'oil' }], purpose: 'inquiry', business_json: {}, self_copy: true, original: { text: 'need oil' } });

(async () => {
  await ok('a price or quantity below zero is refused in words, nothing else is', () => {
    refusedWith(() => money.refuseLine(-1, 2), 'PROPOSAL_BAD');
    refusedWith(() => money.refuseLine(1, -2), 'PROPOSAL_BAD');
    money.refuseLine(10, 2); money.refuseLine(0, 0); money.refuseLine(NaN, NaN);
  });
  await ok('a price past the chit column is refused before the round is half applied', () => {
    refusedWith(() => money.refuseLine(1e16, 1), 'CHIT_AMOUNT_TOO_LARGE');
  });
  await ok('a peer round: the invoice must be a plain object and the total a non-negative number the chit can hold', () => {
    money.refusePeerMoney({}); money.refusePeerMoney({ invoice: {}, summary: { total_value: 118 } });
    refusedWith(() => money.refusePeerMoney({ invoice: [] }), 'PROPOSAL_BAD');
    refusedWith(() => money.refusePeerMoney({ invoice: 'x' }), 'PROPOSAL_BAD');
    refusedWith(() => money.refusePeerMoney({ summary: { total_value: -1 } }), 'PROPOSAL_BAD');
    refusedWith(() => money.refusePeerMoney({ summary: { total_value: 'ten' } }), 'PROPOSAL_BAD');
    refusedWith(() => money.refusePeerMoney({ summary: { total_value: 1e13 }, currency_code: 'INR' }), 'CHIT_AMOUNT_TOO_LARGE');
  });

  await ok('a voice note is recognised by its name or mime; a photo is not', () => {
    assert.ok(voice.isVoice([{ mime: 'audio/ogg' }])); assert.ok(voice.isVoice([{ name: 'note.m4a' }]));
    assert.ok(!voice.isVoice([{ mime: 'image/jpeg', name: 'a.jpg' }])); assert.ok(!voice.isVoice(null));
  });
  await ok('voice to text posts the audio to the configured engine only, and returns the words', async () => {
    global.fetch = fakeFetch; replies = [{ status: 200, body: { text: ' two tins ' } }];
    assert.deepStrictEqual(await voice.transcribe({ bytes: Buffer.from('abc'), mime: 'audio/ogg' }), { ok: true, text: 'two tins', engine: 'whisper-local' });
    assert.strictEqual(sent[0].url, 'http://whisper.invalid/inference');
    assert.strictEqual(voice.configured(), true);
  });
  await ok('voice to text never throws: no audio, engine error, empty answer and a dead engine are each said', async () => {
    global.fetch = fakeFetch;
    assert.strictEqual((await voice.transcribe({})).reason, 'no-audio');
    replies = [{ status: 500, body: null }]; assert.strictEqual((await voice.transcribe({ bytes: Buffer.from('a') })).reason, 'engine-500');
    replies = [{ status: 200, body: { text: '  ' } }]; assert.strictEqual((await voice.transcribe({ bytes: Buffer.from('a') })).reason, 'empty');
    replies = [new Error('down')]; assert.deepStrictEqual(await voice.transcribe({ bytes: Buffer.from('a') }), { ok: false, reason: 'engine-error', detail: 'down' });
  });

  await ok('auto-raise: a message that cannot be read, or reads to no lines, stays in intake and nothing is sent', async () => {
    global.fetch = fakeFetch;
    structure = () => { throw new Error('x'); };
    assert.deepStrictEqual(await auto.run('e1', 'c1'), { ok: false, reason: 'unreadable' });
    structure = () => {}; payload = () => { throw new Error('409'); };
    assert.deepStrictEqual(await auto.run('e1', 'c1'), { ok: false, reason: 'no-lines' });
    assert.strictEqual(sent.length, 0);
  });
  await ok('auto-raise: a shop that is not active gets no credential and nothing is sent', async () => {
    global.fetch = fakeFetch; structure = () => {}; payload = raisable; dbScript = [{ rows: [] }, { rows: [] }];
    assert.deepStrictEqual(await auto.run('e1', 'c1'), { ok: false, reason: 'no-token' });
    assert.strictEqual((await auto.sendAs('e1', {})).reason, 'no-token');
    assert.strictEqual(sent.length, 0);
  });
  await ok('auto-raise: the chit goes through /api/chits/send with a short machine token, the capture is marked, the bell rings, the original rides along', async () => {
    global.fetch = fakeFetch; structure = () => {}; payload = raisable; dbScript = [shop];
    replies = [{ status: 200, body: { chit_id: 'chit-9' } }, { status: 200, body: {} }];
    assert.deepStrictEqual(await auto.run('e1', 'c1'), { ok: true, chit_id: 'chit-9' });
    assert.strictEqual(sent[0].url, 'http://self.invalid/api/chits/send');
    const claims = require('jsonwebtoken').verify(sent[0].opts.headers.Authorization.replace('Bearer ', ''), process.env.JWT_SECRET);
    assert.strictEqual(claims.kind, 'auto'); assert.strictEqual(claims.identity_id, 'e1'); assert.ok(claims.exp - claims.iat <= 60);
    assert.deepStrictEqual(converted, [['e1', 'c1', 'chit-9']]);
    assert.deepStrictEqual(emitted[0][0], ['e1']);
    assert.strictEqual(sent[1].url, 'http://self.invalid/api/attachments');
    assert.strictEqual(Buffer.from(JSON.parse(sent[1].opts.body).data_base64, 'base64').toString(), 'need oil');
  });
  await ok('auto-raise: a refused send is said, and the capture is not marked converted', async () => {
    global.fetch = fakeFetch; structure = () => {}; payload = raisable; dbScript = [shop]; replies = [{ status: 403, body: { error: 'no' } }];
    assert.deepStrictEqual(await auto.run('e1', 'c1'), { ok: false, reason: 'send-failed' });
    assert.strictEqual(converted.length, 0);
  });
  await ok('send-as carries the idempotency key and answers a dead server in words, never a throw', async () => {
    global.fetch = fakeFetch; dbScript = [shop]; replies = [{ status: 200, body: { chit_id: 'z' } }];
    assert.strictEqual((await auto.sendAs('e1', {}, { idempotency_key: 'k1' })).ok, true);
    assert.strictEqual(sent[0].opts.headers['Idempotency-Key'], 'k1');
    dbScript = [shop]; replies = [new Error('refused')];
    assert.deepStrictEqual(await auto.sendAs('e1', {}), { ok: false, status: 0, body: null, reason: 'send-error', error: 'refused' });
  });

  await ok('root link: only a customer is linked; the root, a fixture and an unreadable kind are not', async () => {
    assert.strictEqual((await root.connect(ROOT)).linked, false);
    assert.strictEqual((await root.connect(null)).reason, 'no entity');
    dbScript = [{ rows: [{ entity_kind: 'fixture' }] }]; assert.strictEqual((await root.connect('e2')).reason, 'not a customer (fixture)');
    dbScript = [new Error('x')]; assert.strictEqual((await root.connect('e2')).reason, 'entity_kind unreadable');
    assert.strictEqual(dbCalls.length, 2); /* only the two kind reads; nothing is written */
    assert.ok(dbCalls.every((c) => !/INSERT/.test(c.sql)));
  });
  await ok('root link: a new customer gets one row in the root\'s customers and one in its own suppliers, each under its own entity', async () => {
    dbScript = [{ rows: [{ entity_kind: 'customer' }] }];
    assert.deepStrictEqual(await root.connect('e2'), { linked: true, customer: true, supplier: true });
    assert.deepStrictEqual(dbCalls.slice(1).map((c) => [c.entity, /INSERT INTO (\w+)/.exec(c.sql)[1], c.params]), [[ROOT, 'customer_list', [ROOT, 'e2']], ['e2', 'supplier_list', ['e2', ROOT]]]);
  });
  await ok('root link: one row failing leaves a partial link that is reported, not thrown', async () => {
    dbScript = [{ rows: [{ entity_kind: 'customer' }] }, new Error('rls')];
    assert.deepStrictEqual(await root.connect('e2'), { linked: false, customer: false, supplier: true });
  });

  await ok('the stand-alone network app answers only under /api/network and refuses a caller with no sign-in', async () => {
    global.fetch = realFetch;
    const server = require('../src/app').listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const base = 'http://127.0.0.1:' + server.address().port;
      assert.strictEqual((await realFetch(base + '/api/chits')).status, 404);
      const app = require('../src/routes/network');
      const first = app.stack.find((l) => l.route);
      const method = Object.keys(first.route.methods)[0].toUpperCase();
      const r = await realFetch(base + '/api/network' + String(first.route.path).replace(/:\w+/g, 'x'), { method });
      assert.strictEqual(r.status, 401);
    } finally { server.close(); }
  });

  global.fetch = realFetch;
  console.log('held-door-libs: ' + (n - failed) + ' ok, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
