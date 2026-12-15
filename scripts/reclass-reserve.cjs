'use strict';
/**
 * scripts/reclass-reserve.cjs — writes lib/books-class-reserve.json (MOVEIN-RECLASS-1): per country and pack group, the block of codes at the top of the group's range that no pack row uses in ANY registered version.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the one block table a moved ledger's virtual code is drawn from
 * CALLED BY by hand, once (a pack bump never edits the table: tests/books-reclass-reserve.test.cjs fails when a pack row lands in a block)
 * FLOW      regulation.list() packs and their previous versions ──▶ per group the free top of the range ──▶ lib/books-class-reserve.json
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || '';
const fs = require('fs');
const path = require('path');
const registry = require('../lib/regulation');
const BLOCK_WANTED = 20;
const BLOCK_MINIMUM = 5;
const table = {};
for (const pack of registry.list()) {
  const versions = (Array.isArray(pack.previous) ? pack.previous : []).concat([pack]);
  const packCodes = new Set(versions.flatMap((version) => [].concat(version.ledgers || [], version.expense_classes || [], version.income_classes || [], version.retired || []).map((row) => Number(row.code))));
  for (const group of pack.groups || []) {
    if (!group.range) continue;
    const [rangeStart, rangeEnd] = group.range;
    const block = [];
    for (let code = rangeEnd; code >= rangeStart && block.length < BLOCK_WANTED && !packCodes.has(code); code--) block.push(String(code));
    if (block.length >= BLOCK_MINIMUM) (table[pack.country] = table[pack.country] || {})[group.code] = { range: [rangeStart, rangeEnd], block };
  }
}
fs.writeFileSync(path.join(__dirname, '..', 'lib', 'books-class-reserve.json'), JSON.stringify(table, null, 1) + '\n');
console.log(Object.keys(table).map((country) => country + ':' + Object.keys(table[country]).length).join(' '));
