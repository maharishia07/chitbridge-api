'use strict';
/**
 * tests/bank-closing-same-day.test.cjs — A1 (31 Dec): two statements of one account end on the same day. ONE reader says whose closing counts (lib/bank-statement-closing), the client list and the Bank page read it.
 * The rule: of the statements that end that day and carry their own closing, the one that starts latest, then the one added last; a signed closing only when none carries its own. Money in cents.
 *   A  different closings (5.10 seq 12 · 124.60 seq 13)  -> 124.60 counts, and it says another closing stands on that day
 *   B  same day, same closing                             -> counts, nothing to say
 *   C  one without a closing                              -> the other counts, nothing to say
 *   D  any order of loading gives the same answer
 *   E  an answer that holds only ONE of the two (a page of 1, a search, the older file left out) says the same of it as the answer that holds both
 *   F  30 Nov closes at 500.00; 31 Dec carries no closing and its month is signed at 900.00 -> 900.00 at 31 Dec, on the list AND on the page
 * The page is told the one figure that counts (counting_minor) and reads nothing else. NOT proved here: the SQL; a real database asks both doors in tests/bank-closing-doors.realstack.cjs.
 * Run: node tests/bank-closing-same-day.test.cjs
 */
// @guard
const assert = require('assert');
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
stub('../lib/schema', { hasTable: async () => true, hasColumn: async () => true });
stub('../lib/bank-last4', { readLast4: async () => new Map() });
const B = require('../lib/books-practice-bank');
const Page = require('../lib/bank-statement-page');

