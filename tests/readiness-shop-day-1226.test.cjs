'use strict';
// @guard
// @type: unit
/**
 * readiness-shop-day-1226.test.cjs - a paper on its last day is judged the same when a chit is sent (lib/readiness resolveReadiness) and on the Compliance list (lib/compliance-register).
 * OWNS      the proof that both count from the SHOP's day, at a moment when the server's (UTC) day is still the day before. Stand-in database; the real readiness and register code.
 * CARD      21-compliance-attestation-and-trade/README
 * MIN unit-per-rule
 */
process.env.SHOP_CLOCK_ALLOW = '1';
const assert = require('assert'), path = require('path');
const stub = (name, exports) => { const file = require.resolve(path.join(__dirname, '..', name)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };

let country = 'AU', lastDay = null, held = { status: 'gathered', evidence_ref: null };
const OWN = '22222222-2222-4222-8222-222222222222', FOREIGN = '33333333-3333-4333-8333-333333333333';
let chitReadDown = false;
const answer = async (sql, params) => {
  if (/FROM chit_status/.test(sql)) { if (chitReadDown) throw new Error('the read is down'); return { rows: params[0] === OWN ? [{ one: 1 }] : [] }; }
  if (/INSERT INTO entity_compliance/.test(sql)) { held = { status: params[3], evidence_ref: params[4] }; lastDay = params[5]; }
  if (/FROM standard_document/.test(sql)) return { rows: [{ standard_key: 'S1', doc_key: 'D1', title: 'A licence', scope: 'entity', frequency: 'yearly', display_order: 1 }] };
  if (/FROM entity_compliance/.test(sql)) return { rows: [{ standard_key: 'S1', doc_key: 'D1', status: held.status, evidence_ref: held.evidence_ref, valid_until: lastDay, verification: {} }] };
  if (/applicability/.test(sql)) return { rows: [{ standard_key: 'S1', applicability: {} }] };
  return { rows: [] };
};
stub('db', { query: answer, withEntity: async (entity, work) => work({ query: answer }) });
stub('lib/country-setup', { status: async () => ({ country: { code: country }, required: false }) });
stub('lib/boilerplate', { entityBoilerplateKey: async () => null, resolveBoilerplate: async () => null });

const clock = require('../lib/shop-clock');
const Readiness = require('../lib/readiness');
const { register } = require('../lib/compliance-register');

/** → what sending says of the paper, and what the list says, on the same moment */
async function both() {
  const read = await Readiness.resolveReadiness('e1');
  const item = read.clearances.find((one) => one.doc === 'D1');
  assert(item, 'the paper is read');
  const list = await register(async (name) => ({ returns: { overdue: [], next: null, closed: [] }, dues: { noTaxInvoice: 0, rows: [] }, privacy: { requests: [] }, papers: { clearances: [item] }, evidence: { no_file: 0, no_source: 0 } })[name], { asOf: clock.today({ country }), day: (moment) => String(moment).slice(0, 10), report: () => {} });
  const row = list.register.find((one) => one.what === 'A licence');
  return { sent: item.status === 'gathered' || item.status === 'expiring', sending: item.status, listed: row.paper };
}

(async () => {
  let failed = 0;
  /* a moment when the shop is already on 27 December and the server's UTC day is still the 26th */
  for (const [code, moment] of [['AU', '2026-12-26T13:30:00Z'], ['IN', '2026-12-26T20:00:00Z']]) {
    country = code;
    clock.set(moment);
    for (const [until, want] of [['2026-12-26', { sent: false, sending: 'expired', listed: 'expired' }], ['2026-12-27', { sent: true, sending: 'expiring', listed: 'renew_soon' }]]) {
      lastDay = until;
      try {
        assert.strictEqual(clock.today({ country }), '2026-12-27', 'the shop is on the 27th');
        assert.strictEqual(clock.today(), '2026-12-26', 'the server is on the 26th');
        assert.deepStrictEqual(await both(), want);
        console.log('ok  ' + code + ': a paper valid until ' + until + ' is ' + want.sending + ' when sending and ' + want.listed + ' on the list');
      } catch (e) {
        failed++;
        console.log('FAIL ' + code + ' valid until ' + until + ': ' + e.message);
      }
    }
  }
  /* CMP-64: an end date alone makes nothing held. [recorded as, its evidence, last day] → what sending takes and what readiness says */
  country = 'AU';
  clock.set('2026-12-26T02:00:00Z');
  for (const [status, ref, until, want] of [['pending', null, '2027-01-25', ['pending', false]], ['declared', null, '2027-01-25', ['declared', false]], ['gathered', 'AB-12', '2027-01-25', ['expiring', true]], ['gathered', 'AB-12', '2026-12-25', ['expired', false]], ['pending', null, '2026-12-25', ['pending', false]], ['declared', null, '2026-12-25', ['declared', false]]]) {
    held = { status, evidence_ref: ref };
    lastDay = until;
    try {
      const got = await both();
      assert.deepStrictEqual([got.sending, got.sent], want);
      const folded = await require('../lib/folded-clearances')('e1'); /* what the buyer's copy of a chit gets */
      assert.deepStrictEqual(folded ? folded.items.map((one) => one.doc) : [], want[1] ? ['D1'] : []);
      console.log('ok  recorded ' + status + ', ' + (ref ? 'with' : 'no') + ' evidence, until ' + until + ' is ' + want[0]);
    } catch (e) {
      failed++;
      console.log('FAIL recorded ' + status + ' until ' + until + ': ' + e.message);
    }
  }
  /* a buyer is never shown a paper that cannot be read: a met paper, then the same read failing, and the copy takes nothing and the send carries on */
  held = { status: 'gathered', evidence_ref: 'AB-12' };
  lastDay = '2027-01-25';
  const read = Readiness.resolveReadiness;
  try {
    Readiness.resolveReadiness = async () => { throw new Error('the read is refused'); };
    assert.strictEqual(await require('../lib/folded-clearances')('e1'), null);
    console.log('ok  a failed read: nothing is folded onto the chit, and nothing is thrown at the send');
  } catch (e) {
    failed++;
    console.log('FAIL a failed read: ' + e.message);
  } finally {
    Readiness.resolveReadiness = read;
  }
  /* CMP-64 at the save: [the reference given] → the recorded status, the list's state and proof, and whether the met count rose */
  lastDay = null;
  for (const [name, ref, want] of [['another shop\'s chit', FOREIGN, ['pending', 'not_looked', null, 0]], ['the shop\'s own chit', OWN, ['gathered', 'in_order', 'Document attached', 1]], ['a typed number', 'AB-12', ['gathered', 'in_order', 'AB-12 (number given, no document)', 1]]]) {
    held = { status: 'pending', evidence_ref: null };
    try {
      const before = (await Readiness.resolveReadiness('e1')).summary.met;
      await Readiness.gatherDocument('e1', { standard_key: 'S1', doc_key: 'D1', evidence_ref: ref });
      const read = await Readiness.resolveReadiness('e1');
      const list = await register(async (need) => ({ returns: { overdue: [], next: null, closed: [] }, dues: { noTaxInvoice: 0, rows: [] }, privacy: { requests: [] }, papers: read, evidence: { no_file: 0, no_source: 0 } })[need], { asOf: clock.today({ country }), day: (moment) => String(moment).slice(0, 10), report: () => {} });
      const row = list.register.find((one) => one.what === 'A licence');
      assert.deepStrictEqual([held.status, row.state, row.proof ? row.proof.what : null, read.summary.met - before], want);
      console.log('ok  saved with ' + name + ': ' + want[1]);
    } catch (e) {
      failed++;
      console.log('FAIL saved with ' + name + ': ' + e.message);
    }
  }
  held = { status: 'gathered', evidence_ref: 'AB-12' };
  chitReadDown = true;
  try {
    await assert.rejects(Readiness.gatherDocument('e1', { standard_key: 'S1', doc_key: 'D1', evidence_ref: OWN }), (e) => e.status === 503 && e.code === 'PAPER_NOT_READ');
    assert.deepStrictEqual(held, { status: 'gathered', evidence_ref: 'AB-12' });
    console.log('ok  a failed ownership read: refused, the old record stands');
  } catch (e) {
    failed++;
    console.log('FAIL a failed ownership read: ' + e.message);
  }
  clock.reset();
  console.log((15 - failed) + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
