// @guard
/**
 * tests/books-reason.test.cjs — ACC-210 stage 2: THE ONE WAY A REASON IS KEPT AND READ BACK (lib/books-reason.js).
 *
 * OWNS      the unit proof of keep · joinWords · splitWords · closeWords · reopenReasonOf.
 * CALLED BY the test library (api T1). Pure: no database, no engines. Written red first on the laptop, NOT RUN there (server run).
 * Hand cases: a reason is never cut: 500 passes, 501 refuses with both numbers; a 400-character reason is kept whole (the month copy used to cut at 300); a reason that itself holds " — " reads back whole; blank and spaces = no reason.
 * CARD      14-accounting/README
 */
'use strict';
const path = require('path');
const R = require(path.join(__dirname, '..', 'lib', 'books-reason'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want));

console.log('\n── keep: trimmed, never cut, refuses over 500 (JavaScript .length, the same count as the page counter) ──');
const refuse = (words, code) => Object.assign(new Error(words), { code });
const refused = (raw, code) => { try { R.keep(raw, refuse, code); return null; } catch (e) { return e; } };
eq('trimmed', R.keep('  Auditor found a missing bill  ', refuse), { text: 'Auditor found a missing bill', length: 28 });
for (const blank of ['', '   ', '\n\t ', null, undefined]) eq('blank ' + JSON.stringify(blank) + ' = no reason', R.keep(blank, refuse), { text: null, length: 0 });
eq('400 characters kept whole', R.keep('a'.repeat(400), refuse).text.length, 400);
eq('exactly 500 passes, whole', [R.keep('b'.repeat(500), refuse).text.length, refused('b'.repeat(500))], [500, null]);
eq('spaces around exactly 500 pass (the count is after the trim)', [R.keep('   ' + 'b'.repeat(500) + '   ', refuse).length, refused('  ' + 'b'.repeat(500) + '  ')], [500, null]);
const long = refused('c'.repeat(501), 'BOOKS_BAD_REQUEST');
ok('501 refuses, in words with both numbers, with the code the door gave', !!long && long.message === 'The reason is 501 characters, 500 fit: shorten it.' && long.code === 'BOOKS_BAD_REQUEST', long && long.message);
ok('612 says 612', (refused('d'.repeat(612)) || {}).message === 'The reason is 612 characters, 500 fit: shorten it.');
ok('501 after spaces around it still refuses (the 501 are the reason)', !!refused('  ' + 'e'.repeat(501) + '  '));
ok('the refusal words are one helper (tooLongWords)', R.tooLongWords(612) === 'The reason is 612 characters, 500 fit: shorten it.');
ok('keep never slices: no .slice in the helper', !/\.slice\(0, MAX_REASON\)/.test(require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'books-reason.js'), 'utf8')));
ok('the one length is 500, and the sign-off door reads the same constant and the same words (no second 500)', R.MAX_REASON === 500 && /MAX_REASON = Reason\.MAX_REASON/.test(require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'bank-rec-reopen.js'), 'utf8')) && /Reason\.tooLongWords\(text\.length\)/.test(require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'bank-rec-reopen.js'), 'utf8')));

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
