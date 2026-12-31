'use strict';
/**
 * tests/bank-closing-same-day.test.cjs — A1 (31 Dec): two statements of one account end on the same day. ONE reader says whose closing counts (lib/bank-statement-closing), the client list and the Bank page read it.
 * The rule: of the statements that end that day and carry their own closing, the one that starts latest, then the one added last; a signed closing only when none carries its own. Money in cents.
 *   A  different closings (5.10 seq 12 · 124.60 seq 13)  -> 124.60 counts, and it says another closing stands on that day
 *   B  same day, same closing                             -> counts, nothing to say
 *   C  one without a closing                              -> the other counts, nothing to say
 *   D  any order of loading gives the same answer
 * Run: node tests/bank-closing-same-day.test.cjs
 */
// @guard
const assert = require('assert');
const B = require('../lib/books-practice-bank');
const Page = require('../lib/bank-statement-page');

let ran = 0, bad = 0;
const same = (got, want, why) => {
  ran += 1;
  try { assert.deepStrictEqual(got, want); console.log('  ok  ' + why); }
  catch (failure) { bad += 1; console.log('  XX  ' + why + ' — got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); }
};

const file = (seq, closing, over) => Object.assign({ id: 'f' + seq, account_id: 'a', name: 's' + seq + '.csv', seq: String(seq), period_from: '2026-12-01', period_to: '2026-12-31', currency: 'AUD', closing_minor: closing }, over || {});
const account = (ends) => ({ account_id: 'a', code: '1010', name: 'Savings', label: null, statement_to: '2026-12-31', newest_to: '2026-12-31', closing_minor: '510', books_minor: '1550', statement_currency: 'AUD', spans: [['2026-07-01', '2026-12-31']], first_day: '2026-07-01', made_on: null,
  ends: ends.map((one) => ({ period_from: one.period_from, seq: Number(one.seq), closing_minor: one.closing_minor, signed_minor: one.signed_minor == null ? null : one.signed_minor })) });
const listed = (ends) => B.clientView({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts: [account(ends)], files: null, signed: null }, ['2026-12'], '2027-01-05').accounts[0];
const SAID = { day: '2026-12-31', statements: 2, words: 'Two statements end on 31 Dec 2026 with different closing balances.' };
const both = (files, fn) => [fn(files), fn(files.slice().reverse())];

const differ = [file(12, 510), file(13, 12460)];
both(differ, listed).forEach((one, n) => same([one.bank_minor, one.bank_minus_books_minor, one.same_day], [12460, 10910, SAID], 'A list, order ' + n + ': the last added counts and the day is named'));
both(differ, (files) => Page.keptOf(files, new Map())).forEach((kept, n) => same(kept.map((k) => [k.id, k.counts !== false, k.same_day || null]).sort(), [['f12', false, null], ['f13', true,{ day: '2026-12-31', statements: 2 }]], 'A page, order ' + n + ': the same statement is marked'));

both([file(12, 510), file(13, 510)], listed).forEach((one, n) => same([one.bank_minor, one.same_day], [510, null], 'B list, order ' + n + ': one closing, nothing to say'));
same(Page.keptOf([file(12, 510), file(13, 510)], new Map()).filter((k) => k.counts !== false).map((k) => [k.id, k.same_day || null]), [['f13', null]], 'B page: one of them counts');

both([file(12, 510), file(13, null)], listed).forEach((one, n) => same([one.bank_minor, one.same_day], [510, null], 'C list, order ' + n + ': the one that carries a closing'));
same(Page.keptOf([file(12, 510), file(13, null)], new Map()).filter((k) => k.counts !== false).map((k) => k.id), ['f12'], 'C page: the one that carries a closing');

same(listed([file(12, 510), file(13, 12460, { period_from: '2026-12-15', seq: '11' })]).bank_minor, 12460, 'D the later start counts before the later addition');
same(listed([file(12, 510), file(13, null, { signed_minor: 999 })]).bank_minor, 510, 'D a closing the file carries counts before a signed one');
same(listed([file(13, null, { signed_minor: 999 })]).bank_minor, 999, 'D none carries one: the signed closing');

console.log('\n  ' + (ran - bad) + ' passed, ' + bad + ' failed (same-day closings)');
process.exit(bad ? 1 : 0);
