/**
 * tests/dep-method-backfill.test.cjs — REQ-DEPRECIATION-METHOD rule 13 (amended 3 Dec 2026): an asset with posted depreciation keeps its method, READ FROM THE FIGURES.
 * Hand figures (the engines' own, AUD, company): office, cost 10,000.00, put to use 1 Jul 2026, FY 2026-27 full year: prime cost 2,000.00 (200000 minor), diminishing value 4,000.00 (400000 minor).
 *   · a log of 200000 for 2026-27           → prime_cost (diminishing value gives 400000, so only one method reproduces it)
 *   · a log of 400000 for 2026-27           → diminishing_value
 *   · a log of 123456 (matches neither)     → null, listed with the reason, never a default
 *   · a log of nothing / an asset with no log → not touched
 *   · year 2 chained: 200000 then DV on the opening 8,000.00 → 3,200.00 (diminishing value after prime cost's year 1) is NOT what a prime-cost history gives: the log 200000 + 200000 → prime_cost
 * Both directions: set where exactly one matches; NOT set where none matches or the basis has no method (IN proprietor lists none).
 * Never reads shop.depreciation_method (the module takes no shop) — the test passes a decoy setting that would pick the wrong method and shows it is ignored.
 */
// @guard
'use strict';
const Backfill = require('../lib/dep-method-backfill');
const Pin = require('../lib/books-pack-pin');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const au = Pin.packAt({ country: 'AU' });
const ctx = { pack: au, entity: 'company', currency: 'AUD' };
const asset = (log, extra) => Object.assign({ asset_id: 'A1', asset_class: 'office', cost_minor: 1000000, currency: 'AUD', put_to_use: '2026-07-01', dep_method: null, dep_log: log }, extra);
const line = (fy, minor, ref) => ({ ref: ref || 'depreciation:' + fy, fy, minor });

const prime = Backfill.methodsReproducing(asset([line('2026-27', 200000)]), ctx);
ok('2,000.00 posted for the year → prime_cost, and only that', prime.method === 'prime_cost' && prime.matches.length === 1, JSON.stringify(prime));
const dim = Backfill.methodsReproducing(asset([line('2026-27', 400000)]), ctx);
ok('4,000.00 posted for the year → diminishing_value', dim.method === 'diminishing_value', JSON.stringify(dim));
const odd = Backfill.methodsReproducing(asset([line('2026-27', 123456)]), ctx);
ok('a figure no method gives → null with a reason, never a default', odd.method === null && /no listed method/.test(odd.why), JSON.stringify(odd));
const empty = Backfill.methodsReproducing(asset([]), ctx);
ok('nothing posted → null (never back-filled)', empty.method === null && /nothing posted/.test(empty.why));
const two = Backfill.methodsReproducing(asset([line('2026-27', 200000), line('2027-28', 200000)]), ctx);
ok('two years of 2,000.00 (a straight line on the original cost) → prime_cost', two.method === 'prime_cost', JSON.stringify(two));
const inPack = Pin.packAt({ country: 'IN' });
const none = Backfill.methodsReproducing(asset([line('2026-27', 100)], { currency: 'INR' }), { pack: inPack, entity: 'proprietor', currency: 'INR' });
ok('a basis that lists no method (IN proprietor) → null, nothing to choose', none.method === null, JSON.stringify(none));
const plan = Backfill.backfillPlan([asset([line('2026-27', 200000)]), asset([line('2026-27', 123456)], { asset_id: 'A2' }), asset([line('2026-27', 200000)], { asset_id: 'A3', dep_method: 'diminishing_value' }), asset([], { asset_id: 'A4' })], ctx);
ok('the plan sets A1 (from NULL, with its source), lists A2, leaves A3 (already chosen) and A4 (no history) alone',
  plan.set.length === 1 && plan.set[0].asset_id === 'A1' && plan.set[0].from === null && plan.set[0].to === 'prime_cost' && /dep_log figures/.test(plan.set[0].source) && plan.listed.length === 1 && plan.listed[0].asset_id === 'A2', JSON.stringify(plan));
