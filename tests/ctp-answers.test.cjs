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
const run = async (sql, p) => {
  writes.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), p: p || [] });
  return { rows: [], rowCount: 0 };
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
  await t('a refused message takes its file with it', ROW('message', { message_id: MSG }), refused(400, 'CTP_EVENT_BAD'), () => {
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
