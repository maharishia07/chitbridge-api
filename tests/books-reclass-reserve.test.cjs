// @guard
/**
 * books-reclass-reserve.test.cjs — MOVEIN-RECLASS-1 (critic change 2 and 6): a moved ledger's later months get a code from a block at the top of its new group's range (lib/books-class-reserve.json).
 * The block must hold NO pack row in ANY registered version of that country's pack — so an engines pin bump that adds a ledger inside a block fails HERE, not as a 409 on every report of a shop.
 * Hostile: a full block (all codes taken) answers null (refused in words); allocation goes from the top down; a group with no block takes nothing.
 */
'use strict';
process.env.DATABASE_URL = process.env.DATABASE_URL || '';
const R = require('../lib/books-class-as-at');
const reg = require('../lib/regulation');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const packs = reg.list();
for (const [country, groups] of Object.entries(R.RESERVE_TABLE)) {
  const pack = packs.find((x) => x.country === country);
  ok(country + ' is a registered pack', !!pack);
  if (!pack) continue;
  const versions = (Array.isArray(pack.previous) ? pack.previous : []).concat([pack]);
  const used = new Set(versions.flatMap((p) => [].concat(p.ledgers || [], p.expense_classes || [], p.income_classes || [], p.retired || []).map((x) => String(x.code))));
  for (const [key, row] of Object.entries(groups)) {
    const g = (pack.groups || []).find((x) => x.code === key);
    ok(country + '/' + key + ' is a group of the pack with the same range', !!g && String(g.range) === String(row.range));
    ok(country + '/' + key + ' block sits inside the range', row.block.every((c) => Number(c) >= row.range[0] && Number(c) <= row.range[1]));
    const clash = row.block.filter((c) => used.has(c));
    ok(country + '/' + key + ' block holds no pack row in any version', clash.length === 0, 'a pack row sits in the reserved block: ' + clash.join(','));
  }
}
const some = Object.keys(R.RESERVE_TABLE.AU)[0];
const block = R.reservedCodes('AU', some);
ok('allocation goes from the top of the range down', R.allocate('AU', some, []) === block[0] && R.allocate('AU', some, [block[0]]) === block[1]);
ok('a full block answers null (the write path refuses in words)', R.allocate('AU', some, block) === null);
ok('a group with no block takes nothing', R.reservedCodes('AU', 'no_such_group').length === 0 && R.allocate('AU', 'no_such_group', []) === null);
ok('an unknown country has no block', R.reservedCodes('ZZ', some).length === 0);
if (process.argv.includes('--write')) writeTable();
console.log((fail ? 'FAILED ' : '') + pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;

/** --write regenerates lib/books-class-reserve.json: per country and group, the top of the range that no pack row uses in ANY version (run once; a pack bump never edits it) */
function writeTable() {
  const BLOCK_WANTED = 20, BLOCK_MINIMUM = 5, table = {};
  for (const pack of packs) {
    const versions = (Array.isArray(pack.previous) ? pack.previous : []).concat([pack]);
    const packCodes = new Set(versions.flatMap((version) => [].concat(version.ledgers || [], version.expense_classes || [], version.income_classes || [], version.retired || []).map((row) => Number(row.code))));
    for (const group of pack.groups || []) {
      if (!group.range) continue;
      const [rangeStart, rangeEnd] = group.range, block = [];
      for (let code = rangeEnd; code >= rangeStart && block.length < BLOCK_WANTED && !packCodes.has(code); code--) block.push(String(code));
      if (block.length >= BLOCK_MINIMUM) (table[pack.country] = table[pack.country] || {})[group.code] = { range: [rangeStart, rangeEnd], block };
    }
  }
  require('fs').writeFileSync(require('path').join(__dirname, '..', 'lib', 'books-class-reserve.json'), JSON.stringify(table, null, 1) + '\n');
}
