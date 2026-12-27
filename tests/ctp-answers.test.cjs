#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * tests/ctp-answers.test.cjs — RAIL-247 and RAIL-248: what the other side's answer to a queued event does to the sender's row (lib/ctpreturn sendOne over lib/ctp-answers).
 * "older" is kept as not applied, with its reason; a refusal that can never pass ends the row and takes with it what hangs on it; one that can pass later is tried again.
 * Offline: the database, the address book, the sender's address and the transport are stubs.
 */
const assert = require('assert');
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-for-ctp-answers';
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
process.env.INSTALLATION_KEY = 'sit-in';
const root = (p) => path.join(__dirname, '..', p);

let writes = [];
let REPLY = () => [];
const run = async (sql, p) => {
  writes.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), p: p || [] });
  const rows = REPLY(String(sql), p || []);
  return { rows, rowCount: rows.length };
};
const db = require(root('db'));
db.query = run;
db.withEntity = async (id, work) => work({ query: run });
require(root('lib/ctpaddress')).resolve = async () => ({ local: false, installation_key: 'sit-au', endpoint: 'https://au.example.com/api/ctp/deliver' });
require(root('lib/mint')).senderAddress = async () => ({ installation_key: 'sit-in', population: 'live', bridge_id: 'CBME00001A', display_name: 'IN Plant' });
let ANSWER = null;
require(root('lib/ctptransport')).send = async () => ANSWER;
const ret = require(root('lib/ctpreturn'));

const MSG = 'a0000000-0000-4000-8000-0000000000a1';
const ROW = (kind, event) => ({
  id: 1,
  chit_id: 'c0000000-0000-4000-8000-0000000000c1',
  from_entity_id: '11111111-1111-4111-8111-111111111111',
  to_entity_id: '22222222-2222-4222-8222-222222222222',
  to_bridge_id: 'CBAU00001B',
  kind,
  seq: 1,
  attempts: 0,
  event: Object.assign({ kind }, event)
});
const marked = () => writes.find((w) => /^UPDATE ctp_event_out SET status = \$2/.test(w.sql));
let pass = 0;
let fail = 0;
async function t(name, row, answer, check) {
  writes = [];
  ANSWER = answer;
  try {
    check(await ret.sendOne(row), marked());
    pass++;
    console.log('   ok   ' + name);
  } catch (e) {
    fail++;
    console.log('   FAIL ' + name + '\n          ' + e.message);
  }
}
const taken = (more) => Object.assign({ accepted: true, status: 200, why: 'accepted' }, more);
const refused = (status, code) => ({ accepted: false, status, why: 'refused', far_code: code });

