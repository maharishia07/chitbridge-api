// @type: unit
// @guard
'use strict';
/**
 * tests/chit-proposal-claim-view.test.cjs - lib/chit-proposal-claim.js and lib/chit-proposal-view.js, each rule on its own, with a stand-in database (no server, no Postgres).
 * OWNER     cb-rail
 * OWNS      the cases: the words of a row · waiting for me · one answer claims a round, the second is refused · a closed or missing table writes nothing
 */
const assert = require('assert');
const path = require('path');

const root = (file) => require.resolve(path.join(__dirname, '..', file));
const state = { claimed: 1, table: true, sql: [], entities: [], answer: null };
const db = {
  query: async (sql, params) => {
    state.sql.push({ sql: String(sql), params: params || [] });
    if (/set_config/.test(sql)) state.entities.push(params[0]);
    return { rows: state.answer ? state.answer(String(sql)) : [], rowCount: /^UPDATE chit_proposal/.test(sql) ? state.claimed : 1 };
  }
};
require.cache[root('db')] = { exports: { withEntity: async (_id, run) => run(db), onEntity: async (_id, given, run) => run(given || db), query: db.query } };
require.cache[root('lib/schema')] = { exports: { hasTable: async () => state.table } };
const AWAY = 'a'; /* the seller of the accept cases lives on another installation */
require.cache[root('lib/ctpaddress')] = { exports: { remoteInstallations: async () => new Map(), resolve: async (id) => ({ local: id !== AWAY }), resolveAll: async () => new Map() } };
const claim = require('../lib/chit-proposal-claim');
const proposals = require('../lib/chit-proposal');
const view = require('../lib/chit-proposal-view');

let passed = 0, failed = 0;
async function check(name, run) {
  Object.assign(state, { claimed: 1, table: true, sql: [], entities: [], answer: null });
  try {
    await run();
    passed += 1;
    console.log('   ok   ' + name);
  } catch (e) {
    failed += 1;
    console.log('   FAIL ' + name + '\n        ' + e.message);
  }
}
const SELLER = 'a', BUYER = 'b';
const copy = { header: { sender_entity_id: BUYER } };
const row = (more) => Object.assign({ proposal_id: 'p2', round: 2, kind: 'pro_forma', status: 'proposed', from_entity_id: SELLER, summary: { money: { total: 1 } } }, more);
const refusedClosed = (e) => e.status === 409 && e.code === 'PROPOSAL_CLOSED' && e.message === claim.ANSWERED;

