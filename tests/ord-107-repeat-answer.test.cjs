#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * ord-107-repeat-answer.test.cjs - ORD-107: the mark kept on a bill is in every answer that names it, whole.
 *
 * OWNS      the proof that the loser of a race on one bill number is answered with the mark, and that the send answer's allowlist keeps the mark's code
 * CALLED BY CI. No database, no network.
 * CARD      01-rail-core-the-chit/status-the-one-status-writer
 * Run: node tests/ord-107-repeat-answer.test.cjs
 */
const vm = require('vm');
const { ok, done } = require('./lib/cat-proof-kit.cjs');
const { liftFns } = require('./lib/lift-fn.cjs');
const ownBill = require('../lib/counter-bill');
const { prune, SEND_ANSWER_KEEP } = require('../lib/cost-view');

const MARK = { why: 'the order was cancelled', code: 'ORDER_WITHDRAWN' };
async function raced(seen) {
  const sent = [];
  const sandbox = {
    String, Object, JSON,
    ownBill, entityId: () => 'shop', sameRefLook: async () => seen, refusedOnIndex: () => true, replayRefusal: async () => null,
    problem: () => {}, said: () => ({}), cbLog: { fellBack: () => {} },
    res: { status() { return this; }, json(body) { sent.push(body); } }
  };
  vm.createContext(sandbox);
  vm.runInContext(liftFns('routes/chits.js', ['answerLostRace']) + '\nthis.run = answerLostRace;', sandbox);
  await sandbox.run({}, sandbox.res, new Error('duplicate'), 'B-1');
  return sent[0] || {};
}

(async () => {
  const marked = await raced({ chit_id: 'c-1', order_closed: MARK });
  ok('the loser of a race on a marked bill is told the mark', marked.one_sided && marked.one_sided.code === 'ORDER_WITHDRAWN' && marked.raced === true && marked.duplicate === true);
  const plain = await raced({ chit_id: 'c-1', order_closed: null });
  ok('an unmarked bill carries no mark', !('one_sided' in plain) && plain.raced === true);
  const answer = { chit_id: 'c-1', one_sided: Object.assign({}, MARK) };
  prune(answer, SEND_ANSWER_KEEP);
  ok('a sender who may not see costs keeps the mark\'s why and code', answer.one_sided.why === MARK.why && answer.one_sided.code === MARK.code);
  done();
})();
