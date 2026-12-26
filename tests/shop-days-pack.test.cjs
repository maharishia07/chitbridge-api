/**
 * shop-days-pack.test.cjs — the accountant's pack leaves the shop's own days out of its change log (REQ-SHOP-HOLIDAYS; lib/books-pack packChanges).
 * A day is added and removed through lib/shop-days, so the real change writer writes both rows; the pack's list for that year holds neither, a locked month still stands in it, and the log keeps all three.
 * The file and its count are made from that one list. Pure: a stand-in database in memory. Run: node tests/shop-days-pack.test.cjs
 */
// @guard
// @type: unit
'use strict';
let checks = 0;
const assert = new Proxy(require('assert'), { get: (target, key) => (typeof target[key] === 'function' ? (...given) => { checks++; return target[key](...given); } : target[key]) });
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

/** the change log and the one day, in memory */
const log = [{ table_name: 'fiscal_period', row_id: '2026-27/04', field: 'status', old: 'open', new: 'locked' }];
const day = { id: '3f2c1f0e-0000-4000-8000-000000000001', date: '2027-01-14', name: 'Pongal', kind: 'holiday', every_year: false };
const db = {
  async query(sql, params) {
    if (/^INSERT INTO books_change_log/.test(sql)) {
      const [, by, table_name, row_id, field, old, next] = params;
      log.push({ by, table_name, row_id, field, old, new: next });
      return { rows: [] };
    }
    if (/FROM books_change_log/.test(sql)) return { rows: log.slice() };
    if (/^INSERT/.test(sql) || /^DELETE/.test(sql)) return { rows: [day] };
    return { rows: /^SELECT count/.test(sql) ? [{ n: 0 }] : [] };
  }
};
const withEntity = async (entity, work) => work(db);

const shopDays = require('../lib/shop-days');
const pack = require('../lib/books-pack');

(async () => {
  await shopDays.addDay(withEntity, 'shop', { date: day.date, name: day.name, kind: day.kind }, 'me');
  await shopDays.remove(withEntity, 'shop', day.id, 'me');
  assert.deepStrictEqual(log.map((row) => row.field), ['status', 'added', 'removed'], 'the log keeps both rows of the day');
  const carried = await pack.packChanges(db, 'shop', { start: '2026-07-01', end: '2027-06-30' });
  assert.deepStrictEqual(carried.map((row) => row.table_name), ['fiscal_period'], 'no row of the day; the locked month stands');
  assert.ok(!JSON.stringify(carried).includes(day.name), "the owner's words are not in the pack's list");
  assert.strictEqual(log.length, 3, 'reading for the pack removes nothing from the log');
  const source = fs.readFileSync(path.join(root, 'lib', 'books-pack.js'), 'utf8');
  assert.ok(/changeLogCsv\(readings\.changes\), rows: readings\.changes\.length/.test(source) && /changes: await packChanges\(/.test(source), 'the file and its count are made from that one list');
  console.log('shop-days-pack: ok');
  console.log('  ' + checks + ' checks');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
