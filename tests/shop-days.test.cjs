/**
 * shop-days.test.cjs — the shop's own list of days (lib/shop-days, REQ-SHOP-HOLIDAYS): what is cleaned at the door, one entry for one day, kind and name,
 * the refusal of a second add that differs only in "every year", the 500 cap, and a table that is not there yet. Pure: a stand-in database in memory.
 * Run: node tests/shop-days.test.cjs
 */
// @guard
'use strict';
const assert = require('assert');
const shopDays = require('../lib/shop-days');

/** a stand-in for withEntity: the rows of one table, answering the four statements the library sends */
function store(rows = []) {
  const db = {
    async query(sql, params) {
      if (/^SELECT count/.test(sql)) return { rows: [{ n: rows.length }] };
      if (/^INSERT/.test(sql)) {
        const [, date, name, kind, every_year] = params;
        const row = { id: 'id-' + (rows.length + 1), date, name, kind, every_year };
        rows.push(row);
        return { rows: [row] };
      }
      if (/^DELETE/.test(sql)) {
        const at = rows.findIndex((row) => row.id === params[1]);
        if (at >= 0) rows.splice(at, 1);
        return { rowCount: at >= 0 ? 1 : 0 };
      }
      if (/lower\(name\)/.test(sql)) return { rows: rows.filter((row) => row.date === params[1] && row.kind === params[2] && row.name.toLowerCase() === params[3].toLowerCase()) };
      return { rows: rows.slice() };
    }
  };
  return { rows, withEntity: (entity, fn) => fn(db) };
}
const PONGAL = { date: '2027-01-14', name: '  Pongal ', kind: 'holiday' };

(async () => {
  for (const [body, code] of [
    [{ ...PONGAL, date: '2027-02-29' }, 'DAY_NOT_A_DATE'],
    [{ ...PONGAL, date: '1999-12-31' }, 'DAY_NOT_A_DATE'],
    [{ ...PONGAL, name: '   ' }, 'DAY_NO_NAME'],
    [{ ...PONGAL, name: 'x'.repeat(61) }, 'DAY_NAME_LONG'],
    [{ ...PONGAL, kind: 'leave' }, 'DAY_KIND_UNKNOWN']
  ]) assert.strictEqual(shopDays.checkEntry(body).code, code, code);

  const one = store();
  const first = await shopDays.add(one.withEntity, 'shop', PONGAL, 'me');
  assert.strictEqual(first.added, true);
  assert.strictEqual(first.entry.name, 'Pongal');
  const again = await shopDays.add(one.withEntity, 'shop', { ...PONGAL, name: 'PONGAL' }, 'me');
  assert.strictEqual(again.added, false);
  assert.strictEqual(one.rows.length, 1);
  const other = await shopDays.add(one.withEntity, 'shop', { ...PONGAL, every_year: true }, 'me');
  assert.strictEqual(other.refused.code, 'DAY_ALREADY_THERE');
  assert.ok(/only this year/.test(other.refused.detail));
  assert.strictEqual((await shopDays.add(one.withEntity, 'shop', { ...PONGAL, kind: 'busy' }, 'me')).added, true, 'a day may carry two entries');

  const full = store(Array.from({ length: shopDays.MOST }, (_, index) => ({ id: 'f' + index, date: '2030-01-01', name: 'n' + index, kind: 'busy', every_year: false })));
  assert.strictEqual((await shopDays.add(full.withEntity, 'shop', PONGAL, 'me')).refused.code, 'DAY_LIST_FULL');

  assert.strictEqual(await shopDays.remove(one.withEntity, 'shop', first.entry.id), true);
  assert.strictEqual(await shopDays.remove(one.withEntity, 'shop', first.entry.id), false);

  const noTable = () => Promise.reject(Object.assign(new Error('no table'), { code: '42P01' }));
  assert.deepStrictEqual(await shopDays.list(noTable, 'shop'), { kept: false, entries: [] });
  assert.strictEqual((await shopDays.add(noTable, 'shop', PONGAL, 'me')).refused.code, 'SHOP_DAYS_NOT_READY');
  console.log('shop-days: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
