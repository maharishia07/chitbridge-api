'use strict';
// @guard
// @type: unit
/**
 * tests/paper-doors-1227.test.cjs - the four small modules of the Compliance list, one rule each, the refusal and what happens when the database is down.
 * OWNER     cb-compliance
 * RISK      privacy (another shop's readiness) · trust (a paper's proof)
 * STORE     a stand-in database and logger; nothing outside the process
 */
const assert = require('assert'), path = require('path');
const at = (name) => require.resolve(path.join(__dirname, '..', name));
const stub = (name, exports) => { require.cache[at(name)] = { id: at(name), filename: at(name), loaded: true, exports }; };

let asked = [], answer = () => ({ rows: [] });
const handle = { query: async (sql, params) => { asked.push({ sql, params }); return answer(sql, params); } };
const down = () => { throw Object.assign(new Error('the database is down'), { code: '57P01' }); };
let party = { customer: false, supplier: false }, held = false;
stub('db', { query: handle.query, withEntity: async (entity, work) => work(handle) });
stub('lib/logger', { info() {}, warn() {}, error() {}, debug() {}, fellBack() {} });
let lookupFails = false;
/* as lib/schema: a failed lookup answers "no", unless the caller asks for the failure */
stub('lib/schema', { hasTable: async (table, opts) => { if (!lookupFails) return held; if (opts && opts.strict) return down(); return false; }, hasColumn: async () => false });
stub('lib/books-store', { partyOn: async () => party });
stub('middleware/auth', { entityOf: (req) => req.entity });

const doors = require('../lib/governance-doors');
const history = require('../lib/paper-history');
const { gatherDocument } = require('../lib/readiness-gather');
const { addPapers } = require('../lib/books-todo-papers');
const UUID = '11111111-1111-4111-8111-111111111111';
const reset = () => { asked = []; answer = () => ({ rows: [] }); };

let ran = 0;
async function it(name, work) { reset(); await work(); ran++; console.log('ok  ' + name); }

