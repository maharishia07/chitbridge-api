// @guard
'use strict';
/**
 * tests/books-lockline-date-column.test.cjs — W-11 (PATTERN-A, found on the integration run of #1629, acc-275 GP-6): a `date` column reaches the books-lock line as a JS Date (local midnight), and the line read it with
 * String(date).slice(0, 10) → 'Thu Oct 01', so the books' start came out as the switch-on day and a close of a month holding entries was refused BEFORE_BOOKS_START.
 * OWNS      both directions: Date columns and 'YYYY-MM-DD' strings give the same YYYY-MM-DD start and lock date; the books' start day (lib/books-start) is the EARLIER of the switch-on day and the first month holding an entry.
 * CALLED BY scripts/guards.cjs · CI. Offline.
 * CARD      14-accounting/README
 */
const path = require('path');
const Advice = require(path.join(__dirname, '..', 'lib', 'books-month-advice'));
const Start = require(path.join(__dirname, '..', 'lib', 'books-start'));
let fail = 0;
const ok = (name, cond, why) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond || !why ? '' : ' · ' + why)); };
const month = (period, y, m, status, asDate) => {
  const start = asDate ? new Date(y, m, 1) : y + '-' + String(m + 1).padStart(2, '0') + '-01', end = asDate ? new Date(y, m + 1, 0) : y + '-' + String(m + 1).padStart(2, '0') + '-' + String(new Date(y, m + 1, 0).getDate());
  return { fiscal_year: '2026-27', period, start_date: start, end_date: end, status };
};
const figures = [{ fiscal_year: '2026-27', period: 7, entries: 2 }];
for (const asDate of [true, false]) {
  const rows = [month(6, 2026, 8, 'open', asDate), month(7, 2026, 9, 'soft_locked', asDate), month(8, 2026, 10, 'open', asDate)]; /* Sep, Oct (locked), Nov */
  const line = Advice.booksLockLine(rows, figures);
  const label = asDate ? 'a Date column' : 'a string column';
  ok(label + ': the books start on 2026-10-01 (the first month holding an entry), never "Thu Oct 01"', line.books_start && line.books_start.start_date === '2026-10-01', JSON.stringify(line.books_start));
  ok(label + ': the lock date is the last day of the locked month, YYYY-MM-DD', line.lock_date === '2026-10-31', String(line.lock_date));
  const setting = { enabled_at: '2026-12-03T03:00:00.000Z', timezone: 'Asia/Kolkata' };
  ok(label + ': the books\' start day is October, the EARLIER of the first entry month and the switch-on day (so a close of October is not "before your books")', Start.startDay(setting, line.books_start) === '2026-10-01', String(Start.startDay(setting, line.books_start)));
}
const none = Advice.booksLockLine([month(7, 2026, 9, 'open', true)], []);
ok('no month holds an entry: no start (the switch-on day decides, as before)', none.books_start === null && none.lock_date === null);
process.exitCode = fail ? 1 : 0;
