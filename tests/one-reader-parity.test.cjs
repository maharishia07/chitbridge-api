/**
 * one-reader-parity.test.cjs — cold walk 2026-11-29 (sit-au, AU auditor path), finding 2: "is a return overdue" had ONE rule (lib/return-overdue) but the
 * sibling doors answered it differently: GET /returns said FY27 Q1 overdue, the auditor's practice row said "1 Return overdue", the owner's Home and To do said nothing.
 * ROOT CAUSE: the owner's door (books-todo.overdueReturnsOf → To do + Home facts) hands closedByMonths fiscal_period rows straight from SQL, whose end_date is a
 * JS Date (pg `date`); String(Date).slice(0, 10) is 'Wed Jul 31', so no month fell inside any period and "no month held" read as closed.
 * THE GUARD: the SAME months, once as SQL hands them (Date) and once as text, through every door — the owner's rule (overdueReturns + closedByMonths), the firm's
 * row (books-practice.basOf) and the BAS list (books-year-past.withStates, which must call return-overdue.isOverdue, not its own comparison) — give the SAME periods.
 * HAND-COMPUTED (today 29 Nov 2026, AU quarterly, FY 2026-27 months Jul–Nov open, the books start in July): ONE overdue, FY27 Q1 (Jul–Sep 2026) due 28 Oct 2026, 32 days late;
 *   FY27 Q2 (ends 31 Dec 2026) is running, not overdue. Every month locked → none, in both date shapes.
 * Red on origin/develop 2e224d51a (Date rows → 0 overdue vs 1); green with the fix. Run: node tests/one-reader-parity.test.cjs
 */
'use strict';
const path = require('path');
const fs = require('fs');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const R = lib('return-overdue.js'), P = lib('books-practice.js'), Y = lib('books-year-past.js'), B = lib('books.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const AU = { country: 'AU', fy_start_month: 7, functional_currency: 'AUD', enabled: true };
const pack = B.packOf(AU);
const today = '2026-11-29';
const ends = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30'];
/* a pg `date` comes back as a Date at LOCAL midnight (node-pg 1082 → new Date(y, m, d)); the text shape is what a SQL ::text cast gives */
const asDate = (day) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const months = (status, shape, reason = null) => ends.map((end, n) => ({ fiscal_year: '2026-27', period: n + 1, end_date: shape === 'date' ? asDate(end) : end, status, reason }));
const periodsOf = (list) => list.map((item) => item.period).join(',');

/* ACC-648: 'every month locked' used to mean any lock; a lock by hand (no close's reason) is not a close, so the stand-in now says which lock it is */
for (const [label, status, reason, expected] of [['months open', 'open', null, '2026-Q1'], ['every month closed with the year', 'hard_locked', 'Year close 2026-27', ''], ['every month locked by hand', 'hard_locked', null, '2026-Q1']]) {
  const answers = {}, closedByClose = !!reason;
  for (const shape of ['text', 'date']) {
    const rows = months(status, shape, reason);
    answers['owner_' + shape] = periodsOf(R.overdueReturns(pack, today, ['2026-27'], R.closedByMonths(rows))); /* books-todo.overdueReturnsOf's own call */
    const firm = P.basOf(AU, today, rows).overdue; /* the practice row */
    answers['firm_' + shape] = firm ? firm.label.indexOf('Q1') >= 0 && firm.n === 1 ? '2026-Q1' : 'n=' + firm.n : '';
  }
  /* GET /returns: the pack's period table with the held state of each period (closed = what the books hold), flagged by withStates */
  const table = lib('gst-returns.js').periodsFor(pack, { fy: '2026-27', frequency: 'quarterly' }).periods;
  const held = table.map((item) => ({ period: item.period, start: item.start, end: item.end, closed: closedByClose, how: closedByClose ? 'year_closed' : null }));
  answers.returns_route = periodsOf(Y.withStates(table, [{ periods: held }], today).filter((item) => item.overdue));
  const values = Object.values(answers);
  ok(label + ': every door names the same overdue periods (' + (expected || 'none') + ')', values.every((value) => value === expected), JSON.stringify(answers));
}
const owner = R.overdueReturns(pack, today, ['2026-27'], R.closedByMonths(months('open', 'date')));
ok('the overdue BAS carries its due day and days late (28 Oct 2026, 32 days)', owner.length === 1 && owner[0].due === '2026-10-28' && owner[0].days_late === 32, JSON.stringify(owner));
ok('ONE predicate: return-overdue exports isOverdue', typeof R.isOverdue === 'function');
const yearPast = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-year-past.js'), 'utf8');
ok('GET /returns flags overdue through return-overdue.isOverdue, never its own due-day comparison', /return-overdue'\)\.isOverdue\(/.test(yearPast) && !/item\.due < today/.test(yearPast));
const overdueSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'return-overdue.js'), 'utf8');
ok('closedByMonths reads a month day through THE date reader (books-engines.ymd), never String(row.end_date)', !/String\(row\.end_date\)/.test(overdueSrc));

console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
