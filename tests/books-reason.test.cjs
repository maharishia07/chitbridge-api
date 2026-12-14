// @guard
/**
 * tests/books-reason.test.cjs — ACC-210 stage 2: THE ONE WAY A REASON IS KEPT AND READ BACK (lib/books-reason.js).
 *
 * OWNS      the unit proof of keep · joinWords · splitWords · closeWords · reopenReasonOf.
 * CALLED BY the test library (api T1). Pure: no database, no engines. Written red first on the laptop, NOT RUN there (server run).
 * Hand cases: a 400-character reason is kept whole (500 is the one length; the month copy used to cut at 300); a reason that itself holds " — " reads back whole; blank and spaces = no reason.
 * CARD      14-accounting/README
 */
'use strict';
const path = require('path');
const R = require(path.join(__dirname, '..', 'lib', 'books-reason'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want));

console.log('\n── keep ──');
eq('trimmed', R.keep('  Auditor found a missing bill  '), { text: 'Auditor found a missing bill', cut: false });
for (const blank of ['', '   ', '\n\t ', null, undefined]) eq('blank ' + JSON.stringify(blank) + ' = no reason', R.keep(blank), { text: null, cut: false });
eq('400 characters kept whole (the month copy cut it at 300 before)', [R.keep('a'.repeat(400)).text.length, R.keep('a'.repeat(400)).cut], [400, false]);
eq('exactly 500 is not cut', [R.keep('b'.repeat(500)).text.length, R.keep('b'.repeat(500)).cut], [500, false]);
eq('900 is cut to 500 and says so', [R.keep('c'.repeat(900)).text.length, R.keep('c'.repeat(900)).cut], [500, true]);
ok('the one length is 500, and the sign-off door reads the same constant (no second 500)', R.MAX_REASON === 500 && /MAX_REASON = require\('\.\/books-reason'\)\.MAX_REASON/.test(require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'bank-rec-reopen.js'), 'utf8')));

console.log('\n── joinWords · splitWords ──');
eq('join', R.joinWords('open', 'wrong month'), 'open — wrong month');
eq('join with no reason is the head alone', R.joinWords('soft_locked', null), 'soft_locked');
eq('split', R.splitWords('open — wrong month'), { head: 'open', reason: 'wrong month' });
eq('a reason holding " — " comes back whole', R.splitWords('open — bill 7 — the supplier — twice'), { head: 'open', reason: 'bill 7 — the supplier — twice' });
eq('no separator = no reason', R.splitWords('hard_locked'), { head: 'hard_locked', reason: null });
eq('null text = no head, no reason', R.splitWords(null), { head: '', reason: null });
const roundTrip = 'open — x — y';
eq('join then split is the identity for any kept reason', R.splitWords(R.joinWords('open', 'x — y')), { head: 'open', reason: 'x — y' });
ok('(sanity) the text above', R.joinWords('open', 'x — y') === roundTrip);

console.log('\n── closeWords · reopenReasonOf (D8: the reopen comment is the reason on the new close version) ──');
const base = 'closed again — carried to 2027-28';
eq('no reopen: the words are untouched', R.closeWords('closed — carried to 2027-28', null), 'closed — carried to 2027-28');
eq('a reopen: its reason is said at the end', R.closeWords(base, 'Auditor found a missing bill'), base + '; reopened for: Auditor found a missing bill');
eq('the reason is last, so a reason holding the marker reads whole', R.closeWords(base, 'x; reopened for: y').split(R.REOPENED_FOR).slice(1).join(R.REOPENED_FOR), 'x; reopened for: y');
eq('a year_reopened event gives its reason', R.reopenReasonOf({ field: 'year_reopened', new: 'open — Auditor found a missing bill' }), 'Auditor found a missing bill');
eq('a year_closed event gives none (a close without a reopen before it)', R.reopenReasonOf({ field: 'year_closed', new: 'closed — carried to 2027-28' }), null);
eq('no event gives none', R.reopenReasonOf(null), null);
eq('a reopen with no words gives none (old rows)', R.reopenReasonOf({ field: 'year_reopened', new: 'open' }), null);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