const decoy = Backfill.backfillPlan([Object.assign(asset([line('2026-27', 200000)]), { shop_setting_method: 'diminishing_value' })], ctx);
ok('a shop setting never decides it: the same asset still reads prime_cost from its figures', decoy.set[0].to === 'prime_cost');
/* a shop pinned to an older pack is read under THAT pack: the pack of each posted year comes from packOn(the year's last day), never one latest pack for every year (DB-79) */
const askedDays = [];
const pinned = Backfill.methodsReproducing(asset([line('2026-27', 200000), line('2027-28', 200000)]), Object.assign({}, ctx, { packOn: (day) => { askedDays.push(day); return au; } }));
ok('each posted year asks for the pack in force on its last day (2027-06-30 and 2028-06-30) and still reads prime_cost', pinned.method === 'prime_cost' && askedDays.indexOf('2027-06-30') >= 0 && askedDays.indexOf('2028-06-30') >= 0, JSON.stringify([pinned, askedDays]));
const withoutPin = Backfill.methodsReproducing(asset([line('2026-27', 200000)]), ctx);
ok('with no pin given the one pack is used for every year (the same answer)', withoutPin.method === 'prime_cost');
const unreadable = Backfill.methodsReproducing(asset([{ ref: 'depreciation:nonsense', fy: 'not-a-year', minor: 100 }]), ctx);
ok('FAIL CLOSED: a posted line naming a year the pack does not know → null with a reason, never a throw and never a method', unreadable.method === null && /does not know/.test(unreadable.why), JSON.stringify(unreadable));
/* the script that writes the SQL file Athi runs: one UPDATE for the asset set, a comment for the one left NULL, nothing for the one already chosen, and it never connects */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const exportFile = path.join(os.tmpdir(), 'dep-method-export-' + process.pid + '.json');
fs.writeFileSync(exportFile, JSON.stringify([{ entity_id: 'E1', country: 'AU', entity_basis: 'company', currency: 'AUD', assets: [asset([line('2026-27', 200000)]), asset([line('2026-27', 123456)], { asset_id: 'A2' }), asset([line('2026-27', 200000)], { asset_id: 'A3', dep_method: 'diminishing_value' })] }]));
const written = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'dep-method-backfill.cjs'), exportFile], { encoding: 'utf8', windowsHide: true });
fs.unlinkSync(exportFile);
const sql = written.stdout || '';
ok('the script writes ONE guarded UPDATE for the asset set (WHERE dep_method IS NULL), a LEFT NULL comment for the one no method reproduces, nothing for the chosen one',
  written.status === 0 && (sql.match(/^UPDATE fixed_asset/gm) || []).length === 1 && /dep_method = 'prime_cost' WHERE entity_id = 'E1' AND asset_id = 'A1' AND dep_method IS NULL/.test(sql) && /LEFT NULL .*asset A2/.test(sql) && !/A3/.test(sql), written.stderr + sql);
/* a shop PINNED to an older pack (b914 pack_version / pack_history): the script reads each year under the version in force on that day. Reverting the script to packAt({ country }) turns these red. */
const runScript = (shopFields) => {
  const file = path.join(os.tmpdir(), 'dep-method-pin-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.json');
  fs.writeFileSync(file, JSON.stringify([Object.assign({ entity_id: 'E1', country: 'AU', entity_basis: 'company', currency: 'AUD', assets: [asset([line('2026-27', 200000)])] }, shopFields)]));
  const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'dep-method-backfill.cjs'), file], { encoding: 'utf8', windowsHide: true });
  fs.unlinkSync(file);
  return out;
};
const unpinned = runScript({});
const pinnedHistory = runScript({ pack_version: '1.0.0', pack_history: [{ from: '2020-01-01', version: '1.0.0' }, { from: '2027-01-01', version: '1.0.3' }] });
const pinnedStamp = runScript({ pack_version: '1.0.0' });
const latestAu = Pin.packAt({ country: 'AU' }).version;
ok('no pin: the latest AU pack is read and the file says which (pack ' + latestAu + ')', unpinned.status === 0 && unpinned.stdout.includes('(pack ' + latestAu + ')'), unpinned.stdout);
ok('a two-version history follows the pinned one: the year ending 2027-06-30 is read under 1.0.3 (the version in force that day), not the latest', pinnedHistory.status === 0 && /\(pack 1\.0\.3\)/.test(pinnedHistory.stdout) && !pinnedHistory.stdout.includes('(pack ' + latestAu + ')'), pinnedHistory.stdout);
ok('a single stamp pins every year to that version (pack 1.0.0)', pinnedStamp.status === 0 && /\(pack 1\.0\.0\)/.test(pinnedStamp.stdout), pinnedStamp.stdout);
const unknownPin = runScript({ pack_version: '9.9.9' });
ok('a version this build does not hold stops the run (non-zero exit) with BOOKS_PACK_VERSION_UNKNOWN, no SQL written', unknownPin.status !== 0 && /BOOKS_PACK_VERSION_UNKNOWN/.test(unknownPin.stderr) && !/UPDATE fixed_asset/.test(unknownPin.stdout), unknownPin.stderr.slice(0, 300));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
