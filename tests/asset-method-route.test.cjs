/**
 * tests/asset-method-route.test.cjs — POST /api/books/assets/:id/method (books-period.setAssetMethod → Assets.setMethod), the stored error tests (REQ-DEPRECIATION-METHOD rules 4, 13, amended 3 Dec 2026).
 *   · a code the pack lists is kept (AU: prime_cost)                                    → { ok, asset_id, method }
 *   · a method the pack does not list (slm for AU)                                     → 400 plain question, nothing written
 *   · a country with one way to depreciate (IN proprietor lists none)                  → refused in words, nothing written
 *   · an asset with anything posted (the one writer says posted)                       → 422 DEP_METHOD_POSTED
 *   · another shop's / an unknown asset (the one writer says missing)                  → BOOKS_NOT_FOUND (404), never another shop's row
 *   · the b923 column not there yet (42703)                                            → BOOKS_NOT_MIGRATED in words, never a default
 *   · the ONE writer is atomic: the UPDATE itself carries "dep_log is empty" and the shop (entity_id), so undoing the fix lets a posted asset change and this test fails
 * The pack is the shop's own (AU, IN); no method is typed in the api (the guard tests/dep-no-method-guess.test.cjs).
 */
// @guard
'use strict';
const Assets = require('../lib/books-assets');
const Period = require('../lib/books-period');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const db = require('../db');
const realWith = db.withEntity;
db.withEntity = (entity, fn) => fn({ query: async () => ({ rows: [] }) });
const AU = { country: 'AU' }, IN = { country: 'IN' };
const ID = '55555555-5555-4555-8555-000000000001';
const attempt = async (shop, body, store) => {
  Assets.use(Object.assign({ exists: async () => true, setMethod: async () => ({ ok: true }) }, store || {}));
  try { return { done: await Period.setAssetMethod('11111111-9999-4111-8111-111111111111', shop, ID, body) }; } catch (err) { return { err }; }
};

