// @guard
/**
 * books-start-pattern-a.test.cjs — PATTERN-A (walk 2 Dec 2026, W-11 · W-13 · W-15): EVERY PERIOD READER RESPECTS THE BOOKS' START (lib/books-start).
 * FIXTURE   a fresh AU shop: GST registered 1 Jul 2026, books switched on 2 Dec 2026 (mid-year), nothing posted yet; today 2026-12-02; FY 2026-27 months all open.
 * HAND-COMPUTED
 *   the start = 2026-12-02 (the switch-on day; no entry yet). FY27 Q1 (Jul-Sep, due 28 Oct) ended before it: NOT overdue, NOT closable at nil, not a sign-off gap; the To do says so once and offers the way in.
 *   Q2 (Oct-Dec) is not before it (it ends 31 Dec). A shop that posted an entry dated 15 Jul starts 1 Jul: Q1 IS its books (the earlier of switch-on and first entry month).
 *   Before this change a shop with no entry had NO start, so Q1 read overdue: the RED lines below keep that old reading (start null) beside the new one.
 * GUARD     a reader of return periods or months that never names lib/books-start fails (the last block): a new reader cannot forget the start.
 * Run: node tests/books-start-pattern-a.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const BS = require(path.join(__dirname, '..', 'lib', 'books-start.js'));
const R = require(path.join(__dirname, '..', 'lib', 'return-overdue.js'));
const B = require(path.join(__dirname, '..', 'lib', 'books.js'));
const P = require(path.join(__dirname, '..', 'lib', 'books-practice.js'));
const Y = require(path.join(__dirname, '..', 'lib', 'books-year-past.js'));
const MA = require(path.join(__dirname, '..', 'lib', 'books-month-advice.js'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const ends = ['07-31', '08-31', '09-30', '10-31', '11-30', '12-31', '01-31', '02-28', '03-31', '04-30', '05-31', '06-30'];
const monthsOf = (fy, firstYear, status) => ends.map((e, i) => { const yr = i < 6 ? firstYear : firstYear + 1; return { fiscal_year: fy, period: i + 1, start_date: yr + '-' + e.slice(0, 2) + '-01', end_date: yr + '-' + e, status }; });
const FY27 = monthsOf('2026-27', 2026, 'open');
const SHOP = { country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', enabled: true, enabled_at: '2026-12-02T03:00:00.000Z' };
const today = '2026-12-02';
const pack = B.packOf(SHOP);
const nothingClosed = () => false;
const labels = (list) => list.map((item) => item.label).join(',');

console.log('· the start: one read');
ok('switched on 2 Dec, nothing posted: the start is the switch-on day (the shop\'s day)', BS.startDay(SHOP, null) === '2026-12-02', String(BS.startDay(SHOP, null)));
ok('the first entry is in July: the start is the EARLIER, 1 Jul', BS.startDay(SHOP, { start_date: '2026-07-01' }) === '2026-07-01');
ok('not switched on and nothing posted: no start (none is before)', BS.startDay({ country: 'AU' }, null) === null);
ok('a period ending before the start is before; one that holds it is not; no start = none', BS.isBefore('2026-09-30', '2026-12-02') && !BS.isBefore('2026-12-31', '2026-12-02') && !BS.isBefore('2026-09-30', null));

console.log('· W-11: the overdue BAS (the To do, Home and the firm\'s row ask one rule)');
const oldReading = R.overdueReturns(pack, today, ['2026-27'], nothingClosed, null);
ok('RED before the fix: with no start, FY27 Q1 reads overdue (the walk\'s finding)', oldReading.length === 1 && /Q1/.test(oldReading[0].label), labels(oldReading));
const fresh = R.overdueReturns(pack, today, ['2026-27'], nothingClosed, '2026-12-02');
ok('GREEN: with the start 2 Dec, nothing is overdue', fresh.length === 0, labels(fresh));
const started = R.overdueReturns(pack, today, ['2026-27'], nothingClosed, '2026-07-01');
ok('a shop whose books start 1 Jul owes Q1: still overdue (the rule is not "never")', started.length === 1, labels(started));
const firmRows = B.markBeforeBooks(FY27, BS.startDay(SHOP, null));
ok('the firm\'s row: months Jul-Nov are before the books, Dec is not', firmRows.filter((row) => row.before_books).length === 5 && !firmRows[5].before_books);
ok('the firm\'s row says no overdue BAS for the fresh shop', P.basOf(SHOP, today, firmRows).overdue === null, JSON.stringify(P.basOf(SHOP, today, firmRows).overdue));
ok('RED reading kept: the same shop with the start unknown shows the old overdue', !!P.basOf(SHOP, today, FY27).overdue);

console.log('· W-13: the BAS list marks the period before the books');
const table = [{ period: '2026-Q1', label: 'FY27 Q1', start: '2026-07-01', end: '2026-09-30', due: '2026-10-28' }, { period: '2026-Q2', label: 'FY27 Q2', start: '2026-10-01', end: '2026-12-31', due: '2027-02-28' }];
const listed = Y.withStates(table, [{ periods: [{ period: '2026-Q1', closed: false, how: 'open' }, { period: '2026-Q2', closed: false, how: 'open' }] }], today, '2026-12-02');
ok('FY27 Q1 carries before_books and is not overdue; Q2 carries neither', listed[0].before_books === true && !listed[0].overdue && !listed[1].before_books && !listed[1].overdue, JSON.stringify(listed));

console.log('· W-11: the To do row names the start and offers the way in; the close is refused');
const handleOf = (row) => ({ query: async () => ({ rows: [row] }) });
const outside = (async () => {
  const periods = await BS.outsideReturns(handleOf({ registered_on: '2026-07-01', created: '2026-12-02' }), 'e1', pack, '2026-12-02', today);
  ok('the periods before the books start that the shop owed: FY27 Q1 only', periods.length === 1 && /^FY27 Q1\b/.test(periods[0].label), labels(periods)); /* the engine's label may carry the months after the name (FY27 Q1 (Jul-Sept 2026)); the period is the same */
  const rows = [];
  BS.addOutsideRow((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), periods, '2026-12-02', 'BAS');
  const row = rows[0] || {};
  ok('one row, books_start_outside: names 2 Dec 2026 and FY27 Q1, says nothing is owed, offers the opening balances', row.kind === 'books_start_outside' && /2 Dec 2026/.test(row.words) && /FY27 Q1/.test(row.words) && /lodged outside/.test(row.words) && row.action && row.action.screen === 'opening', JSON.stringify(row));
  const none = await BS.outsideReturns(handleOf({ registered_on: '2026-07-01' }), 'e1', pack, null, today);
  ok('no start known: no such row', none.length === 0);
  const early = await BS.outsideReturns(handleOf({ registered_on: '2026-12-01' }), 'e1', pack, '2026-12-02', today);
  ok('registered on 1 Dec (after Q1): Q1 was never owed, so no row', early.length === 0, labels(early));
  /* W-18 round: the rows come from the PACK (returns.outside_rows), the periods from its first frequency; AE lists none, and no country literal is read here */
  const ae = require('../lib/country').packFor('AE');
  const aeRows = await BS.outsideReturns(handleOf({ registered_on: '2026-07-01', created: '2026-12-02' }), 'e1', ae, '2026-12-02', today);
  ok('AE (no outside_rows in its pack): no row, whatever its return is', aeRows.length === 0, labels(aeRows));
  const monthlyFirst = Object.assign({}, pack, { returns: Object.assign({}, pack.returns, { frequencies: ['monthly', 'quarterly'] }) });
  const monthly = await BS.outsideReturns(handleOf({ registered_on: '2026-07-01', created: '2026-12-02' }), 'e1', monthlyFirst, '2026-12-02', today);
  ok('the period is the first frequency of the pack, not a hard-coded quarterly: monthly first lists Jul to Nov (5 periods)', monthly.length === 5, labels(monthly));
  const noField = Object.assign({}, pack, { returns: Object.assign({}, pack.returns, { outside_rows: undefined }) });
  ok('a pack without the field lists none (a pinned older version, or another country)', (await BS.outsideReturns(handleOf({ registered_on: '2026-07-01' }), 'e1', noField, '2026-12-02', today)).length === 0);
  const stub = { query: async (sql) => (/fiscal_period/.test(sql) ? { rows: FY27 } : { rows: [] }) };
  let refused = null;
  try { await BS.refuseBeforeBooks(stub, 'e1', SHOP, { end: '2026-09-30', label: 'FY27 Q1' }, 'close'); } catch (err) { refused = err; }
  ok('the close of a period before the books is refused with BEFORE_BOOKS_START, in words, with the way in', !!refused && refused.code === 'BEFORE_BOOKS_START' && /before your books/.test(refused.message) && /opening balances/.test(refused.message), refused && refused.message);
  let allowed = null;
  try { await BS.refuseBeforeBooks(stub, 'e1', SHOP, { end: '2026-12-31', label: 'FY27 Q2' }, 'close'); } catch (err) { allowed = err; }
  ok('the close of a period that holds the start is not refused', allowed === null, allowed && allowed.message);
})();

