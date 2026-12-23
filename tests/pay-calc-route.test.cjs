// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, privacy
 * tests/pay-calc-route.test.cjs — PPL-61 part 2: POST /api/people/pay-calc. No database, no network: the store, the flags and the log are spies, the figures are the real library.
 *  · ORDER: seat gate (in the route) → pay tables → the shop's flag → the pack's register row → people and pay rows. While the door is off or the pack is draft, NO person and NO pay row is read.
 *  · THE BODY: pay date required; 1 to 200 lines; a person twice is a 400; a malformed id is a 404 for the whole request; a TFN-shaped key keeps its own code; no value is echoed in a refusal.
 *  · THE FIGURES: hand case 2 of HAND-FIGURES-PAYROLL-AU.md through the preview (326923 · 68200 · 39231 · 258723); totals are { by_currency } or null when a line was refused.
 *  · LOGGED: one log call per person worked, the field NAMES and a refusal code only, never a value.
 *  · CODES: every PAY_CALC_ code the library or the body check can answer is a register row with its sentence.
 *  · MUTANT: with both door tests removed the off door reads the people, so the order case can fail.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };

const policy = require('../lib/policy');
const payStore = require('../lib/pay-details-store');
const store = require('../lib/pay-calc-store');
require('../lib/pay-last-run').read = async () => new Map(); /* S04 variance: no earlier lines here; its own proof is pay-last-run.test.cjs and the real-stack run */
const details = require('../lib/pay-details');
const body = require('../lib/pay-calc-body');
const register = require('../data/pay-door-register.json');
const { PAYROLL } = require('../lib/reg-au-v1017');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const ID1 = '66666666-6666-4666-8666-000000000009';
const ID2 = '66666666-6666-4666-8666-000000000010';
const REFUSALS = { notReady: { status: 409, code: 'PAY_DETAILS_UNAVAILABLE' }, noPerson: { status: 404, code: 'NOT_FOUND' } };
const PAY = { person_id: ID1, pay_basis: 'salary', rate_minor: 8500000, frequency: 'fortnightly', start_date: '2026-01-01', pack_json: { tax_free_threshold: true, tfn_declaration_held: true, scale: '2', student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false } };
const SETTING = { entity_id: 'e1', enabled: true, country: 'AU', pack_version: '1.0.17', pack_history: null };
const GOOD = (more) => Object.assign({ pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: ID1 }] }, more);

/** the world one case runs in: the spies record the order of the reads and the log lines; `live` puts the register row live for the case only */
function world(options) {
  const calls = [], logged = [];
  const keep = { ready: payStore.ready, get: policy.get, settingOf: store.settingOf, read: store.read, logAccess: details.logAccess };
  payStore.ready = async () => (calls.push('tables'), { pay: options.tables !== false, items: true });
  policy.get = async () => (calls.push('flags'), options.flags || {});
  store.settingOf = async () => (calls.push('setting'), options.setting === undefined ? SETTING : options.setting);
  store.read = async (entity, identity, ids) => {
    calls.push('people+pay');
    if (options.stranger) return { known: false };
    return { known: true, payRows: new Map(ids.filter((id) => !options.noPay).map((id) => [id, Object.assign({}, PAY, { person_id: id })])) };
  };
  details.logAccess = (req, personId, action, fields) => logged.push({ personId, action, fields });
  register.packs.AU['1.0.17'] = options.live ? 'live' : 'draft';
  const done = () => { Object.assign(payStore, { ready: keep.ready }); policy.get = keep.get; store.settingOf = keep.settingOf; store.read = keep.read; details.logAccess = keep.logAccess; register.packs.AU['1.0.17'] = 'draft'; };
  return { calls, logged, done };
}
async function run(options, request, preview) {
  const here = world(options);
  try {
    const out = await (preview || require('../lib/pay-calc-run').preview)({ body: request, headers: {}, identity: { identity_id: 'i1' } }, 'e1', 'i1', REFUSALS);
    return Object.assign({ out }, here);
  } finally { here.done(); }
}
const ON = { pay_calc_door: 'on', whm_employer_registered: 'on' };
const problemCode = (out) => (out.problem ? out.problem.code : null);

