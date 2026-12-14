// @guard
/**
 * tests/books-change-reason.test.cjs — ACC-210 stage 2: A REOPEN KEEPS ITS WHY ON THE WAY IN AND ON THE NEW CLOSE ROW (no migration; docs/critique/L1-ACC-210.md).
 *
 * OWNS      the offline proof of the reopen writers (lib/books-year-reopen.js), setPeriod's reason (lib/books.js), the close row's words, and the one reader of the " — " words (lockTrailOf, reversalWhy).
 * CALLED BY the test library (api T1). No database: a fake store records what the writers send. Written red first on the laptop, NOT RUN there (server run).
 * Hand case (D8): close 2026-27, reopen it with "Auditor found a missing bill", close again: the second close row says so; the first row is unchanged (insert-only, never rewritten).
 * CARD      14-accounting/README
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const reopen = require(path.join(API, 'lib', 'books-year-reopen'));
const E = '11111111-1111-4111-8111-111111111111';
const refuse = (message, code) => Object.assign(new Error(message), { code });
const make = (rows) => { const log = [], set = []; return { log, set, periods: async () => rows, setPeriodStatus: async (h, e, fy, p, status, by, why) => { set.push({ p, status, why }); return {}; }, logChange: async (h, e, c) => { log.push(c); } }; };
const closedYear = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => ({ fiscal_year: '2026-27', period: n, status: 'hard_locked', reason: 'Year close 2026-27' }));

(async () => {
  console.log('\n══ ACC-210 stage 2 — the reason is kept once, cut once, read once ══');

  console.log('\n── W1 · year reopen: trimmed; the same words in the log and on every month; nothing silent ──');
  let store = make(closedYear);
  let answer = await reopen.reopenYear({}, E, '2026-27', E, '  Auditor found a missing bill  ', store, refuse);
  ok('the log row says "open — <reason>"', store.log.some((c) => c.field === 'year_reopened' && c.new === 'open — Auditor found a missing bill'), JSON.stringify(store.log));
  ok('every month says "Reopened — <reason>"', store.set.length === closedYear.length && store.set.every((s) => s.why === 'Reopened — Auditor found a missing bill'), JSON.stringify(store.set.slice(0, 2)));
  ok('no cut, no reason_cut key', answer.reason_cut === undefined && answer.ok === true);

  console.log('\n── W2 · a 400-character reason: kept whole in BOTH places (the month copy cut it at 300 before, the log did not: that disagreement is gone) ──');
  store = make(closedYear);
  answer = await reopen.reopenYear({}, E, '2026-27', E, 'z'.repeat(400), store, refuse);
  ok('the month copy holds all 400', store.set.every((s) => s.why === 'Reopened — ' + 'z'.repeat(400)), String(store.set[0] && store.set[0].why.length));
  ok('the log holds all 400', store.log.some((c) => c.new === 'open — ' + 'z'.repeat(400)));
  ok('not cut, so no reason_cut', answer.reason_cut === undefined);

  console.log('\n── W3 · 900 characters: cut at 500 and the answer SAYS so (month reopen too) ──');
  store = make(closedYear);
  answer = await reopen.reopenYear({}, E, '2026-27', E, 'y'.repeat(900), store, refuse);
  ok('year: cut to 500 in both places, answer says reason_cut', answer.reason_cut === true && store.log.some((c) => c.new === 'open — ' + 'y'.repeat(500)) && store.set.every((s) => s.why === 'Reopened — ' + 'y'.repeat(500)));
  const month = [{ fiscal_year: '2026-27', period: 4, status: 'hard_locked' }];
  store = make(month);
  answer = await reopen.reopenMonth({}, E, '2026-27', 4, E, 'w'.repeat(900), store, refuse);
  ok('month: cut to 500, answer says reason_cut', answer.reason_cut === true && store.log.some((c) => c.new === 'open — ' + 'w'.repeat(500)));
  store = make(month);
  answer = await reopen.reopenMonth({}, E, '2026-27', 4, E, '  wrong month  ', store, refuse);
  ok('month: a normal reason, trimmed, no reason_cut', answer.reason_cut === undefined && store.log.some((c) => c.new === 'open — wrong month'));

  console.log('\n── W4 · KEPT GUARDS: a blank reason refuses in words before anything is written; an OPEN year cannot be reopened (so two reopens never stand between two closes) ──');
  for (const blank of ['', '   ', undefined, null]) {
    store = make(closedYear);
    const err = await reopen.reopenYear({}, E, '2026-27', E, blank, store, refuse).then(() => null, (e) => e);
    ok('blank ' + JSON.stringify(blank) + ' → BOOKS_BAD_REQUEST, nothing written', !!err && err.code === 'BOOKS_BAD_REQUEST' && /needs a reason/.test(err.message) && !store.log.length && !store.set.length, err && err.message);
  }
  store = make(closedYear.map((row) => Object.assign({}, row, { status: 'open', reason: 'Reopened — first' })));
  const again = await reopen.reopenYear({}, E, '2026-27', E, 'a second reopen', store, refuse).then(() => null, (e) => e);
  ok('a year that is already open is refused: "is not closed, so there is nothing to open again"', !!again && /not closed/.test(again.message) && !store.log.length, again && again.message);

  console.log('\n── C1 · the new close row says the reopen\'s reason; a first close says nothing added; the old row is not touched ──');
  const reason = require(path.join(API, 'lib', 'books-reason'));
  const reopenedEvent = { field: 'year_reopened', old: 'closed', new: 'open — Auditor found a missing bill' };
  const firstClose = 'closed — carried to 2027-28';
  const second = reason.closeWords('closed again — carried to 2027-28', reason.reopenReasonOf(reopenedEvent));
  ok('second close: "closed again — carried to 2027-28; reopened for: Auditor found a missing bill"', second === 'closed again — carried to 2027-28; reopened for: Auditor found a missing bill', second);
  ok('first close (no reopen before it): no words added', reason.closeWords(firstClose, reason.reopenReasonOf({ field: 'year_closed', new: firstClose })) === firstClose);
  const past = fs.readFileSync(path.join(API, 'lib', 'books-year-past.js'), 'utf8');
  const books = fs.readFileSync(path.join(API, 'lib', 'books.js'), 'utf8');
  ok('judge hands the reopen\'s reason on (reopened_for, read from the year\'s latest event, the one reader)', /reopened_for: require\('\.\/books-reason'\)\.reopenReasonOf\(p\.last\)/.test(past));
  ok('closeYear writes year_closed through closeWords with state.reopened_for', /closeWords\('closed' \+ \(state\.reopened_for \? ' again' : ''\)/.test(books) && /state\.reopened_for\) \}\);/.test(books));
  ok('the lodged-returns reader still sees its suffix at the END of the month reason (nothing is appended to a month row)', /String\(row\.reason\)\.endsWith\(LODGED_WORDS\)/.test(past) && !/closeWords[^\n]*setPeriodStatus/.test(books));

  console.log('\n── R1 · ONE reader of the " — " words: lockTrailOf and reversalWhy read through books-reason; a reason that holds " — " survives ──');
  const advice = require(path.join(API, 'lib', 'books-month-advice'));
  const row = (text) => ({ row_id: '2026-27/4', at: 'a', by: E, new: text, old: 'hard_locked' });
  const month4 = { fiscal_year: '2026-27', period: 4 };
  const trail = advice.lockTrailOf([row('open — bill 7 — the supplier — twice')], month4)[0];
  ok('the trail keeps the whole reason', trail && trail.to === 'open' && trail.action === 'unlocked' && trail.reason === 'bill 7 — the supplier — twice', JSON.stringify(trail));
  ok('a lock with no reason has none', advice.lockTrailOf([row('hard_locked')], month4)[0].reason === null);
  const adviceSrc = fs.readFileSync(path.join(API, 'lib', 'books-month-advice.js'), 'utf8');
  ok('no second indexOf(" — ") parser in books-month-advice or books.js (reversalWhy lives in books-reason and is re-exported)', !/indexOf\(' — '\)/.test(adviceSrc) && !/indexOf\(' — '\)/.test(books));

  console.log('\n── S1 · setPeriod (soft unlock and lock) uses the same trim, cut and join (static) ──');
  ok('setPeriod keeps through books-reason and logs through joinWords', /keptReason\(status, reason, refuse\)/.test(books) && /joinWords\(status, reason\)/.test(books) && /kept\.cut \? \{ reason_cut: true \}/.test(books));
  const routes = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
  ok('the three reopen answers carry reason_cut only when cut', (routes.match(/\.\.\.\((?:month|year|r)\.reason_cut \? \{ reason_cut: true \} : \{\}\)/g) || []).length === 3);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