(async () => {
  await check('each status and kind has its words; a status nobody knows reads Replaced', () =>
    assert.deepStrictEqual(
      [row(), row({ kind: 'change' }), row({ status: 'accepted' }), row({ status: 'rejected' }), row({ status: 'superseded' })].map(view.labelOf),
      ['Quotation', 'Change proposed', 'Pro-forma agreed', 'Change rejected', 'Replaced']
    ));
  await check('a round waits for me only when it is open, from the other side, the newest and put to me', () => {
    const newest = { proposal_id: 'p2' };
    const waits = (held, addressed, mine = BUYER) => view.viewOf(held, mine, newest, () => addressed).awaiting_me;
    assert.deepStrictEqual([waits(row(), true), waits(row(), false), waits(row(), true, SELLER), waits(row({ status: 'rejected' }), true), waits(row({ decided_at: 'now' }), true), waits(row({ proposal_id: 'p1' }), true)], [true, false, false, false, false, false]);
  });
  await check('the claim is on the sender copy when it is here, else on the lowest id', () => assert.deepStrictEqual([claim.firstCopyOf([SELLER, BUYER], copy), claim.firstCopyOf(['d', 'c'], copy)], [BUYER, 'c']));
  await check('one answer claims the round and every copy is written under its own binding, the sender first', async () => {
    const written = [];
    await claim.oneDecision([SELLER, BUYER], copy, row(), 'accepted', { name: 'x' }, async (_db, id) => written.push(id));
    assert.deepStrictEqual([written, state.entities], [[BUYER, SELLER], [BUYER, SELLER]]);
  });
  await check('a second answer takes no row: refused 409 in words and nothing is written', async () => {
    state.claimed = 0;
    let wrote = false;
    await assert.rejects(claim.oneDecision([SELLER, BUYER], copy, row(), 'accepted', {}, async () => (wrote = true)), refusedClosed);
    assert.strictEqual(wrote, false);
  });
  await check('a rejection is refused while somebody is accepting the round', async () => {
    await claim.oneDecision([BUYER], copy, row(), 'rejected', {}, async () => {});
    assert.ok(/AND decided_at IS NULL$/.test(state.sql[0].sql));
  });
  await check('a write that fails leaves the transaction failed: the refusal reaches the caller', () => assert.rejects(claim.oneDecision([BUYER], copy, row(), 'accepted', {}, async () => { throw new Error('the database is down'); }), /down/));
  await check('a waiting mark that finds the round already answered is refused', async () => {
    state.claimed = 0;
    await assert.rejects(claim.markAwaiting(BUYER, 'p2', 'x'), refusedClosed);
  });
  await check('a cancel closes my open round and writes one history line', async () => {
    assert.strictEqual(await claim.closeOpen(db, BUYER, 'c1', { name: 'x' }), 1);
    assert.strictEqual(state.sql.filter((q) => /^INSERT INTO state_log/.test(q.sql)).length, 1);
  });
  await check('no open round: nothing is closed and no history line', async () => {
    state.claimed = 0;
    assert.strictEqual(await claim.closeOpen(db, BUYER, 'c1', {}), 0);
    assert.strictEqual(state.sql.length, 1);
  });
  await check('an installation with no rounds table is closed to rounds: the database is not written', async () => {
    state.table = false;
    assert.strictEqual(await claim.closeOpen(db, BUYER, 'c1', {}), 0);
    assert.strictEqual(state.sql.length, 0);
  });
  await check('a mark left behind reads as waiting again only when the list says it has lapsed', () => {
    const held = row({ decided_at: 'then' });
    assert.deepStrictEqual([true, false].map((lapsed) => view.viewOf(held, BUYER, { proposal_id: 'p2' }, () => true, lapsed).awaiting_me), [true, false]);
  });
  /* rounds left open from before, on an order that went to two suppliers: the stand-in answers that order's copy */
  const [ME, ONE, TWO, CHIT, PID] = ['1', '2', '3', '4', '5'].map((d) => d.repeat(8) + '-' + d.repeat(4) + '-4' + d.repeat(3) + '-8' + d.repeat(3) + '-' + d.repeat(12));
  const header = { sender_entity_id: ME, purpose: 'order', business_json: { deal_type: 'rfq' }, summary_json: {}, all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: ONE, role: 'receiver' }, { entity_id: TWO, role: 'receiver' }] };
  const old = { proposal_id: PID, chit_id: CHIT, entity_id: ME, round: 2, kind: 'pro_forma', status: 'proposed', from_entity_id: ME, edits: [] };
  const answers = db.query;
  const standIn = async (sql, params) => {
    if (/FROM chit_header WHERE chit_id = \$1 AND entity_id = \$2/.test(sql)) return { rows: [header], rowCount: 1 };
    if (/FROM chit_detail WHERE chit_id = \$1 AND entity_id = \$2/.test(sql)) return { rows: [{ line_items: [] }], rowCount: 1 };
    if (/FROM chit_proposal WHERE/.test(sql)) return { rows: [old], rowCount: 1 };
    return answers(sql, params);
  };
  await check('a round left open on an order to several suppliers cannot be agreed: refused in words', async () => {
    db.query = standIn;
    await assert.rejects(proposals.decide(ME, CHIT, PID, 'accept', { name: 'x' }), (e) => e.status === 409 && e.code === 'PROPOSAL_SEVERAL_SUPPLIERS');
    db.query = answers;
  });
  await check('a round arriving for an order to several suppliers is refused and nothing is kept', async () => {
    db.query = standIn;
    state.sql = [];
    await assert.rejects(proposals.receive(ME, { identity_id: ONE }, CHIT, { proposal_id: PID, version: 'request', round: 3 }), (e) => e.code === 'PROPOSAL_SEVERAL_SUPPLIERS');
    assert.ok(!state.sql.some((q) => /^INSERT INTO chit_proposal/.test(q.sql)));
    db.query = answers;
  });
  await check('the sender may still say No to such a round', async () => {
    require('../lib/ctpaddress').resolve = async () => ({ local: false });
    require('../lib/ctpreturn').onProposalDecided = async () => null;
    db.query = async (sql, params) => (/^UPDATE chit_proposal SET/.test(sql) ? { rows: [], rowCount: 1 } : standIn(sql, params));
    assert.strictEqual((await proposals.decide(ME, CHIT, PID, 'reject', { name: 'x' })).status, 'rejected');
    db.query = answers;
  });
  await check('the cost rule reads a round with no edit: another currency or a moved total is refused, the same money passes', async () => {
    const rule = require('../lib/cost-write');
    let stored = null; /* the round's own summary row */
    const held = { query: async (sql) => (/FROM chit_detail/.test(sql) ? { rows: [{ total_value: '800.00', currency_code: 'INR' }], rowCount: 1 } : /FROM chit_proposal/.test(sql) ? { rows: [{ summary: stored }], rowCount: 1 } : { rows: [], rowCount: 0 }) };
    const judge = (round) => { stored = round && { total_value: round.money.total, money: round.money }; return rule.refuseRoundPrices(held, ME, CHIT, [], round); };
    await assert.rejects(judge({ currency_code: 'USD', money: { total: 800 } }), (e) => e.status === 403 && e.body.code === 'COST_BLIND');
    await assert.rejects(judge({ currency_code: 'INR', money: { total: 700 } }), (e) => e.status === 403);
    await judge({ currency_code: 'INR', money: { total: 800 } });
    await judge(undefined);
  });
  await check('a note round accepted from another server is claimed before any note: a round just closed leaves no note', async () => {
    const issued = [];
    require('../lib/price-note').issue = async () => issued.push(1);
    require('../lib/price-note').refuseNotPayer = () => undefined;
    require('../lib/invoice-issued').isIssued = async () => true;
    require('../lib/rail-status').refuseClosed = async () => undefined;
    const sale = { sender_entity_id: ONE, purpose: 'order', business_json: {}, summary_json: {}, all_recipients: [{ entity_id: ONE, role: 'sender' }, { entity_id: ME, role: 'receiver' }] };
    const round = { proposal_id: PID, chit_id: CHIT, entity_id: ME, round: 2, kind: 'change', status: 'proposed', from_entity_id: ME, edits: [{ line_index: 0, line: { particulars: 'Rice', quantity: 8, unit: 'kg', price: 90 }, reason_code: 'other', reason: 'agreed' }], invoice: { total: 90 }, summary: { total_value: 90, money: { total: 90 } } };
    db.query = async (sql, params) => {
      if (/FROM chit_header WHERE chit_id = \$1 AND entity_id = \$2/.test(sql)) return { rows: [sale], rowCount: 1 };
      if (/FROM chit_detail WHERE chit_id = \$1 AND entity_id = \$2/.test(sql)) return { rows: [{ line_items: [] }], rowCount: 1 };
      if (/FROM chit_proposal WHERE/.test(sql)) return { rows: [round], rowCount: 1 };
      if (/^UPDATE chit_proposal SET decided_at = now\(\), decided_by/.test(sql)) return { rows: [], rowCount: 0 };
      return answers(sql, params);
    };
    await assert.rejects(proposals.receiveDecision(ME, { identity_id: ONE, display_name: 'x' }, CHIT, { proposal_id: PID, decision: 'accept' }), (e) => e.status === 409 && e.code === 'PROPOSAL_CLOSED');
    assert.strictEqual(issued.length, 0, 'a note was issued');
    db.query = answers;
  });
  await check('a changed quantity is agreed by the cost rule only at the total the agreed prices come to', async () => {
    const rule = require('../lib/cost-write');
    const real = { readCopy: proposals.readCopy, priceLines: proposals.priceLines, priceMoney: proposals.priceMoney, partiesOf: proposals.partiesOf };
    Object.assign(proposals, { readCopy: async () => ({ header: {} }), priceLines: () => ({ edits: [], lines: [] }), priceMoney: async () => ({ block: { total: 600 } }), partiesOf: () => ({}) });
    require('../lib/invoice-issued').isIssued = async () => false;
    let stored = null;
    const held = { query: async (sql) => (/FROM chit_detail/.test(sql) ? { rows: [{ total_value: '800.00', currency_code: 'INR', line_items: [] }], rowCount: 1 } : /FROM chit_proposal/.test(sql) ? { rows: [{ summary: stored }], rowCount: 1 } : { rows: [], rowCount: 0 }) };
    const edits = [{ line_index: 0, line: { quantity: 6, price: null } }];
    const judge = (total) => { stored = { total_value: total, money: { total } }; return rule.refuseRoundPrices(held, ME, CHIT, edits, { currency_code: 'INR', money: { total } }); };
    await judge(600);
    await assert.rejects(judge(5), (e) => e.status === 403);
    Object.assign(proposals, real);
  });
  await check('the answer of a door that made a round carries no money for a reader the rule hides it from', async () => {
    const cost = require('../lib/cost'), blind = cost.isCostBlind;
    cost.isCostBlind = async () => true;
    const out = await require('../lib/cost-write').blindAnswer({}, ME, CHIT, { money: { total: 90 }, round: 2 });
    assert.deepStrictEqual([out.money, out.round], [null, 2]);
    cost.isCostBlind = blind;
  });
  await check('the hidden form of a round shows only what is named', () => {
    const shown = require('../lib/cost-write').hideRound({ proposal_id: PID, unknown: 90, tax_note: '90', note: '90', money: { total: 90 }, edits: [{ line_index: 0, reason: '90', extra: 90, line: { quantity: 8, price: 90, comment: '90' } }], request: null, terms: { delivery_date: '2027-01-05', price_90: '2027-01-05', words: '90' } });
    assert.ok(!/(^|\D)90(\D|$)/.test(JSON.stringify(shown).replace(PID, '')), JSON.stringify(shown));
    assert.deepStrictEqual([shown.edits[0].line, shown.terms], [{ quantity: 8 }, { delivery_date: '2027-01-05' }]);
  });
  await check('a round that arrives may close only a round of its own chit and side', async () => {
    const sale = { sender_entity_id: ONE, purpose: 'order', business_json: {}, summary_json: {}, all_recipients: [{ entity_id: ONE, role: 'sender' }, { entity_id: ME, role: 'receiver' }] };
    let seen = null;
    db.query = async (sql, params) => {
      if (/FROM chit_header WHERE chit_id = \$1 AND entity_id = \$2/.test(sql)) return { rows: [sale], rowCount: 1 };
      if (/FROM chit_proposal WHERE|FROM chit_detail/.test(sql)) return { rows: [], rowCount: 0 };
      if (/^UPDATE chit_proposal SET status = \$3/.test(sql)) seen = { sql, params };
      return { rows: [], rowCount: 1 };
    };
    await proposals.receive(ME, { identity_id: ONE }, CHIT, { proposal_id: PID, version: 'request', round: 3, replaces: TWO, replaces_status: 'countered' });
    assert.ok(seen && /AND chit_id = \$5 AND \(from_entity_id = \$6\) = \$7$/.test(seen.sql), 'the close is not bound');
    assert.deepStrictEqual(seen.params.slice(4), [CHIT, ONE, false]);
    await assert.rejects(proposals.receive(ME, { identity_id: TWO }, CHIT, { proposal_id: PID, version: 'request', round: 4 }), (e) => e.code === 'PROPOSAL_NOT_YOURS');
    db.query = answers;
  });
  await check('a round whose stored total differs from the total it shows is not agreed by the rule', async () => {
    const rule = require('../lib/cost-write');
    const held = { query: async (sql) => (/FROM chit_detail/.test(sql) ? { rows: [{ total_value: '800.00', currency_code: 'INR' }], rowCount: 1 } : /FROM chit_proposal/.test(sql) ? { rows: [{ summary: { total_value: 5, money: { total: 800 } } }], rowCount: 1 } : { rows: [], rowCount: 0 }) };
    await assert.rejects(rule.refuseRoundPrices(held, ME, CHIT, [], { proposal_id: PID, currency_code: 'INR', money: { total: 800 } }), (e) => e.status === 403);
  });
  await check('a price beside an empty line is still a price sent', async () => {
    const rule = require('../lib/cost-write');
    const none = { query: async () => ({ rows: [], rowCount: 0 }) };
    await assert.rejects(rule.refuseRoundPrices(none, ME, CHIT, [{ line_index: 0, line: {}, price: 90 }]), (e) => e.status === 403);
  });
  /* RAIL-275: each side stamps the agreed terms with its own time and names, seconds or minutes apart */
  const sideWith = (agreed) => ({ header: { business_json: { agreed } }, live: [] });
  const stamped = (more) => Object.assign({ round: 2, terms: { date: '2026-11-03' }, by: 'Buyer', agreed_with: 'Seller', at: '2026-11-03T10:00:00.000Z' }, more);
  await check('the same agreed terms stamped a second apart give one fingerprint; other terms give another', () => {
    const mine = proposals.baseHashOf(sideWith(stamped()));
    assert.strictEqual(proposals.baseHashOf(sideWith(stamped({ at: '2026-11-03T10:00:01.200Z', by: 'B', agreed_with: 'S' }))), mine);
    assert.notStrictEqual(proposals.baseHashOf(sideWith(stamped({ terms: { date: '2026-11-04' } }))), mine);
    assert.notStrictEqual(proposals.baseHashOf(sideWith(stamped({ round: 3 }))), mine);
  });
  await check('a round left open with the earlier fingerprint (the whole record) can still be agreed', () => {
    const side = sideWith(stamped());
    assert.notStrictEqual(proposals.baseHashOf(side, true), proposals.baseHashOf(side));
    assert.strictEqual(proposals.baseHashOf(sideWith(stamped()), true), proposals.baseHashOf(side, true));
  });
  /* the door itself: my copy and the round as stored, the seller on another server, so an accept that is not out of date is held for the seller */
  const acceptAt = async (hashOf) => {
    const held = { proposal_id: 'p2', entity_id: BUYER, chit_id: 'c1', round: 2, kind: 'change', status: 'proposed', from_entity_id: SELLER, edits: [] };
    const onChit = [{ entity_id: BUYER, role: 'sender' }, { entity_id: SELLER, role: 'receiver' }];
    const agreedIs = (agreed) =>
      (state.answer = (sql) => {
        if (/FROM chit_header/.test(sql)) return [{ sender_entity_id: BUYER, purpose: 'order', business_json: { agreed }, all_recipients: onChit }];
        if (/FROM chit_detail/.test(sql)) return [{ line_items: [{ line_id: 'l1', particulars: 'Pump seal', quantity: 10, price: 100 }], currency_code: 'INR' }];
        return /FROM chit_proposal/.test(sql) ? [held] : [];
      });
    agreedIs(stamped({ at: '2026-11-03T10:00:07.000Z', by: 'B', agreed_with: 'S' }));
    const theirs = await proposals.readCopy(BUYER, 'c1');
    agreedIs(stamped());
    held.base_hash = hashOf(theirs, await proposals.readCopy(BUYER, 'c1'));
    return proposals.decide(BUYER, 'c1', 'p2', 'accept', { id: BUYER, name: 'Buyer' });
  };
  await check('a round made against the seller’s stamp of the agreed terms is accepted here', async () => assert.strictEqual((await acceptAt((theirs) => proposals.baseHashOf(theirs))).status, 'awaiting_seller'));
  await check('a round left open with the earlier fingerprint is accepted at the door too', async () => assert.strictEqual((await acceptAt((theirs, mine) => proposals.baseHashOf(mine, true))).status, 'awaiting_seller'));
  await check('a round made against other terms is still refused as out of date', () => assert.rejects(acceptAt(() => 'other'), (e) => e.code === 'PROPOSAL_STALE'));
  console.log('\n   ' + passed + ' checks passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