(async () => {
  await it('a shop reads its own passport; a stranger is refused; a customer of the caller is allowed', async () => {
    assert.strictEqual(await doors.mayReadPassport({ entity: 'a' }, 'a'), true);
    party = { customer: false, supplier: false };
    assert.strictEqual(await doors.mayReadPassport({ entity: 'a' }, 'b'), false);
    party = { customer: true, supplier: false };
    assert.strictEqual(await doors.mayReadPassport({ entity: 'a' }, 'b'), true);
  });
  await it('the exceptions of a new record are written under that record, and none when the database is down', async () => {
    await doors.writeMintExceptions(handle, 'new', [{ klass: 'k', key: 'x', detail: 'd' }]);
    assert.strictEqual(asked.length, 2);
    assert.deepStrictEqual(asked[1].params, ['new', 'k', 'x', 'd']);
    answer = down;
    await assert.rejects(doors.writeMintExceptions(handle, 'new', []), /down/);
  });
  await it('without the history table the read goes on without it; any other failure is thrown', async () => {
    await assert.rejects(history.reading(async () => down()), /down/);
    const seen = [];
    const out = await history.reading(async (pieces) => { seen.push(Boolean(pieces.join)); if (pieces.join) throw Object.assign(new Error('no table'), { code: '42P01' }); return 'read'; });
    assert.deepStrictEqual([out, seen], ['read', [true, false]]);
  });
  await it('putting a paper back is refused when there is no earlier record', async () => {
    held = false;
    await assert.rejects(history.putBack('a', 'std', 'doc'), (e) => e.status === 409 && e.code === 'NOTHING_EARLIER');
    held = true;
    await assert.rejects(history.putBack('a', 'std', 'doc'), (e) => e.code === 'NOTHING_EARLIER');
    answer = down;
    await assert.rejects(history.putBack('a', 'std', 'doc'), /down/);
    held = false;
  });
  /* one paper with its history, as the two tables answer: a save that keeps the row as it stood makes that the latest earlier record */
  const T1 = '2026-12-26T01:00:00.000Z', T2 = '2026-12-26T02:00:00.000Z';
  const shelf = (latest) => { let now = latest; return (sql) => { if (/INSERT INTO compliance_paper_history/.test(sql)) now = T2; return /^SELECT evidence_ref/.test(sql) ? { rows: [{ evidence_ref: 'N1', valid_until: '2027-01-31', status: 'gathered', verification: {}, replaced_at: new Date(now) }] } : { rows: [] }; }; };
  const saves = () => asked.filter((one) => /INSERT INTO entity_compliance/.test(one.sql)).length;
  const refusedAs = (status, code) => (e) => e.status === status && e.code === code;
  await it('the same put-back twice is one change: the second names an earlier record that is no longer the latest', async () => {
    held = true;
    answer = shelf(T1);
    await history.putBack('a', 'std', 'doc', T1);
    await assert.rejects(history.putBack('a', 'std', 'doc', T1), refusedAs(409, 'EARLIER_CHANGED'));
    assert.strictEqual(saves(), 1);
    await assert.rejects(history.putBack('a', 'std', 'doc'), refusedAs(409, 'EARLIER_CHANGED')); /* nothing seen, nothing changed */
    held = false;
  });
  await it('a record that moves between the look and the write is refused inside the write, with the paper\'s row held', async () => {
    held = true;
    let looks = 0;
    answer = (sql) => (/^SELECT evidence_ref/.test(sql) ? { rows: [{ status: 'gathered', replaced_at: new Date(looks++ ? T2 : T1) }] } : { rows: [] });
    await assert.rejects(history.putBack('a', 'std', 'doc', T1), refusedAs(409, 'EARLIER_CHANGED'));
    assert.ok(asked.some((one) => /FOR UPDATE/.test(one.sql) && /FROM entity_compliance/.test(one.sql)), 'the row is held');
    assert.strictEqual(saves(), 0);
    held = false;
  });
  await it('a lookup that fails is not "no history table": the save and the put-back are refused and nothing is written', async () => {
    lookupFails = true;
    await assert.rejects(gatherDocument('a', { standard_key: 'std', doc_key: 'doc', evidence_ref: 'N2' }), refusedAs(503, 'PAPER_NOT_READ'));
    await assert.rejects(history.putBack('a', 'std', 'doc', T1), refusedAs(503, 'PAPER_NOT_READ'));
    assert.strictEqual(saves(), 0);
    lookupFails = false;
  });
  await it('a put-back whose document cannot be proved just now changes nothing, never a record without its document', async () => {
    held = true;
    answer = (sql) => { if (/chit_status/.test(sql)) return down(); return /^SELECT evidence_ref/.test(sql) ? { rows: [{ evidence_ref: UUID, status: 'gathered', verification: {}, replaced_at: new Date(T1) }] } : { rows: [] }; };
    await assert.rejects(history.putBack('a', 'std', 'doc', T1), refusedAs(503, 'PAPER_NOT_READ'));
    assert.strictEqual(saves(), 0);
    held = false;
  });
  await it('a paper without its keys is refused before anything is asked', async () => {
    await assert.rejects(gatherDocument('a', { standard_key: 'std' }), (e) => e.status === 400);
    assert.strictEqual(asked.length, 0);
  });
  await it('a chit that cannot be proved to be the shop\'s: a read that is down refuses and writes nothing; a foreign one is saved with no standing and no claimed check', async () => {
    const give = () => gatherDocument('a', { standard_key: 'std', doc_key: 'doc', evidence_ref: UUID, verification: { method: 'registry' } });
    answer = (sql) => (/chit_status/.test(sql) ? down() : { rows: [] });
    await assert.rejects(give(), refusedAs(503, 'PAPER_NOT_READ'));
    assert.strictEqual(saves(), 0);
    answer = () => ({ rows: [] });
    assert.deepStrictEqual(await give(), { dropped: true });
    const written = asked[asked.length - 1].params;
    assert.deepStrictEqual([written[3], written[4], written[6]], ['pending', null, '{}']);
    assert.deepStrictEqual(await gatherDocument('a', { standard_key: 'std', doc_key: 'doc', evidence_ref: 'AB-12' }), { dropped: false });
    assert.deepStrictEqual([asked[asked.length - 1].params[3], asked[asked.length - 1].params[4]], ['gathered', 'AB-12']);
  });
  await it('a put-back whose document the shop no longer holds is back with no standing, and the answer says so', async () => {
    held = true;
    answer = (sql) => (/^SELECT evidence_ref/.test(sql) ? { rows: [{ evidence_ref: UUID, status: 'gathered', verification: {}, replaced_at: new Date(T1) }] } : { rows: [] });
    const saved = await history.putBack('a', 'std', 'doc', T1);
    const written = asked.filter((one) => /INSERT INTO entity_compliance/.test(one.sql))[0].params;
    assert.deepStrictEqual([written[3], written[4]], ['pending', null]);
    assert.ok(/does not count as met/.test(require('../lib/clearance-gather').putBackWords(saved)));
    assert.ok(/does not hold it/.test(require('../lib/clearance-gather').savedWords(saved, UUID)));
    held = false;
  });
  await it('a paper added through Know your business says the dropped reference too, and its failed read keeps its code and words', async () => {
    const { addCredential } = require('../lib/kyb');
    const got = await addCredential('a', { title: 'Village NOC', evidence_ref: UUID });
    assert.ok(/Please attach it again/.test(got.message) && got.added.title === 'Village NOC', JSON.stringify(got));
    assert.strictEqual((await addCredential('a', { title: 'Village NOC', evidence_ref: 'AB-12' })).message, undefined);
    asked = [];
    const bare = await addCredential('a', { title: 'Village NOC' });
    assert.ok(/does not count as met/.test(bare.message), JSON.stringify(bare));
    assert.strictEqual(asked.filter((one) => /INSERT INTO entity_compliance/.test(one.sql))[0].params[3], 'pending');
    const fault = require('../lib/kyb-contract').credentialFault(history.notRead(new Error('down')), {});
    assert.deepStrictEqual([fault.status, fault.code], [503, 'PAPER_NOT_READ']);
    assert.ok(/Try again/.test(fault.detail), fault.detail);
  });
  await it('To do: an expired paper gets a row for the owner; another seat gets none; a read that is down adds none', async () => {
    const rows = [];
    const add = (kind, count, words) => rows.push([kind, words]);
    answer = () => ({ rows: [{ standard_key: 'std', doc_key: 'doc', valid_until: '2026-01-01', title: 'Licence' }] });
    await addPapers(add, 'a', '2026-12-26', false);
    assert.strictEqual(rows.length, 0);
    await addPapers(add, 'a', '2026-12-26', true);
    assert.deepStrictEqual(rows, [['paper_renew', 'Expired, renew it: Licence']]);
    answer = down;
    await addPapers(add, 'a', '2026-12-26', true);
    assert.strictEqual(rows.length, 1);
  });
  console.log(ran + ' passed');
})().catch((e) => { console.log('FAIL ' + e.message); process.exitCode = 1; });
