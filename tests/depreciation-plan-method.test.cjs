/**
 * tests/depreciation-plan-method.test.cjs — the schedule's plan with a PERSON'S method per asset, AU and AE (REQ-DEPRECIATION-METHOD rules 3, 4, 6, 10, 13).
 * Hand figures (the engines' own): AU company, class office, cost 10,000.00, life 5 years, put to use 1 Jul 2026, FY 2026-27 full year:
 *   · prime cost 2,000.00 (200000 minor) · diminishing value 4,000.00 (400000 minor)
 * AE (one method, slm): computers cost 3,600.00 over 3 years, put to use 1 Jan 2026, FY 2026 → 1,200.00 (120000 minor); nothing to choose, no refusal.
 * Both directions:
 *   · no method chosen (AU)   → the asset is NAMED in needs_method, due 0, the comparison shows both figures with diminishing value marked Recommended; the total posts nothing for it
 *   · prime cost chosen        → due 200000 and the total 200000 (two carried totals compared: the total equals the asset's due)
 *   · diminishing value chosen → due 400000
 *   · one chosen and one not   → only the chosen one is charged; the other is named
 *   · the shop's own setting is IGNORED (a decoy depreciation_method on the shop changes nothing)
 *   · the b923 column missing  → a loud BOOKS_NOT_MIGRATED refusal, never a silent "0 due"
 *   · AE with no method        → resolved by the engine, 120000, nothing in needs_method
 */
// @guard
'use strict';
const Assets = require('../lib/books-assets');
const Period = require('../lib/books-period');
const db = require('../db');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const realWith = db.withEntity;
db.withEntity = (entity, fn) => fn({ query: async () => ({ rows: [] }) });
const row = (id, extra) => Object.assign({ asset_id: id, name: 'Desk ' + id, asset_class: 'office', cost_minor: 1000000, currency: 'AUD', put_to_use: '2026-07-01', accumulated_minor: 0, last_dep_fy: null, fy_charged_minor: 0, disposed_on: null }, extra);
const register = (rows, chosen) => Assets.use({ exists: async () => true, list: async () => rows, methods: async () => chosen });
const schedule = (shop, fy) => Period.depreciationSchedule('E1', shop, { fy });
const AU = { country: 'AU' };

(async () => {
  try {
    register([row('A')], new Map());
    const none = await schedule(AU, '2026-27');
    const a = none.assets[0];
    ok('AU, nothing chosen: the asset is named in needs_method and due 0, never a guessed figure', JSON.stringify(none.needs_method) === '["A"]' && a.needs_method === true && a.due_minor === 0 && none.total_due_minor === 0, JSON.stringify(none));
    ok('the comparison shows prime cost 2,000.00 and diminishing value 4,000.00, diminishing value marked recommended (a mark, never a choice)', a.compare && a.compare.options.length === 2 && a.compare.options.some((o) => o.method === 'prime_cost' && o.amount === 2000) && a.compare.options.some((o) => o.method === 'diminishing_value' && o.amount === 4000) && a.compare.recommended === 'diminishing_value' && a.compare.chosen === null, JSON.stringify(a.compare));
    register([row('A')], new Map([['A', 'prime_cost']]));
    const prime = await schedule(AU, '2026-27');
    ok('prime cost chosen: due 200000 and the total is the same 200000 (two carried totals compared)', prime.assets[0].due_minor === 200000 && prime.total_due_minor === prime.assets[0].due_minor && prime.assets[0].method === 'prime_cost' && prime.needs_method.length === 0, JSON.stringify(prime));
    register([row('A')], new Map([['A', 'diminishing_value']]));
    const dim = await schedule(AU, '2026-27');
    ok('diminishing value chosen: due 400000', dim.assets[0].due_minor === 400000 && dim.total_due_minor === 400000, JSON.stringify(dim.assets[0]));
    register([row('A'), row('B')], new Map([['A', 'prime_cost']]));
    const mixed = await schedule(AU, '2026-27');
    ok('one chosen and one not: only the chosen is charged (200000), the other is named', mixed.total_due_minor === 200000 && JSON.stringify(mixed.needs_method) === '["B"]' && mixed.assets.find((x) => x.asset_id === 'B').due_minor === 0, JSON.stringify(mixed));
    register([row('A')], new Map());
    const decoy = await schedule({ country: 'AU', depreciation_method: 'prime_cost' }, '2026-27');
    ok('the shop\'s own depreciation_method is IGNORED: still needs a choice, nothing posts for it', decoy.assets[0].needs_method === true && decoy.total_due_minor === 0);
    register([row('A')], null);
    let waiting = null;
    try { await schedule(AU, '2026-27'); } catch (err) { waiting = err; }
    ok('the b923 column missing: BOOKS_NOT_MIGRATED in words, not a silent "0 due"', waiting && waiting.code === 'BOOKS_NOT_MIGRATED' && /after the next update/.test(waiting.message), waiting && waiting.message);
    register([row('C', { asset_class: 'computers', cost_minor: 360000, currency: 'AED', put_to_use: '2026-01-01' })], new Map());
    const ae = await schedule({ country: 'AE' }, '2026');
    ok('AE (slm only): nothing to choose and no refusal, 1,200.00 charged (120000), needs_method empty', ae.needs_method.length === 0 && ae.assets[0].due_minor === 120000 && ae.total_due_minor === 120000, JSON.stringify(ae));
  } finally { db.withEntity = realWith; Assets.use(null); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