let ran = 0, bad = 0;
const same = (got, want, why) => {
  ran += 1;
  try { assert.deepStrictEqual(got, want); console.log('  ok  ' + why); }
  catch (failure) { bad += 1; console.log('  XX  ' + why + ' — got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); }
};

const file = (seq, closing, over) => Object.assign({ id: 'f' + seq, account_id: 'a', name: 's' + seq + '.csv', seq: String(seq), period_from: '2026-12-01', period_to: '2026-12-31', currency: 'AUD', closing_minor: closing, size: 1, mime: 'text/csv', kind: 'csv', source: 'bank', created_at: '2026-12-31T00:00:00Z' }, over || {});
const account = (ends) => ({ account_id: 'a', code: '1010', name: 'Savings', label: null, statement_to: '2026-12-31', newest_to: '2026-12-31', closing_minor: '510', books_minor: '1550', statement_currency: 'AUD', spans: [['2026-07-01', '2026-12-31']], first_day: '2026-07-01', made_on: null,
  ends: ends.map((one) => ({ period_from: one.period_from, seq: Number(one.seq), closing_minor: one.closing_minor, signed_minor: one.signed_minor == null ? null : one.signed_minor })) });
const listed = (ends) => B.clientView({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts: [account(ends)], files: null, signed: null }, ['2026-12'], '2027-01-05').accounts[0];
const SAID = { day: '2026-12-31', statements: 2, words: 'Two statements end on 31 Dec 2026 with different closing balances.' };
const both = (files, fn) => [fn(files), fn(files.slice().reverse())];

/** the statement box as a stand-in: `all` = every file held; `kept` and `found` = what the window read and the typed search give back */
function box(all, { kept = all, found = all } = {}) {
  return { async query(sql) {
    if (/AS signed_minor/.test(sql)) return { rows: all };
    if (/GROUP BY account_id/.test(sql)) return { rows: [{ account_id: 'a', label: null }] };
    if (/FROM bank_statement_file_event/.test(sql)) return { rows: [] };
    if (/FROM bank_statement_file f /.test(sql)) return { rows: kept };
    if (/count\(\*\)/.test(sql)) return { rows: [{ n: /NOT \(period_from/.test(sql) ? 0 : found.length }] };
    return { rows: found.slice(0, Number((sql.match(/LIMIT (\d+)/) || [])[1])) };
  } };
}
const ask = (db, extra) => Page.list(db, 'e1', Object.assign({ accounts: [{ account_id: 'a', code: '1010', name: 'Savings' }], chart: [], months: ['2026-12'], limit: 25 }, extra || {}));
const says = (rows) => rows.map((row) => [row.id, row.counting_minor === undefined ? null : row.counting_minor, row.same_day || null]).sort();
/** what the page takes from its answer (web bank-flow.js bflEnds): the newest day that carries a counting figure */
const pageSays = (rows) => rows.filter((row) => row.counting_minor != null).sort((a, b) => String(b.period_to).localeCompare(String(a.period_to))).map((row) => [row.counting_minor, row.period_to])[0];

(async () => {
  const differ = [file(12, 510), file(13, 12460)];
  both(differ, listed).forEach((one, n) => same([one.bank_minor, one.bank_minus_books_minor, one.same_day], [12460, 10910, SAID], 'A list, order ' + n + ': the last added counts and the day is named'));
  const WANT = [['f12', null, null], ['f13', 12460, SAID]];
  for (const [n, order] of [differ, differ.slice().reverse()].entries()) {
    const answer = await ask(box(order));
    same([says(answer.kept), says(answer.files)], [WANT, WANT], 'A page, order ' + n + ': the same statement is marked, in the figures and in the list');
  }

  both([file(12, 510), file(13, 510)], listed).forEach((one, n) => same([one.bank_minor, one.same_day], [510, null], 'B list, order ' + n + ': one closing, nothing to say'));
  same(says((await ask(box([file(12, 510), file(13, 510)]))).kept), [['f12', null, null], ['f13', 510, null]], 'B page: one of them counts, nothing to say');
  both([file(12, 510), file(13, null)], listed).forEach((one, n) => same([one.bank_minor, one.same_day], [510, null], 'C list, order ' + n + ': the one that carries a closing'));
  same(says((await ask(box([file(12, 510), file(13, null)]))).kept), [['f12', 510, null], ['f13', null, null]], 'C page: the one that carries a closing');

  same(listed([file(12, 510), file(13, 12460, { period_from: '2026-12-15', seq: '11' })]).bank_minor, 12460, 'D the later start counts before the later addition');
  same(listed([file(12, 510), file(13, null, { signed_minor: 999 })]).bank_minor, 510, 'D a closing the file carries counts before a signed one');
  same(listed([file(13, null, { signed_minor: 999 })]).bank_minor, 999, 'D none carries one: the signed closing');

  const newest = await ask(box(differ, { found: [differ[1], differ[0]] }), { limit: 1 });
  same(says(newest.files), [['f13', 12460, SAID]], 'E a page of one, the newer: it names the day');
  const older = await ask(box(differ, { found: [differ[0]] }), { q: 's12', limit: 1 });
  same(says(older.files), [['f12', null, null]], 'E a search that finds only the older: it does not count');
  same(says((await ask(box(differ, { kept: [differ[0]] }))).kept), [['f12', null, null]], 'E the figures read holds only the older: it still does not count');
  same(says((await ask(box(differ, { kept: [differ[1]] }))).kept), [['f13', 12460, SAID]], 'E the figures read holds only the newer: it still names the day');

  const november = file(11, 50000, { period_from: '2026-11-01', period_to: '2026-11-30' }), unwritten = file(12, null, { signed_minor: 90000 });
  same(listed([unwritten]).bank_minor, 90000, 'F list: the signed closing of 31 Dec');
  same(pageSays((await ask(box([november, unwritten]), { months: ['2026-11', '2026-12'] })).kept), [90000, '2026-12-31'], 'F page: the same 900.00 at 31 Dec, not 500.00 at 30 Nov');

  /* the rule module itself, one case per rule; refused and fail closed: where no statement carries or was signed for a closing, no figure is given and nothing is said */
  const Closing = require('../lib/bank-statement-closing');
  same(Closing.countingOf([file(12, null), file(13, null)]), { counts: null, closing_minor: null, statements: 0 }, 'G no closing anywhere: none counts, no figure is made up');
  same([...Closing.marksOf([file(12, null)])], [], 'G and no statement is told anything');
  same(Closing.sameDayOf('2026-12-31', 0), null, 'G nothing disagrees: nothing is said');
  same([Closing.countingOf([file(12, 510), file(13, 12460)]).closing_minor, Closing.sameDayOf('2026-12-31', 2)], [12460, SAID], 'H the last added counts; the sentence names the day');
  same(Closing.marksOf([file(12, 510), file(13, 700, { account_id: 'b' })]).size, 2, 'H statements of two accounts on one day do not stand against each other');

  console.log('\n  ' + (ran - bad) + ' passed, ' + bad + ' failed (same-day closings)');
  process.exitCode = bad ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