(async () => {
  try {
    const kept = await attempt(AU, { method: 'prime_cost' });
    ok('a method the AU pack lists is kept', kept.done && kept.done.ok === true && kept.done.method === 'prime_cost' && kept.done.asset_id === ID, JSON.stringify(kept.done || kept.err && kept.err.message));
    let wrote = 0;
    const unlisted = await attempt(AU, { method: 'slm' }, { setMethod: async () => { wrote++; return { ok: true }; } });
    ok('slm is not an AU method: a plain question (400), nothing written', unlisted.err && unlisted.err.code === 'BOOKS_BAD_REQUEST' && unlisted.err.status === 400 && wrote === 0, unlisted.err && unlisted.err.message);
    const blank = await attempt(AU, {}, { setMethod: async () => { wrote++; return { ok: true }; } });
    ok('no method sent: the same plain question, nothing written', blank.err && blank.err.code === 'BOOKS_BAD_REQUEST' && wrote === 0);
    const oneWay = await attempt(IN, { method: 'slm' }, { setMethod: async () => { wrote++; return { ok: true }; } });
    ok('a country whose basis lists no method has nothing to choose: refused in words, nothing written', oneWay.err && oneWay.err.refused === true && /one way to depreciate/.test(oneWay.err.message) && wrote === 0, oneWay.err && oneWay.err.message);
    const posted = await attempt(AU, { method: 'diminishing_value' }, { setMethod: async () => ({ ok: false, posted: true }) });
    ok('depreciation already posted for the asset: 422-class refusal DEP_METHOD_POSTED with the way out in words', posted.err && posted.err.code === 'DEP_METHOD_POSTED' && posted.err.refused === true && /Reverse its depreciation/.test(posted.err.message), posted.err && posted.err.message);
    const unknown = await attempt(AU, { method: 'prime_cost' }, { setMethod: async () => ({ ok: false, missing: true }) });
    ok('an asset that is not this shop\'s (or not there): BOOKS_NOT_FOUND', unknown.err && unknown.err.code === 'BOOKS_NOT_FOUND', unknown.err && unknown.err.message);
    const waiting = await attempt(AU, { method: 'prime_cost' }, { setMethod: async () => { throw Object.assign(new Error('column dep_method does not exist'), { code: '42703' }); } });
    ok('the b923 column missing: BOOKS_NOT_MIGRATED in words, no default method', waiting.err && waiting.err.code === 'BOOKS_NOT_MIGRATED' && /after the next update/.test(waiting.err.message) && !/dep_method|42703/.test(waiting.err.message), waiting.err && waiting.err.message);
    /* create-with-method (POST /assets { method }): checked BEFORE anything posts, kept by the same one writer */
    ok('no method named at creation → none kept, nothing asked', Period.chosenAtCreate(AU, {}) === null && Period.chosenAtCreate(AU, { method: null }) === null);
    ok('a pack code named at creation is accepted as is', Period.chosenAtCreate(AU, { method: 'diminishing_value' }) === 'diminishing_value');
    let badAtCreate = null;
    try { Period.chosenAtCreate(AU, { method: 'slm' }); } catch (err) { badAtCreate = err; }
    ok('a method the pack does not list is refused at creation (400 plain question), before any entry posts', badAtCreate && badAtCreate.code === 'BOOKS_BAD_REQUEST' && badAtCreate.status === 400, badAtCreate && badAtCreate.message);
    let oneWayAtCreate = null;
    try { Period.chosenAtCreate(IN, { method: 'slm' }); } catch (err) { oneWayAtCreate = err; }
    ok('a country with one way to depreciate refuses a named method at creation', oneWayAtCreate && /one way to depreciate/.test(oneWayAtCreate.message));
    const keptCalls = [];
    Assets.use({ setMethod: async (h, e, id, chosen) => { keptCalls.push([id, chosen]); return { ok: true }; } });
    const answered = await Period.newAssetAnswer({}, 'E1', { asset_id: ID, cost_minor: 1000000, accumulated_minor: 0 }, 'prime_cost');
    ok('the new row answers with its method and written-down value, the method kept through Assets.setMethod once', answered.method === 'prime_cost' && answered.wdv_minor === 1000000 && keptCalls.length === 1 && keptCalls[0][0] === ID && keptCalls[0][1] === 'prime_cost', JSON.stringify([answered, keptCalls]));
    keptCalls.length = 0;
    const plain = await Period.newAssetAnswer({}, 'E1', { asset_id: ID, cost_minor: 500000, accumulated_minor: 100000 }, null);
    ok('no method named: the row answers as before (wdv 400000, no method key) and the writer is not called', plain.wdv_minor === 400000 && !('method' in plain) && keptCalls.length === 0, JSON.stringify(plain));
    ok('no row (a repeat of the same bill): nothing to keep, nothing called', (await Period.newAssetAnswer({}, 'E1', null, 'prime_cost')) === null && keptCalls.length === 0);
    /* the real SQL of the one writer: scoped to the shop, and only while nothing is posted */
    Assets.use(null);
    const seen = [];
    await Assets.sql.setMethod({ query: async (text, args) => { seen.push({ text, args }); return { rows: [{ asset_id: ID }] }; } }, 'E1', ID, 'prime_cost');
    ok('the UPDATE names the shop and takes only an asset whose dep_log is empty (atomic, no read-then-write)', seen.length === 1 && /UPDATE fixed_asset SET dep_method = \$3 WHERE entity_id = \$1 AND asset_id = \$2/.test(seen[0].text) && /jsonb_array_length\(COALESCE\(dep_log, '\[\]'::jsonb\)\) = 0/.test(seen[0].text) && seen[0].args[0] === 'E1', JSON.stringify(seen));
    const refusedRow = [];
    const answer = await Assets.sql.setMethod({ query: async (text) => { refusedRow.push(text); return { rows: /UPDATE/.test(text) ? [] : [{ '?column?': 1 }] }; } }, 'E1', ID, 'prime_cost');
    ok('an UPDATE that took no row on an asset that exists answers "posted", not "ok"', answer.ok === false && answer.posted === true && refusedRow.length === 2, JSON.stringify(answer));
  } finally { db.withEntity = realWith; Assets.use(null); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
