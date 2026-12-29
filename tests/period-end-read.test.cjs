'use strict';
// @guard
/**
 * tests/period-end-read.test.cjs - THE PERIOD END ANSWER (lib/books-period-end), facts in, words out. No database.
 * OWNER     cb-accounting
 * RISK      money (a read)
 * Hand figures (Saltbush Cove, monthly BAS, today 26 Dec 2026, written before any run): Jul to Sep closed and locked; October late since 21 Nov 26; November late since 21 Dec 26;
 * December runs, due 21 Jan 27; October holds 37 entries, 37 sales without tax kind, no bank statement.
 */
const path = require('path');
const View = require(path.join(__dirname, '..', 'lib', 'books-period-end'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 600))); } };

const ENDS = { 7: '31', 8: '31', 9: '30', 10: '31', 11: '30', 12: '31' };
const DUE = { 7: '2026-08-21', 8: '2026-09-21', 9: '2026-10-21', 10: '2026-11-21', 11: '2026-12-21', 12: '2027-01-21' };
const two = (n) => String(n).padStart(2, '0');
const row = (month, entries, more) => Object.assign({ fiscal_year: '2026-27', period: month - 6, start_date: '2026-' + two(month) + '-01', end_date: '2026-' + two(month) + '-' + ENDS[month], status: 'open', entries, lock: { may: true, why: '' }, lock_trail: [] }, more || {});
const locked = { status: 'soft_locked', lock: { may: false, why: '' }, lock_trail: [{ action: 'locked', at: '2026-10-05T01:00:00.000Z', by_name: 'Sam' }] };
const periods = (closedUpTo) => [7, 8, 9, 10, 11, 12].map((month) => ({ start: '2026-' + two(month) + '-01', end: '2026-' + two(month) + '-' + ENDS[month], due: DUE[month], closed: month <= closedUpTo }));
const facts = (more) => Object.assign({
  today: '2026-12-26', currency: 'AUD', fy: '2026-27', years: ['2026-27'],
  rows: [row(7, 15, locked), row(8, 16, locked), row(9, 0, locked), row(10, 37), row(11, 77, { lock: { may: false, why: 'Lock October 2026 first.' } }), row(12, 33, { lock: { may: false, why: 'This month is not over yet.' } })],
  banks: { entries: new Map([['2026-10', new Set(['bank-1'])], ['2026-11', new Set(['bank-1'])]]), files: [], signedTo: new Map() },
  kindless: new Map([['2026-10', 37]]), waiting: new Map(), tax: { owes: true, short: 'BAS', start: '2026-07-01', periods: periods(9) }, yearClosed: false
}, more || {});

const answer = View.view(facts());
const month = (key) => answer.months.find((item) => item.month === '2026-' + key);
/* the words changed on the coordinator's word, 26 Dec: the month in full with its year, a dot between the parts */
ok('the summary', answer.summary === '3 months done · 2 months are waiting · December 2026 still runs', answer.summary);
ok('July to September are done', ['07', '08', '09'].every((key) => month(key).state === 'done' && month(key).next === 'Done' && !month(key).steps.length), answer.months.map((item) => item.state));
ok('October waits, late since 21 Nov 26', month('10').state === 'waiting' && month('10').tax.state === 'late' && month('10').tax.words === 'late, was due 21 Nov 26', month('10').tax);
ok('October says no statement and 37 sales without tax kind', month('10').bank.state === 'no_statement' && month('10').clear_up.words === '37 sales without tax kind' && month('10').entries === 37, month('10'));
ok('October has four steps in order, the first is now', month('10').steps.map((item) => item.key + ':' + item.state).join() === 'clear_up:now,bank:later,tax:later,lock:later' && month('10').next === '4 steps', month('10').steps);
ok('clear up opens the BAS page; with no return read here, the Day book', month('10').steps[0].action.view === 'gstclose' && View.view(facts({ tax: null })).months.find((item) => item.month === '2026-10').steps[0].action.view === 'daybook', month('10').steps[0]);
/* the words changed on the coordinator's word, 26 Dec: while the return is not lodged the Lock step says what locking would do */
ok('the lock waits for the BAS, in words, never for the bank', month('10').steps[3].blocked_why === 'Lodge the BAS first; a locked month cannot be lodged' &&month('10').steps[3].detail === 'No bank statement was added for this month', month('10').steps[3]);
ok('November is later, late since 21 Dec 26, and says the door\'s own words', month('11').state === 'later' && month('11').next === 'after Oct 26' && month('11').tax.words === 'late, was due 21 Dec 26' && month('11').steps.find((item) => item.key === 'lock').blocked_why === 'Lock October 2026 first.', month('11'));
ok('December runs, due 21 Jan 27', month('12').state === 'running' && month('12').next === 'still runs' && month('12').tax.words === 'due 21 Jan 27' && !month('12').steps.length, month('12'));
ok('no amount leaves', !/_minor/.test(JSON.stringify(answer)));
ok('a month with no bank entry asks for no statement', month('09').bank.state === 'none' && !month('09').lock.closed_without_statement && !month('09').note, month('09'));