console.log('· W-15: the Month lock page and its count leave out the months before the start');
const advised = MA.periodAdvice(FY27, [], today, [], null, '2026-12-02');
ok('Jul-Nov: before_books, not owed a lock; Dec is not before', advised.slice(0, 5).every((row) => row.before_books) && !advised[5].before_books);
ok('months_to_lock counts none for the fresh shop (Jul-Nov are before the books)', B.monthsNotLocked(B.markBeforeBooks(FY27, '2026-12-02'), today) === 0, String(B.monthsNotLocked(B.markBeforeBooks(FY27, '2026-12-02'), today)));

console.log('· GUARD: a reader of return periods or months that does not name the start fails');
const readers = [/\boverdueReturns\(/, /\bowedPeriods\(/, /\bmarkBeforeBooks\(/, /\bperiodAdvice\(/];
const defining = new Set(['return-overdue.js', 'books-return-registration.js', 'books-month-advice.js', 'books-start.js', 'books.js']);
const plain = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|\*).*$/gm, '');
const sources = [];
for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(__dirname, '..', dir))) if (file.endsWith('.js') && !defining.has(file)) sources.push({ file: dir + '/' + file, text: fs.readFileSync(path.join(__dirname, '..', dir, file), 'utf8') });
const reading = sources.filter((src) => readers.some((re) => re.test(plain(src.text))));
const ignorant = reading.filter((src) => !/books-start/.test(src.text));
ok('every reader file names lib/books-start (' + reading.length + ' readers read)', reading.length > 0 && ignorant.length === 0, ignorant.map((src) => src.file).join(', '));
ok('the guard bites: a reader that ignores the start would be listed (self-test on a stand-in)', [{ file: 'x.js', text: 'markBeforeBooks(rows, x)' }].filter((src) => readers.some((re) => re.test(plain(src.text))) && !/books-start/.test(src.text)).length === 1);

outside.then(() => {
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}, (err) => { console.log('   FAIL the async block threw: ' + (err && err.stack)); process.exitCode = 1; });
