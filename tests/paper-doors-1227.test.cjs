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
stub('lib/schema', { hasTable: async () => held, hasColumn: async () => false });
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
  await it('a paper without its keys is refused before anything is asked', async () => {
    await assert.rejects(gatherDocument('a', { standard_key: 'std' }), (e) => e.status === 400);
    assert.strictEqual(asked.length, 0);
  });
  await it('a chit that cannot be proved to be the shop\'s is not kept (database down: fail closed), and a claimed check from the shop itself is dropped', async () => {
    answer = (sql) => (/chit_status/.test(sql) ? down() : { rows: [] });
    await gatherDocument('a', { standard_key: 'std', doc_key: 'doc', evidence_ref: UUID, verification: { method: 'registry' } });
    const written = asked[asked.length - 1].params;
    assert.deepStrictEqual([written[4], written[6]], [null, '{}']);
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