/* locked with entries in the bank and no statement: said for good, also after one is added */
const shut = (files) => View.view(facts({ rows: [row(10, 37, locked)], banks: { entries: new Map([['2026-10', new Set(['bank-1'])]]), files, signedTo: new Map() }, tax: { owes: true, short: 'BAS', start: '2026-07-01', periods: periods(10) }, kindless: new Map() })).months[0];
const without = shut([]);
ok('locked without a statement: the note with who and when', without.state === 'done' && without.lock.closed_without_statement.by === 'Sam' && without.note.words === 'Closed without a bank statement, 05 Oct 26' && without.lock.statement_added_after === null, without);
const later = shut([{ account_id: 'bank-1', from: '2026-10-01', to: '2026-10-31', added_at: '2026-10-09T02:00:00.000Z', added_day: '2026-10-09' }]);
ok('a statement added after the lock: the note stays and says so', !!later.lock.closed_without_statement && later.lock.statement_added_after === '2026-10-09' && later.bank.state === 'unchecked', later.lock);
const before = shut([{ account_id: 'bank-1', from: '2026-10-01', to: '2026-10-31', added_at: '2026-10-04T02:00:00.000Z', added_day: '2026-10-04' }]);
ok('a statement there before the lock: no note', !before.lock.closed_without_statement && !before.note, before.lock);
ok('signed off to the month end is checked', View.bankOf({ entries: new Map([['2026-10', new Set(['bank-1'])]]), files: [], signedTo: new Map([['bank-1', '2026-10-31']]) }, { key: '2026-10', from: '2026-10-01', to: '2026-10-31' }).state === 'checked');

/* what could not be read is not known, never done */
const blind = View.view(facts({ banks: null, kindless: null, waiting: null, tax: null }));
const october = blind.months.find((item) => item.month === '2026-10');
ok('failed reads: null cells', october.bank === null && october.clear_up === null && october.tax === null, october);
ok('failed reads: the steps stay open and say not known', october.steps.filter((item) => item.key !== 'lock').every((item) => item.state !== 'done' && item.detail === 'Not known just now'), october.steps);

/* a quarter's return stands on each of its months and is a step of the last one only */
const quarter = View.view(facts({ tax: { owes: true, short: 'BAS', start: '2026-07-01', periods: [{ start: '2026-10-01', end: '2026-12-31', due: '2027-02-28', closed: false }] } }));
const oct = quarter.months.find((item) => item.month === '2026-10');
ok('quarter: span on the month, no tax step in October', oct.tax.span.label === 'Oct 26 to Dec 26' && !oct.steps.some((item) => item.key === 'tax'), oct);

/* a month locked before its BAS was lodged: the close door refuses every later one, so the later step opens that month again */
const stuckPeriods = periods(6).map((item, at) => Object.assign({ locked_unlodged: at === 0 }, item));
const held = View.view(facts({ tax: { owes: true, short: 'BAS', start: '2026-07-01', periods: stuckPeriods } })).months.find((item) => item.month === '2026-10').steps.find((item) => item.key === 'tax');
ok('the later BAS step names the locked month and the newest one to open first', held.blocked_why === 'July 2026 was locked before its BAS was lodged. Open September 2026 first, then each month back to July 2026, to lodge it.' && held.action.view === 'lock' && held.action.params.month === '2026-09', held);
const alone = View.view(facts({ rows: [row(7, 15, locked), row(10, 37)], tax: { owes: true, short: 'BAS', start: '2026-07-01', periods: stuckPeriods } })).months.find((item) => item.month === '2026-10').steps.find((item) => item.key === 'tax');
ok('nothing locked after it: open that month itself', alone.blocked_why === 'July 2026 was locked before its BAS was lodged. Open it again to lodge it.' && alone.action.params.month === '2026-07', alone);
const old = View.view(facts({ tax: { owes: true, short: 'BAS', start: '2025-07-01', periods: periods(6), earlier: [{ end: '2026-06-30' }], lastLocked: '2026-09' } })).months.find((item) => item.month === '2026-10').steps.find((item) => item.key === 'tax');
ok('a month of an earlier year stands in the way too, said with its year', old.blocked_why === 'June 2026 was locked before its BAS was lodged. Open September 2026 first, then each month back to June 2026, to lodge it.' && old.action.params.month === '2026-09', old);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
