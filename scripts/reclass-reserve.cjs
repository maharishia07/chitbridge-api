'use strict';
/** scripts/reclass-reserve.cjs — writes lib/books-class-reserve.json: per country and group, the block of codes at the top of the group's range that no pack row uses in ANY registered version (MOVEIN-RECLASS-1). Run once; a pack bump never edits it: tests/books-reclass-reserve.test.cjs fails when a pack row lands in a block. */
process.env.DATABASE_URL = process.env.DATABASE_URL || '';
const fs = require('fs'), path = require('path');
const reg = require('../lib/regulation');
const WANT = 20, MIN = 5;
const out = {};
for (const pack of reg.list()) {
  const versions = (Array.isArray(pack.previous) ? pack.previous : []).concat([pack]);
  const codes = new Set(versions.flatMap((p) => [].concat(p.ledgers || [], p.expense_classes || [], p.income_classes || [], p.retired || []).map((x) => Number(x.code))));
  for (const g of pack.groups || []) {
    if (!g.range) continue;
    const [low, high] = g.range;
    let top = high; const block = [];
    while (top >= low && block.length < WANT && !codes.has(top)) block.push(String(top--));
    if (block.length >= MIN) (out[pack.country] = out[pack.country] || {})[g.code] = { range: [low, high], block };
  }
}
fs.writeFileSync(path.join(__dirname, '..', 'lib', 'books-class-reserve.json'), JSON.stringify(out, null, 1) + '\n');
console.log(Object.keys(out).map((c) => c + ':' + Object.keys(out[c]).length).join(' '));