(async () => {
  /* the order */
  await it('tables not there: refused before the flag is read', async () => {
    const r = await run({ tables: false, flags: ON, live: true }, GOOD());
    assert.deepStrictEqual(r.calls, ['tables']);
    assert.strictEqual(problemCode(r.out), 'PAY_DETAILS_UNAVAILABLE');
  });
  await it('door OFF (flag off): 409 PAY_CALC_DOOR_OFF, and no pack, no person and no pay row is read', async () => {
    const r = await run({ flags: {}, live: true }, GOOD());
    assert.deepStrictEqual(r.calls, ['tables', 'flags']);
    assert.strictEqual(problemCode(r.out), 'PAY_CALC_DOOR_OFF');
    assert.strictEqual(r.out.problem.status, 409);
    assert.deepStrictEqual(r.logged, []);
  });
  await it('flag on but the pack row draft: 409 PAY_CALC_PACK_DRAFT, the pack looked at, no person and no pay row read', async () => {
    const r = await run({ flags: ON, live: false }, GOOD());
    assert.deepStrictEqual(r.calls, ['tables', 'flags', 'setting']);
    assert.strictEqual(problemCode(r.out), 'PAY_CALC_PACK_DRAFT');
  });
  await it('flag on, no books setting: 409 PAY_CALC_NO_RULES, nothing about a person read', async () => {
    const r = await run({ flags: ON, live: true, setting: null }, GOOD());
    assert.deepStrictEqual(r.calls, ['tables', 'flags', 'setting']);
    assert.strictEqual(problemCode(r.out), 'PAY_CALC_NO_RULES');
  });
  await it('both switches on: the order is tables, flags, setting, people and pay (one read)', async () => {
    const r = await run({ flags: ON, live: true }, GOOD());
    assert.deepStrictEqual(r.calls, ['tables', 'flags', 'setting', 'people+pay']);
    assert.ok(r.out.answer);
  });
  await it('a person who is not this shop\'s: 404 for the whole request, nothing logged, nothing answered', async () => {
    const r = await run({ flags: ON, live: true, stranger: true }, GOOD({ lines: [{ person_id: ID1 }, { person_id: ID2 }] }));
    assert.strictEqual(r.out.problem.status, 404);
    assert.strictEqual(r.out.answer, undefined);
    assert.deepStrictEqual(r.logged, []);
  });
  await it('a malformed id is the same 404 and nothing at all is read', async () => {
    const r = await run({ flags: ON, live: true }, GOOD({ lines: [{ person_id: 'not-an-id' }] }));
    assert.strictEqual(r.out.problem.status, 404);
    assert.deepStrictEqual(r.calls, []);
  });

  /* the figures */
  await it('hand case 2 through the preview, to the cent, totals split by currency', async () => {
    const r = await run({ flags: ON, live: true }, GOOD());
    const line = r.out.answer.lines[0];
    assert.deepStrictEqual([line.gross_minor, line.withheld_minor, line.super_minor, line.net_minor], [326923, 68200, 39231, 258723]);
    assert.deepStrictEqual(r.out.answer.totals, { by_currency: [{ currency: 'AUD', n: 1, gross_minor: 326923, withheld_minor: 68200, super_minor: 39231, net_minor: 258723 }] });
    assert.strictEqual(r.out.answer.pay_date, '2026-07-17');
  });
  await it('a line the reader refuses stays inside the answer with its code, and the totals are null', async () => {
    const r = await run({ flags: ON, live: true, noPay: true }, GOOD());
    assert.strictEqual(r.out.answer.lines[0].refused.code, 'PAY_CALC_NO_PAY_DETAILS');
    assert.strictEqual(r.out.answer.totals, null);
  });
  await it('the 27th-fortnight answer left out is refused by the reader, never defaulted', async () => {
    const r = await run({ flags: ON, live: true }, GOOD({ extra_pay_period: undefined }));
    assert.strictEqual(r.out.answer.lines[0].refused.code, 'AU_PAYG_INPUT_MISSING');
  });

  /* the log */
  await it('one log call per person, the field names and a refusal code only, never a value', async () => {
    const r = await run({ flags: ON, live: true }, GOOD({ lines: [{ person_id: ID1, hours: '37.5' }, { person_id: ID2, overtime_minor: 5000 }] }));
    assert.strictEqual(r.logged.length, 2);
    assert.deepStrictEqual(r.logged.map((one) => one.personId), [ID1, ID2]);
    const text = JSON.stringify(r.logged);
    ['37.5', '5000', '326923', '8500000'].forEach((value) => assert.ok(!text.includes(value), 'the log holds ' + value));
    assert.deepStrictEqual(r.logged[0].fields.slice(0, 2), ['person_id', 'hours']);
  });
  await it('a refused line logs its code beside the names', async () => {
    const r = await run({ flags: ON, live: true, noPay: true }, GOOD());
    assert.deepStrictEqual(r.logged[0].fields, ['person_id', 'refused:PAY_CALC_NO_PAY_DETAILS']);
  });

  /* the body */
  const codeOf = (request) => { const r = body.check(request); return r.refuse ? r.refuse.code : r.notFound ? 'NOT_FOUND' : 'OK'; };
  await it('the body: pay date required and real; 1 to 200 lines; a person twice; a TFN key by its own code', () => {
    assert.strictEqual(codeOf(GOOD()), 'OK');
    assert.strictEqual(codeOf({ lines: [{ person_id: ID1 }] }), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ pay_date: '17/07/2026' })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ lines: [] })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ lines: 'x' })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ extra_pay_period: 'no' })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ lines: [{ person_id: ID1 }, { person_id: ID1.toUpperCase() }] })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ lines: [{ person_id: ID1, tfn: '123 456 782' }] })), 'PAY_TFN_REFUSED');
    assert.strictEqual(codeOf(GOOD({ tax_file_number: '1' })), 'PAY_TFN_REFUSED');
    assert.strictEqual(codeOf(GOOD({ lines: [{ person_id: ID1, colour: 'x' }] })), 'PAY_CALC_INPUT_INVALID');
    assert.strictEqual(codeOf(GOOD({ lines: [{ hours: '1' }] })), 'PAY_CALC_INPUT_INVALID');
  });
  await it('the cap is 200 lines: 200 pass, 201 are refused', () => {
    const lines = (count) => Array.from({ length: count }, (one, at) => ({ person_id: '66666666-6666-4666-8666-' + String(at + 1000).padStart(12, '0') }));
    assert.strictEqual(codeOf(GOOD({ lines: lines(200) })), 'OK');
    assert.strictEqual(codeOf(GOOD({ lines: lines(201) })), 'PAY_CALC_INPUT_INVALID');
  });
  await it('a malformed id is NOT_FOUND for the whole request; a refusal never echoes what was sent', () => {
    assert.strictEqual(codeOf(GOOD({ lines: [{ person_id: ID1 }, { person_id: 'SENTINEL-7731' }] })), 'NOT_FOUND');
    ['SENTINEL-7731', 'SENTINEL-TFN'].forEach((secret) => {
      [GOOD({ pay_date: secret }), GOOD({ lines: [{ person_id: ID1, tfn: secret }] }), GOOD({ lines: [{ person_id: ID1, [secret]: 1 }] }), GOOD({ extra_pay_period: secret }), secret].forEach((request) => {
        const r = body.check(request);
        assert.ok(r.refuse && !JSON.stringify(r).includes(secret), 'a refusal echoed ' + secret);
      });
    });
  });

  /* the route's own wiring, pinned in the source */
  const route = fs.readFileSync(path.join(API, 'routes', 'people.js'), 'utf8');
  const line = route.split('\n').find((text) => text.includes("router.post('/pay-calc'")) || '';
  await it('the route: auth, then the one seat gate, then the no-store header, then the contract; it saves nothing', () => {
    assert.ok(/auth, seatGate, noStore, declaresStatuses\(\[404, 409\]\), \.\.\.contract\.checked\('POST \/pay-calc'\)/.test(line), line);
    assert.ok(/require\('\.\.\/middleware\/no-store-signed-in'\)/.test(route));
    const handler = route.slice(route.indexOf("router.post('/pay-calc'"), route.indexOf('router.openapi'));
    assert.ok(!/INSERT|UPDATE|DELETE|withEntity|save\(/.test(handler));
  });
  await it('the library files hold no database write and no second sum', () => {
    ['pay-calc-run.js', 'pay-calc-store.js', 'pay-calc-body.js'].forEach((name) => {
      const source = fs.readFileSync(path.join(API, 'lib', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      assert.ok(!/\b(INSERT|UPDATE|DELETE)\b|withEntity|withTransaction/.test(source), name + ' writes');
      assert.ok(!/_minor\s*[-+*]|reduce\(/.test(source), name + ' adds');
    });
  });

  /* the register */
  await it('every PAY_CALC_ code the library or the body check can answer is a register row with its sentence', () => {
    const known = new Map(JSON.parse(fs.readFileSync(path.join(API, 'docs', 'error-codes.json'), 'utf8')).codes.map((row) => [row.code, row]));
    const used = new Set();
    ['pay-calc.js', 'pay-calc-body.js', 'pay-calc-run.js'].forEach((name) => (fs.readFileSync(path.join(API, 'lib', name), 'utf8').match(/PAY_CALC_[A-Z_]+/g) || []).forEach((code) => used.add(code)));
    assert.ok(used.size >= 9, 'found ' + [...used].join(' '));
    [...used].forEach((code) => assert.ok(known.has(code) && known.get(code).shopkeeper !== 'PENDING', code + ' is not a written register row'));
  });

  /* the mutant */
  await it('MUTANT: with the flag test removed the off door reads the people, so the order case can fail', async () => {
    const file = path.join(API, 'lib', 'pay-calc-run.js');
    const original = fs.readFileSync(file, 'utf8');
    const source = original.replace('if (!payroll.payCalcOn(flags)) return', 'if (false) return').replace('return refusal ? { problem: closed(refusal) } : { pack: found.pack, flags };', 'return { pack: found.pack, flags };');
    assert.ok(source.includes('if (false) return') && !source.includes('return refusal ?'));
    const mod = new Module(file, null);
    mod.filename = file;
    mod.paths = Module._nodeModulePaths(path.dirname(file));
    mod._compile(source, file);
    const r = await run({ flags: {}, live: true }, GOOD(), mod.exports.preview);
    assert.ok(r.calls.includes('people+pay'), 'the mutant still stopped: ' + r.calls.join(','));
  });

  console.log('\n  ' + pass + ' checks');
})();
