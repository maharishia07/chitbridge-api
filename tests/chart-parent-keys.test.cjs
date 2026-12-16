// @guard
'use strict';
/**
 * tests/chart-parent-keys.test.cjs — walk 16 Dec 2026 (BIZ-new-1, business run on a pack-seeded AU shop): the chart a pack seeds hangs every ledger under its GROUP.
 * Before: seedChart / chart preview / addChartAdditions built key -> code over ALL rows; a pack that uses one key for a group AND a ledger (AU 'sales': group G4000 and the Sales ledger 4000, 'purchases', 'suspense'; IN 'capital', 'bank_od')
 * let the ledger win, so Sales 4000 got NO parent and 4010 hung under the ledger 4000: the Sales group could not be found, and the practice year on year read 60,000 for 360,000.
 * Now: ONE helper, books-chart-rows.groupCodeByKey (group rows only), read by all three. This guard walks EVERY registered pack's own seeded rows (chartRows), not a hand-built chart.
 * HAND (AU): Sales 4000, 4010, 4020, 4030, 4090 -> G4000; Purchases 5000, 5050, 5090 -> G5000; Suspense 2900 -> G2900.
 * Goes red when: a site builds its own key map · a parent key resolves to a ledger · any pack row has no group parent.
 * Run: node tests/chart-parent-keys.test.cjs
 * UNIT      lib/books-chart-rows.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const Engines = require('../lib/books-engines'), ChartRows = require('../lib/books-chart-rows'), Regulation = require('../lib/regulation');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); } };
const lib = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
const parentCodeOf = (rows, code) => { const row = rows.find((item) => item.code === code); return row && row.parent ? ChartRows.groupCodeByKey(rows).get(row.parent) || null : null; };

t('every registered pack: each seeded row with a parent key resolves to a GROUP row (never to a ledger)', () => {
  const packs = Regulation.list(); assert.ok(packs.length >= 8, 'the registered packs');
  for (const pack of packs) {
    const rows = Engines.chartRows(pack), groupCodes = new Set(rows.filter((item) => item.is_group).map((item) => item.code)), byKey = ChartRows.groupCodeByKey(rows);
    for (const row of rows.filter((item) => item.parent)) assert.ok(groupCodes.has(byKey.get(row.parent)), pack.country + ': ' + row.code + ' parent key ' + row.parent + ' does not resolve to a group');
  }
});
t('AU as seeded: Sales 4000, 4010, 4020, 4030, 4090 under G4000; Purchases 5000, 5050, 5090 under G5000; Suspense 2900 under G2900', () => {
  const rows = Engines.chartRows(Regulation.packFor('AU'));
  for (const code of ['4000', '4010', '4020', '4030', '4090']) assert.strictEqual(parentCodeOf(rows, code), 'G4000', code);
  for (const code of ['5000', '5050', '5090']) assert.strictEqual(parentCodeOf(rows, code), 'G5000', code);
  assert.strictEqual(parentCodeOf(rows, '2900'), 'G2900');
});
t('the OLD map (all rows) is what broke it: the key sales resolves to the ledger 4000, the helper to G4000', () => {
  const rows = Engines.chartRows(Regulation.packFor('AU')), oldMap = new Map(rows.map((item) => [item.key, item.code]));
  assert.strictEqual(oldMap.get('sales'), '4000'); assert.strictEqual(ChartRows.groupCodeByKey(rows).get('sales'), 'G4000');
});
t('the three seeding sites read the ONE helper and keep no key map of their own', () => {
  for (const file of ['books.js', 'books-store-pack.js']) {
    const text = lib(file);
    assert.ok(text.includes('groupCodeByKey('), file + ' reads groupCodeByKey');
    assert.ok(!/new Map\(rows\.map\(\(item\) => \[item\.key, item\.code\]\)\)/.test(text), file + ' still builds its own key map');
  }
  assert.ok(lib('books.js').includes('chartRowsWithParentCode(') && lib('books-chart-rows.js').includes('groupCodeByKey(rows)'), 'the country correction lays the chart through the same helper');
});
t('fail-closed: a parent key that names no group resolves to NOTHING (a null parent), never to a ledger; an empty pack lays no rows', () => {
  assert.strictEqual(ChartRows.groupCodeByKey([{ key: 'x', code: '1', is_group: false }]).get('x'), undefined);
  assert.strictEqual(ChartRows.chartRowsWithParentCode({ groups: [], ledgers: [] }).length, 0);
});
t('BIZ-new-2: the Overview To collect / To pay money is books-dues.controlTotals (Home\'s figure), not the party-list heads', () => {
  const text = lib('books-mis.js');
  assert.ok(text.includes('Dues.controlTotals('), 'reads controlTotals');
  assert.ok(!/minor: heads\.rcv\.total_minor/.test(text) && !/diffMinor\(0, heads\.pay\.total_minor/.test(text), 'no party-head money left');
});
console.log('\n  ' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
