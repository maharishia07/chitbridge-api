/**
 * tests/bank-rules-general.test.cjs - lib/bank-rules-general.js, requirement 9: who may make a rule for all clients, what is refused, and that no account is guessed at another client.
 * No database: every case stops before a query. The kept path is tests/bank-rules-general.realstack.cjs.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
const General = require('../lib/bank-rules-general');

const firm = (extra) => Object.assign({ acting_for_grant: 'g1', acting_firm_name: 'Firm', identity: { acting_preset: 'adviser' }, realIdentity: { identity_id: 'p1', display_name: 'Pat' } }, extra);
const rule = (when, answer) => ({ when: Object.assign({ match: 'all', text: [{ field: 'description', op: 'has', value: 'paperco' }] }, when), answer: Object.assign({ type: 'expense', class: 'office' }, answer) });
const chart = [{ code: '6040', role: 'office' }, { code: '6060', role: null }];

(async () => {
  /* the seat: the firm's owner and its manager lead; its other people do not; the client, an auditor and a key are no seat at all */
  assert.strictEqual(General.seatOf(firm()).lead, true);
  assert.strictEqual(General.seatOf(firm({ realIdentity: { identity_type: 'actor', parent_entity_id: 'f', hat: 'manager' } })).lead, true);
  assert.strictEqual(General.seatOf(firm({ realIdentity: { identity_type: 'actor', parent_entity_id: 'f', hat: 'act' } })).lead, false);
  assert.strictEqual(General.seatOf({ identity: {} }), null);
  assert.strictEqual(General.seatOf(firm({ identity: { acting_preset: 'auditor' } })), null);
  assert.strictEqual(General.seatOf(firm({ api_key: 'k' })), null);
  await assert.rejects(General.write('c', [{ act: 'share', id: 'r' }], null, 'AU'), (failure) => failure.code === 'GENERAL_NOT_LEAD');
  await assert.rejects(General.write('c', [{ act: 'share', id: 'r' }], { lead: false }, 'AU'), (failure) => failure.code === 'GENERAL_NOT_LEAD');
  await assert.rejects(General.write('c', [{ act: 'share', id: 'r', firm: 'x' }], { lead: true }, 'AU'), /share or unshare/);

  /* what can never be a rule for everyone */
  assert.strictEqual(General.notGeneralBecause(rule()), null);
  assert.match(General.notGeneralBecause(rule({}, { type: 'contra' })), /between own accounts/);
  assert.match(General.notGeneralBecause(rule({}, { party: 'p' })), /names a party/);
  assert.match(General.notGeneralBecause(rule({ account: '1500' })), /bank account/);
  assert.match(General.notGeneralBecause(rule({ text: [{ field: 'description', op: 'not', value: 'smith' }] })), /has not/);

  /* the account travels as a role, or not at all; the word on a tax invoice stays with the one client */
  assert.deepStrictEqual(General.portableAnswer({ type: 'expense', class: '6040', tax_invoice: 'held' }, chart), { type: 'expense', class: 'office' });
  assert.throws(() => General.portableAnswer({ type: 'expense', class: '6060' }, chart), /no role/);

  /* at another client: found by role, else it waits and names no account */
  const row = { rule_id: 'r', side: 'out', when_json: {}, answer: { type: 'expense', class: 'office' }, pack: 'AU@1.0.0', is_on: true };
  assert.strictEqual(General.atClient(row, chart, 'Firm').waits, null);
  const none = General.atClient(row, [], 'Firm');
  assert.ok(none.waits && none.answer.class === undefined && none.general === true);
  assert.strictEqual(row.answer.class, 'office', 'the kept row is not changed by the reading');

  console.log('bank-rules-general: all cases passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