(async () => {
  const status = () => ROW('status', { status: 'accepted' });
  await t('older: not applied, with the reason', status(), taken({ far_answer: 'older', far_why: 'PEER WORDS' }), (state, w) => {
    assert.strictEqual(state, 'failed');
    assert.ok(/not applied/.test(w.p[3]) && /older than/.test(w.p[3]) && !/PEER WORDS/.test(w.p[3]), String(w.p[3]));
  });
  await t('seen before: accepted', status(), taken({ far_answer: 'seen_before' }), (state) => assert.strictEqual(state, 'accepted'));
  await t('a receiver that gives no answer word is taken at its "accepted"', status(), taken(), (state) => assert.strictEqual(state, 'accepted'));
  for (const [code, http] of [['CTP_EVENT_BAD', 400], ['CTP_EVENT_TOO_LARGE', 413], ['CTP_EVENT_PARTY_MISMATCH', 409]])
    await t(code + ' can never pass: final at the first try', ROW('attachment', {}), refused(http, code), (state) => assert.strictEqual(state, 'failed'));
  for (const [code, http] of [['CTP_MEMBERSHIP_LAPSED', 403], ['CTP_EVENT_NO_CHIT', 404], ['CTP_EVENT_NOT_YET', 404], ['CTP_EVENT_CHANGE_NOT_APPLIED', 503]])
    await t(code + ' (' + http + ') can pass later: tried again', ROW('message', {}), refused(http, code), (state) => assert.strictEqual(state, 'still'));
  /* RAIL-276: "could not tell where that business is" is neither "here" nor "no longer elsewhere" */
  const book = require(root('lib/ctpaddress'));
  const THERE = book.resolve;
  const UNTOLD = async () => ({ local: true, resolved: false });
  const HERE = async () => ({ local: true });
  book.resolve = UNTOLD;
  book.stampedHere = async () => false;
  await t('sending while the place cannot be read: held, not counted, not final', ROW('status', { status: 'accepted' }), taken(), (state, w) => {
    assert.deepStrictEqual([state, w.p[2]], ['still', 0], String(w.p[3]));
  });
  book.resolve = HERE;
  await t('a business that really moved here: the row ends, as before', ROW('message', {}), taken(), (state) => assert.strictEqual(state, 'failed'));
  await t('a row queued with its address open whose party turns out to be here: closed quietly', Object.assign(ROW('message', {}), { to_installation_key: '?' }), null, (state, w) => {
    assert.deepStrictEqual([state, w.p[3]], ['accepted', null]);
  });

  const header = [{ sender_entity_bridge_id: 'CBME00001A', all_recipients: [{ bridge_id: 'CBME00001A' }, { bridge_id: 'CBAU00001B' }] }];
  const other = [{ identity_id: '22222222-2222-4222-8222-222222222222', bridge_id: 'CBAU00001B', display_name: 'AU Shop' }];
  REPLY = (sql) => (/FROM chit_header WHERE chit_id/.test(sql) ? header : /FROM identities WHERE bridge_id = ANY/.test(sql) ? other : /coalesce\(max\(seq\)/.test(sql) ? [{ seq: 1 }] : []);
  require(root('lib/schema')).hasTable = async () => true;
  const KNOWN = book.remoteInstallations;
  const elsewhere = new Map([['sit-au', { endpoint: 'https://au.example.com' }]]);
  const queued = () => writes.filter((w) => /^INSERT INTO ctp_event_out/.test(w.sql));
  const ask = () => ret.onCancelRequested('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000c1', { by_name: 'me', reason: 'x' });
  const also = async (name, run2) => {
    writes = [];
    try {
      await run2();
      pass++;
      console.log('   ok   ' + name);
    } catch (e) {
      fail++;
      console.log('   FAIL ' + name + '\n          ' + e.message);
    }
  };
  book.remoteInstallations = async () => elsewhere;
  book.resolve = UNTOLD;
  book.stampedHere = async () => false;
  await also('queueing while the place cannot be read: the row is written with its address open, never left out', async () => {
    const out = await ask();
    assert.deepStrictEqual([out.queued, queued().length, queued()[0] && queued()[0].p[7]], [1, 1, ['?']], JSON.stringify(out));
  });
  await also('the deal still counts as crossing, so a round is not taken for a local one', async () => {
    const parties = await ret.remoteParties('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000c1');
    assert.deepStrictEqual(parties.map((party) => party.open), [true]);
  });
  book.stampedHere = async () => true;
  await also('a party stamped as hosted here gets no row when the lookup fails', async () => assert.deepStrictEqual([(await ask()).queued, queued().length], [0, 0]));
  book.remoteInstallations = async () => new Map();
  await also('a shop that deals only here: no row and no look-up of the chit', async () => assert.deepStrictEqual([(await ask()).queued, writes.length], [0, 0]));

  book.remoteInstallations = async () => elsewhere;
  const arriving = () => ret.apply({ chit_id: 'c0000000-0000-4000-8000-0000000000c1', from: { bridge_id: 'CBAU00001B', installation_key: 'sit-au' }, to: { identity_id: '11111111-1111-4111-8111-111111111111' }, event: { kind: 'cancel_request', seq: 1, by_name: 'x', at: new Date().toISOString() } });
  const stub = [{ identity_id: '22222222-2222-4222-8222-222222222222', display_name: 'AU Shop' }];
  REPLY = (sql) => (/FROM identities WHERE bridge_id = \$1/.test(sql) ? stub : []);
  book.resolve = UNTOLD;
  book.stampedHere = async () => false;
  await also('arriving while the sender cannot be placed: 503 try later, not a refusal for good', async () => {
    const out = await arriving();
    assert.deepStrictEqual([out.status, out.code], [503, 'CTP_TRY_LATER']);
  });
  book.resolve = async () => ({ local: false, installation_key: 'sit-nz' });
  await also('a sender that really is on another server than it says keeps its 409', async () => {
    const out = await arriving();
    assert.deepStrictEqual([out.status, out.code], [409, 'CTP_EVENT_PARTY_MISMATCH']);
  });

  /* the sender is elsewhere and this side is a recipient: the sender is marked as the sender */
  const me = '11111111-1111-4111-8111-111111111111';
  const onChit = 'c0000000-0000-4000-8000-0000000000c1';
  const theirs = [{ sender_entity_bridge_id: 'CBAU00001B', all_recipients: [{ bridge_id: 'CBAU00001B' }, { bridge_id: 'CBME00001A' }, { bridge_id: 'CBNZ00001C' }] }];
  const both = other.concat([{ identity_id: '33333333-3333-4333-8333-333333333333', bridge_id: 'CBNZ00001C', display_name: 'NZ Shop' }]);
  const threeSides = (sql) => (/FROM chit_header WHERE chit_id/.test(sql) ? theirs : /FROM identities WHERE bridge_id = ANY/.test(sql) ? both : /coalesce\(max\(seq\)/.test(sql) ? [{ seq: 1 }] : []);
  REPLY = threeSides;
  book.resolve = async () => ({ local: false, installation_key: 'sit-au' });
  await also('a cancel confirmed by a recipient goes to the sender only', async () => {
    await ret.onCancelConfirmed(me, onChit, { by_name: 'me' });
    assert.deepStrictEqual(queued().map((row) => row.p[6]), [['CBAU00001B']]);
  });
  await also('the sender’s shadow row is the sender’s: the sent copy', async () => {
    await ret.ensureShadows(me, onChit);
    assert.deepStrictEqual(writes.filter((w) => /^INSERT INTO chit_status/.test(w.sql)).map((w) => w.p[3]), ['sent', 'received']);
  });
  book.resolve = UNTOLD;
  book.stampedHere = async () => false;
  await also('two parties with their address open are two parties, not one installation', async () => {
    await ret.onAttachment(me, { chit_id: onChit, attachment_id: MSG, name: 'a.pdf', mime: 'application/pdf', size: 1, sha256: 'a'.repeat(64) });
    assert.deepStrictEqual(queued()[0] && queued()[0].p[6], ['CBAU00001B', 'CBNZ00001C']);
  });
  /* RAIL-277: parties that are only open are "not known", so a door that writes asks to try again */
  await also('a domestic order whose parties cannot be placed: try again, nothing written; once they can, it is changed directly', async () => {
    const proposals = require(root('lib/chit-proposal'));
    await assert.rejects(proposals.dealOrRefuse(me, onChit, {}), (e) => e.status === 503);
    assert.strictEqual(await proposals.usesRfq(me, onChit, { deal_type: 'rfq' }), true);
    book.resolve = HERE;
    book.stampedHere = async () => true;
    assert.strictEqual(await proposals.dealOrRefuse(me, onChit, {}), false);
  });
  const hoursOld = (hours) => Object.assign(ROW('message', {}), { created_at: new Date(Date.now() - hours * 3600e3).toISOString() });
  book.resolve = UNTOLD;
  book.stampedHere = async () => false;
  await t('a try that is not counted waits longer the older the row is', hoursOld(1), taken(), (state, w) => assert.deepStrictEqual([w.p[2], w.p[4]], [0, '900']));
  await t('and a new row waits the first pause', hoursOld(0), taken(), (state, w) => assert.strictEqual(w.p[4], '30'));
  book.resolve = async () => ({ local: true, resolved: false, installation_key: 'sit-xx' });
  await t('a party marked on an installation that has no row here: the try is counted', ROW('message', {}), taken(), (state, w) => assert.deepStrictEqual([state, w.p[2]], ['still', 1], String(w.p[3])));
  await t('and ends, in words, when the tries are spent', Object.assign(ROW('message', {}), { attempts: 39 }), taken(), (state, w) => assert.ok(state === 'failed' && /sit-xx/.test(w.p[3]), String(w.p[3])));
  REPLY = (sql) => (/FROM identities WHERE bridge_id = \$1/.test(sql) ? stub : []);
  await also('arriving from such a party: an answer of its own, which the sender counts', async () => {
    const out = await arriving();
    assert.deepStrictEqual([out.status, out.code], [503, 'CTP_PARTY_UNLISTED']);
  });
  REPLY = () => [];
  book.resolve = THERE;
  book.remoteInstallations = KNOWN;

  /* RAIL-276: the retry job is a new process each minute, and a restarted server is one too: here the FIRST read of the installation table fails */
  const newProcess = () => {
    for (const file of ['lib/ctpaddress', 'lib/ctpreturn', 'lib/chit-proposal']) delete require.cache[require.resolve(root(file))];
    return require(root('lib/ctpreturn'));
  };
  const firstReadFails = (stampedOn) => (sql) => {
    if (/FROM installation/.test(sql)) throw Object.assign(new Error('terminating connection'), { code: '57P01' });
    if (/f_installation_of/.test(sql)) return [{ installation_key: stampedOn }];
    if (/FROM chit_header WHERE chit_id/.test(sql)) return header;
    if (/FROM identities WHERE bridge_id = ANY/.test(sql)) return other;
    if (/FROM identities WHERE bridge_id = \$1/.test(sql)) return stub;
    return /coalesce\(max\(seq\)/.test(sql) ? [{ seq: 1 }] : [];
  };
  REPLY = firstReadFails('sit-au');
  await also('new process, first read fails: a queued change is held, not given up and not counted', async () => {
    const state = await newProcess().sendOne(ROW('message', {}));
    assert.deepStrictEqual([state, marked().p[2]], ['still', 0], String(marked().p[3]));
  });
  await also('new process, first read fails: a row with its address open is not closed as sent', async () => {
    assert.strictEqual(await newProcess().sendOne(Object.assign(ROW('message', {}), { to_installation_key: '?' })), 'still');
  });
  await also('new process, first read fails: the change is still queued, its address open', async () => {
    await newProcess().onCancelRequested('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000c1', { by_name: 'me', reason: 'x' });
    assert.deepStrictEqual([queued().length, queued()[0] && queued()[0].p[7]], [1, ['?']]);
  });
  const arrives = () => newProcess().apply({ chit_id: 'c0000000-0000-4000-8000-0000000000c1', from: { bridge_id: 'CBAU00001B', installation_key: 'sit-au' }, to: { identity_id: '11111111-1111-4111-8111-111111111111' }, event: { kind: 'cancel_request', seq: 1, by_name: 'x', at: new Date().toISOString() } });
  await also('new process, first read fails: an arriving change is answered 503, not refused', async () => assert.strictEqual((await arrives()).status, 503));
  await also('new process, first read fails: an amendment to an order with a shop elsewhere is refused in words, nothing written or queued', async () => {
    const me = '11111111-1111-4111-8111-111111111111';
    const them = '22222222-2222-4222-8222-222222222222';
    const onOrder = [{ sender_entity_id: me, sender_entity_bridge_id: 'CBME00001A', purpose: 'order', business_json: {}, all_recipients: [{ entity_id: me, bridge_id: 'CBME00001A', role: 'sender' }, { entity_id: them, bridge_id: 'CBAU00001B', role: 'receiver' }] }];
    const elsewhere = firstReadFails('sit-au');
    REPLY = (sql, p) => (/f_installation_of/.test(sql) ? [{ installation_key: p[0] === me ? 'sit-in' : 'sit-au' }] : /FROM chit_header WHERE chit_id/.test(sql) ? onOrder : elsewhere(sql));
    newProcess();
    await assert.rejects(require(root('lib/chit-proposal')).propose(me, 'c0000000-0000-4000-8000-0000000000c1', { terms: { date: '2026-11-03' } }, { id: me, name: 'me' }), (e) => e.status === 503);
    assert.deepStrictEqual(writes.filter((w) => /^(INSERT|UPDATE)/.test(w.sql)).map((w) => w.sql), []);
  });
  REPLY = firstReadFails('sit-in');
  await also('new process, first read fails, the party stamped as hosted here: the wrong sender keeps its 409', async () => assert.strictEqual((await arrives()).status, 409));
  REPLY = () => [];

  await t('a refused message takes its file with it',ROW('message', { message_id: MSG }), refused(400, 'CTP_EVENT_BAD'), () => {
    const drop = writes.find((w) => /event->>\$4 = \$5/.test(w.sql));
    assert.ok(drop && drop.p[2].join() === 'attachment' && drop.p[3] === 'message_id' && drop.p[4] === MSG, JSON.stringify(writes.map((w) => w.sql)));
  });
  const { hasFileName } = require(root('lib/crossing-rules'));
  const answers = require(root('lib/ctp-answers'));
  const unit = (name, check) => {
    try {
      check();
      pass++;
      console.log('   ok   ' + name);
    } catch (e) {
      fail++;
      console.log('   FAIL ' + name + '\n          ' + e.message);
    }
  };
  unit('a file name that is blank or not text is refused; a named file is taken', () => {
    for (const bad of ['', '   ', null, undefined, 7, {}]) assert.strictEqual(hasFileName(bad), false, JSON.stringify(bad));
    assert.strictEqual(hasFileName('bill.pdf'), true);
  });
  unit('the far body is read as short texts, and anything else is refused as null', () => {
    assert.deepStrictEqual(answers.readFar(null), { far_answer: null, far_why: null, far_code: null });
    assert.deepStrictEqual(answers.readFar({ answer: 1, why: {}, code: [] }), { far_answer: null, far_why: null, far_code: null });
    assert.strictEqual(answers.readFar({ why: 'x'.repeat(999) }).far_why.length, 300);
  });
  unit('a far side that is down is never taken: the row stays pending, and is closed only after the last try', () => {
    const down = { accepted: false, status: null, why: 'could not reach' };
    assert.strictEqual(answers.stateAfter(down, 1, false, 40), 'pending');
    assert.strictEqual(answers.stateAfter(down, 40, false, 40), 'failed');
  });
  unit('a 503 that carries a final code is not refused for good: the store failed, not the event', () => {
    assert.strictEqual(answers.refusedForGood({ kind: 'message' }, { accepted: false, status: 503, far_code: 'CTP_EVENT_CHANGE_NOT_APPLIED' }), false);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
