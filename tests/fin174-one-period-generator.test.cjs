// @guard
/**
 * tests/fin174-one-period-generator.test.cjs — FIN-174 (walk 9 Dec CW-03, ACC-411): ONE rule for "which return periods exist and are owed", read by Cash, the To do, the tax page and the Year close.
 * FIXTURE   books start 2026-11-01 (NZ monthly, AU quarterly, AE staggered, IN no table); real engine period tables; the stub handle answers the registration read.
 * HAND      owedFromDay = the LATER of the books start and the registration day (firstOwedDay). A period whose last day is before it is not listed: NZ Jan/Feb 2026 (due 28 Feb / 28 Mar 2026) are out, Nov 2026 is in;
 *           a period ending exactly on the owed-from day stays in, the day before drops; no registration day: the books start alone; no start at all: nothing is before.
 *           AU quarter ending 2026-09-30 is out, 2026-12-31 in. AE stagger-1 periods ending before 1 Nov 2026 are out. IN has no table: nothing listed, nothing broken.
 * FAILS WHEN: Cash (earlierReturns → endedOwed) reads the books start instead of owedFromDay; a lib file outside books-period / gst-returns calls gst-returns.periodsFor (a second period generator); or firstOwedDay is chained outside books-return-registration.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Reg = require('../lib/books-return-registration');
const { endedOwed } = require('../lib/books-cashflow-return');
const Period = require('../lib/books-period');
let checks = 0;
const same = (actual, expected, say) => { checks++; assert.deepStrictEqual(actual, expected, say); };
const handle = (registered_on, created) => ({ query: async () => ({ rows: [{ registered_on, created }] }) });
const ids = (list) => list.map((item) => item.period);

(async () => {
  /* the ONE day */
  same(await Reg.owedFromDay(handle(null, null), 'E', '2026-11-01'), '2026-11-01', 'no registration day: the books start alone');
  same(await Reg.owedFromDay(handle('2026-12-01', null), 'E', '2026-11-01'), '2026-12-01', 'registered after the books start: the registration day wins');
  same(await Reg.owedFromDay(handle('2026-07-01', null), 'E', '2026-11-01'), '2026-11-01', 'registered before the books start: the books start wins');
  same(await Reg.owedFromDay(handle(null, null), 'E', null), null, 'nothing known: no day');
  same(await Reg.owedFromDay(handle(null, '2026-12-02'), 'E', null), '2026-12-02', 'no entries yet: the day the shop was created stands in');
  same(await Reg.owedFromDay(handle(null, '2026-12-02'), 'E', '2026-11-01'), '2026-11-01', 'entries held: the created day is not read');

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
  const chains = fs.readdirSync(libDir).filter((f) => f.endsWith('.js') && f !== 'books-return-registration.js')
    .filter((f) => /firstOwedDay\(/.test(fs.readFileSync(path.join(libDir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  same(chains, [], 'firstOwedDay is chained only inside books-return-registration (owedFromDay)');
  /* the readers take the ONE day (source pins: a reader that goes back to the books start alone fails here) */
  const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const cash = src('lib/books-cashflow-return.js'), start = src('lib/books-start.js'), todo = src('lib/books-todo.js'), registration = src('lib/books-return-registration.js');
  same(cash.includes("owedFromDay(db, entity, await require('./books-start').startOf") && /endedOwed\(table\.periods, before, closed, owedFrom\)/.test(cash), true, 'Cash: earlierReturns cuts at owedFromDay');
  same(/closedOf, owedFrom, held\.frequency\)/.test(start) && /owedFromDay\(handle, entity, start\)/.test(start), true, 'To do: overdueAndStart hands owedFromDay to overdueReturns');
  same(/returnDueNext\(handle, entity, pack, shopDay, closedOf, owedFrom\)/.test(todo), true, 'To do: the due-next row reads owedFrom');
  same(/owedFromDay\(handle, entity, booksStartDay\)/.test(registration) && /owedFromDay\(handle, entity, await/.test(registration), true, 'Tax page and Year close read owedFromDay');
  const routeCallers = fs.readdirSync(path.join(__dirname, '..', 'routes')).filter((f) => f.endsWith('.js') && /periodsFor\(/.test(src('routes/' + f)));
  same(routeCallers, [], 'no route builds a period table either');
  console.log('fin174-one-period-generator: ok · ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exit(1); });
