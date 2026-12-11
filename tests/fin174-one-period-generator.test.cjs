// @guard
/**
 * tests/fin174-one-period-generator.test.cjs — FIN-174 (walk 9 Dec CW-03, ACC-411): ONE rule for "which return periods exist and are owed", read by Cash, the To do, the tax page and the Year close.
 * FIXTURE   books start 2026-11-01 (NZ monthly, AU quarterly, AE staggered, IN no table); real engine period tables.
 * HAND      the owed-from day is books-start.owedFromOf (RW-05, #1785: the ONE day, already on develop); this file adds the ONE period-table door (books-period.periodsOfYear). A period whose last day is before the day is not listed: NZ Jan/Feb 2026 are out, Nov 2026 is in;
 *           a period ending exactly on the owed-from day stays in, the day before drops. AU quarter ending 2026-09-30 is out. AE stagger-1 periods ending before 1 Nov 2026 are out. IN has no table: nothing listed, nothing broken.
 * FAILS WHEN: a lib file outside books-period / gst-returns calls gst-returns.periodsFor (a second period generator); or a route builds a period table.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { endedOwed } = require('../lib/books-cashflow-return');
const Period = require('../lib/books-period');
let checks = 0;
const same = (actual, expected, say) => { checks++; assert.deepStrictEqual(actual, expected, say); };
const ids = (list) => list.map((item) => item.period);

(async () => {
  /* the real tables, 4 countries, cut by the ONE day through the cash plan's own filter */
  const monthly = { frequency: 'monthly' };
  const packOf = (country) => require('../lib/regulation').packFor(country);
  const tables = {
    NZ: Period.returnPeriods(packOf('NZ'), monthly, '2026-12-10').periods,
    AU: Period.returnPeriods(packOf('AU'), {}, '2026-12-10').periods,
    AE: Period.returnPeriods(packOf('AE'), { stagger: '1' }, '2026-12-10').periods
  };
  for (const [country, table] of Object.entries(tables)) {
    const listed = endedOwed(table, '2027-02-01', new Set(), '2026-11-01');
    assert.ok(table.some((item) => item.end < '2026-11-01'), country + ': the table does reach back before the books (the case is real)');
    same(listed.filter((item) => item.end < '2026-11-01').length, 0, country + ': nothing that ended before the books is listed');
    assert.ok(listed.length > 0, country + ': periods from the books start on are still listed (both directions)');
    checks += 2;
  }
  same(ids(endedOwed(tables.NZ, '2027-02-01', new Set(), '2026-11-01')).slice(0, 2), ['2026-11', '2026-12'], 'NZ monthly: Nov and Dec 2026, oldest first; Jan/Feb 2026 are gone');
  same(endedOwed(tables.NZ, '2027-02-01', new Set(), '2026-11-30').map((item) => item.period)[0], '2026-11', 'a period ending exactly on the owed-from day stays in');
  same(endedOwed(tables.NZ, '2027-02-01', new Set(), '2026-12-01').map((item) => item.period)[0], '2026-12', 'the day after the end: it drops');
  same(Period.periodsOfYear(packOf('IN'), '2026-27', 'quarterly').periods, [], 'IN has no period table: nothing listed');

  /* the guard: one generator, one chain */
  const libDir = path.join(__dirname, '..', 'lib');
  const callers = fs.readdirSync(libDir).filter((f) => f.endsWith('.js') && !/^(gst-returns|books-period|tax-engine\.browser|reg-[a-z-]+)\.js$/.test(f))
    .filter((f) => /\.periodsFor\(|\bperiodsFor\(/.test(fs.readFileSync(path.join(libDir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  same(callers, [], 'no lib file outside books-period asks the engine for a period table: books-period.periodsOfYear / returnPeriods are the one door');
  const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const routeCallers = fs.readdirSync(path.join(__dirname, '..', 'routes')).filter((f) => f.endsWith('.js') && /periodsFor\(/.test(src('routes/' + f)));
  same(routeCallers, [], 'no route builds a period table either');
  console.log('fin174-one-period-generator: ok · ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
