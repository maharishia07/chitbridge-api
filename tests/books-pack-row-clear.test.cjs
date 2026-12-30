'use strict';
/**
 * tests/books-pack-row-clear.test.cjs — a country pack version that adds a ledger is tried against a shop that already uses that number and that name. Offline. OWNER cb-accounting · RISK money
 * Every registered country pack, every row carrying since_version: a new one is tried the day it is added, nothing to enrol.
 */
// @guard
const path = require('path');
const API = path.join(__dirname, '..');
const engines = require(path.join(API, 'lib', 'books-engines'));
const { clear } = require(path.join(API, 'lib', 'books-pack-clear'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) pass++; else fail++; console.log((cond ? '  ok   ' : '  FAIL ') + what + (cond || info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 500))); };
const rowsOf = (pack) => [].concat(pack.ledgers || [], pack.expense_classes || [], pack.income_classes || []);
const own = (code, name, group) => ({ account_id: 'own' + code, code, name, role: null, is_group: false, active: true, parent_id: 'g-' + group });
const groupRows = (pack) => (pack.groups || []).map((group) => ({ account_id: 'g-' + group.code, code: engines.groupCode(group), name: group.name, is_group: true, role: null, active: true }));

let tried = 0;
for (const country of ['AU', 'IN', 'AE', 'NZ']) {
  const pack = engines.packs().packFor(country);
  for (const row of rowsOf(pack).filter((one) => one.since_version && one.role)) {
    tried++;
    const what = country + ' ' + row.code + ' ' + row.name;
    for (const [how, ledger] of [['the number', own(row.code, 'Own ledger', row.group)], ['the name', own(String(Number(row.code) + 1), row.name, row.group)], ['both', own(row.code, row.name, row.group)], ['the number, retired', Object.assign(own(row.code, 'Old ledger', row.group), { active: false })], ['the name, retired', Object.assign(own(String(Number(row.code) + 1), row.name, row.group), { active: false })]]) {
      const chart = groupRows(pack).concat([ledger]);
      let laid = null, why = '';
      try { laid = engines.packWith(pack, chart); } catch (failure) { why = failure.message; }
      ok(what + ': the shop holds ' + how + ', the rules still read', !!laid, why);
      if (!laid) continue;
      const moved = rowsOf(clear(pack, chart)).find((one) => one.role === row.role);
      ok(what + ': ' + how + ', the pack row stands clear of the shop\'s own', String(moved.code) !== String(ledger.code) && moved.name.toLowerCase() !== ledger.name.toLowerCase(), [moved.code, moved.name]);
      /* once written, the written ledger counts, whatever the shop adds later */
      const written = { account_id: 'w', code: moved.code, name: moved.name, role: row.role, is_group: false, active: true };
      const later = chart.concat([written, own(String(Number(moved.code) + 2), 'Added later', row.group)]);
      ok(what + ': ' + how + ', a written row does not move again', rowsOf(clear(pack, later)).find((one) => one.role === row.role).code === moved.code);
    }
  }
  ok(country + ': a shop with no ledger of its own reads the pack as written', clear(pack, groupRows(pack)) === pack);
}
ok('the walk met the added rows', tried >= 2, tried);
/* refusal path and fail closed: what this step does not move is still refused, and a group with no free number refuses rather than merging two ledgers */
const au = engines.packs().packFor('AU');
const refused = (chart) => { try { engines.packWith(au, chart); return ''; } catch (failure) { return failure.message; } };
const old = rowsOf(au).find((one) => !one.since_version && one.role && one.group);
ok('a clash with a row that no version added is refused as before', /code clash/.test(refused(groupRows(au).concat([own(old.code, 'Own ledger', old.group)]))), old.code);
const fees = rowsOf(au).find((one) => one.role === 'bank_account_fees'), range = au.groups.find((group) => group.code === fees.group).range;
const full = groupRows(au);
for (let code = range[0]; code <= range[1]; code++) full.push(own(String(code), 'Own ' + code, fees.group));
ok('a group with no free number is refused, nothing is laid over the shop\'s own', /code clash|already/.test(refused(full)), refused(full));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
