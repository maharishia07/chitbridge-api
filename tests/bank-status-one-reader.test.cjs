/**
 * tests/bank-status-one-reader.test.cjs - BANKFIX2 (cold walk 30 Nov, FABLE-1130-1/-2/-3): ONE STATUS of a bank sign-off, read by every door. A difference after the sign-off is NOT "reconciled".
 * OWNS      the walk's own figures, hand-computed: books bank 1500 now A$21,361.00 (2136100), signed statement A$21,212.50 (2121250) signed on books A$21,212.50, so the books moved +A$148.50 (14850) since the sign-off;
 *           the October statement carries A$75.00 (7500) unexplained. Doors compared: unexplainedOf (the reader), practice bankOf (band + tile), the trial balance line (tbBankOf, at the signed day AND at 30 Nov), the as-at line,
 *           the Home card (the REAL bankCard). Every one says NOT reconciled with 14850 (the books moved), none says "reconciled", "nothing unexplained" or "no difference".
 *           GUARD: the doors call the one status (booksFields / statusOfRow / unexplained), and no file outside lib/bank-rec-log.js derives a bank 'reconciled' from difference_minor.
 * Red on origin/develop (state 'reconciled', by_currency []); green with the fix. Run: node tests/bank-status-one-reader.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const BL = require(API + '/lib/bank-rec-log'), BS = require(API + '/lib/books-store'), HF = require(API + '/lib/home-facts-bank'), PR = require(API + '/lib/books-practice');
const BST = require(API + '/lib/bank-status'); /* the ONE status module (unit-per-rule below) */
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const chart = [{ account_id: 'A', code: '1500', name: 'Main account', role: 'bank' }];
const helpers = { withEntity: async (e, fn) => fn({}), notProvisioned: () => false, toNumber: Number, plural: (n, a, b) => n + ' ' + (n === 1 ? a : b), notStarted: () => ({}) };
/* the 28 Nov sign-off as the SQL gives it: clean when signed, the books then 21,212.50 (2121250), moved +14850 since; one earlier month (October) still carries 7500 */
const nov = { seq: 303, account_id: 'A', period_to: '2026-11-28', difference_minor: 0, closing_bank_minor: 2121250, closing_books_minor: 2121250, currency: 'AUD', made_at: '2026-11-29T01:00:00Z', moved_read: true, moved_minor: 14850, earlier_untied_n: 1, earlier_untied_minor: 7500 };
const oct = { seq: 295, account_id: 'A', period_to: '2026-10-31', difference_minor: 7500, closing_bank_minor: 2149100, closing_books_minor: 2141600, currency: 'AUD', made_at: '2026-11-01T01:00:00Z', moved_read: true, moved_minor: 0, earlier_untied_n: 0, earlier_untied_minor: 0 };
const words = (text) => String(text || '');
const clean = (text) => !/reconciled|nothing unexplained|no difference/i.test(words(text)) || /not reconciled/i.test(words(text));

(async () => {
  const one = BL.unexplainedOf([nov]);
  ok('the reader: not reconciled, why books_moved, A$148.50 (14850) in AUD', one.status === 'not_reconciled' && one.why === 'books_moved' && one.by_currency.length === 1 && one.by_currency[0].unexplained_minor === 14850 && one.by_currency[0].currency === 'AUD', JSON.stringify(one));
  ok('the account line carries moved 14850 and the earlier A$75.00', one.accounts[0].moved_minor === 14850 && one.accounts[0].earlier_untied_minor === 7500, JSON.stringify(one.accounts[0]));
  const clear = BL.unexplainedOf([Object.assign({}, nov, { moved_minor: 0, earlier_untied_n: 0, earlier_untied_minor: 0 })]);
  ok('same sign-off with the books unmoved and no earlier month: reconciled (the only way to read it)', clear.status === 'reconciled' && clear.by_currency.length === 0);
  const earlierOnly = BL.unexplainedOf([Object.assign({}, nov, { moved_minor: 0 })]);
  ok('books unmoved but October still carries A$75.00: not reconciled, 7500, why earlier_untied', earlierOnly.why === 'earlier_untied' && earlierOnly.by_currency[0].unexplained_minor === 7500, JSON.stringify(earlierOnly.by_currency));
  ok('October alone: its carried 7500 is unexplained (the old rule still holds)', BL.unexplainedOf([oct]).why === 'unexplained' && BL.unexplainedOf([oct]).by_currency[0].unexplained_minor === 7500);
  const other = BL.unexplainedOf([Object.assign({}, nov, { moved_minor: null, earlier_untied_n: 0, earlier_untied_minor: 0 })]);
  ok('another currency / books not readable: not_comparable, never reconciled', other.status === 'not_comparable' && other.why === 'not_comparable');

  /* unit per rule of lib/bank-status.statusOfRow: carried difference first, then books moved, then an earlier month; unread figures fail closed */
  const rule = (extra) => BST.statusOfRow(Object.assign({}, nov, { moved_minor: 0, earlier_untied_n: 0, earlier_untied_minor: 0 }, extra));
  ok('statusOfRow rule 1: a carried difference wins over a moved books figure', rule({ difference_minor: -7500, moved_minor: 14850 }).why === 'unexplained' && rule({ difference_minor: -7500, moved_minor: 14850 }).apart_minor === 7500);
  ok('statusOfRow rule 2: moved either way is an amount, absolute (books lower than signed also differs)', rule({ moved_minor: -14850 }).why === 'books_moved' && rule({ moved_minor: -14850 }).moved_minor === 14850 && rule({ moved_minor: -14850 }).moved_signed_minor === -14850 && rule({ moved_minor: -14850 }).apart_minor === 14850);
  ok('statusOfRow rule 3: nothing moved, nothing carried, nothing earlier = reconciled and only then', rule({}).status === 'reconciled' && rule({ earlier_untied_n: 1, earlier_untied_minor: 7500 }).status === 'not_reconciled');
  ok('statusOfRow fail-closed: figures read but not comparable (null) is never reconciled; a refusal-shaped row with no figures read stays on its carried difference', rule({ moved_minor: null }).status === 'not_comparable' && BST.statusOfRow({ difference_minor: 0 }).moved_minor === null);
  const practice = PR.bankOf({ accounts: 1, rows: [nov] });
  ok('practice band: state unexplained (counted as not reconciled), why books_moved, amount 14850, words carry {a}', practice.state === 'unexplained' && practice.why === 'books_moved' && practice.unexplained_minor === 14850 && /\{a\}/.test(practice.words), JSON.stringify(practice));

  const tbAt28 = BL.tbBankOf([nov], [nov], '2026-11-28', [{ code: '1500', debit_minor: 2136100, credit_minor: 0 }], chart, 'AUD')[0];
  ok('trial balance at 28 Nov: state unexplained, books now 21,361.00, moved 148.50, statement 21,212.50', tbAt28.state === 'unexplained' && tbAt28.books_now_minor === 2136100 && tbAt28.moved_minor === 14850 && tbAt28.statement_minor === 2121250, JSON.stringify(tbAt28));
  const tbAt30 = BL.tbBankOf([nov], [nov], '2026-11-30', [{ code: '1500', debit_minor: 2136100, credit_minor: 0 }], chart, 'AUD')[0];
  ok('trial balance at 30 Nov (the default): state earlier STILL carries moved 14850 and books as at 28 Nov 2136100, status not_reconciled', tbAt30.state === 'earlier' && tbAt30.moved_minor === 14850 && tbAt30.books_now_minor === 2136100 && tbAt30.status === 'not_reconciled', JSON.stringify(tbAt30));
  const asAt = BL.asAtOf([nov], '2026-11-30').accounts[0];
  ok('as-at line: stale, not tied, moved 14850', asAt.stale === true && asAt.tied === false && asAt.moved_minor === 14850 && asAt.books_now_minor === 2136100);

  const was = { latest: BL.latest, unsigned: BL.unsigned, unexplained: BL.unexplained, accounts: BS.accounts, signed: BL.signedAccounts };
  BL.latest = async () => nov; BL.unsigned = async () => null; BS.accounts = async () => chart; BL.signedAccounts = async () => [{ account_id: 'A' }];
  BL.unexplained = async () => Object.assign(BL.unexplainedOf([nov]), { no_run: false, words: null });
  try {
    const card = await HF.bankCard({ entity: 'e1' }, helpers);
    const said = card.lines.map((l) => l.text).join(' | ');
    ok('Home card: says the books changed with A$148.50 (14850), never "Nothing unexplained"', card.lines.some((l) => l.value === 14850 && /Books changed since the sign-off/.test(l.text)) && !/Nothing unexplained/.test(said), said);
  } finally { BL.latest = was.latest; BL.unsigned = was.unsigned; BL.unexplained = was.unexplained; BS.accounts = was.accounts; BL.signedAccounts = was.signed; }

  /* BANKGRID1 (cold probe Q1, sit-au): the Bank month grid reads the sign-off rows of GET /bank/log. Each row carries the ONE status, so the grid says what statement-files says (A$148.50 books moved), never 0 */
  const fakeDb = { query: async () => ({ rows: [{ seq: 303, moved_minor: '14850', earlier_untied_n: 1, earlier_untied_minor: '7500' }, { seq: 295, moved_minor: '0', earlier_untied_n: 0, earlier_untied_minor: '0' }] }) };
  const judged = await BL.judgedRows(fakeDb, 'e1', [Object.assign({}, nov, { moved_read: undefined, moved_minor: undefined }), Object.assign({}, oct, { moved_read: undefined, moved_minor: undefined })]);
  ok('log rows (the Bank grid door): the 28 Nov sign-off carries status not_reconciled, why books_moved, apart 14850; the October one why unexplained 7500', judged[0].status === 'not_reconciled' && judged[0].why === 'books_moved' && judged[0].apart_now_minor === 14850 && judged[1].why === 'unexplained' && judged[1].apart_now_minor === 7500, JSON.stringify(judged));
  ok('log rows: moved_read is not leaked and the row keeps its own seq/period', judged[0].moved_read === undefined && judged[0].seq === 303 && judged[0].period_to === '2026-11-28');

  /* GUARD (one enforcer): the doors read the one status; no other file derives "reconciled" from a carried difference */
  const read = (file) => fs.readFileSync(path.join(API, file), 'utf8');
  const log = read('lib/bank-rec-log.js');
  ok('guard: read() lays judgedRows on the LIVE statements only (the grid door), never the bare rows, never an undone one (bank4)', log.includes('await judgedRows(db, e, split.statements)') && log.includes('named(db, e, judged)'));
  ok('guard: asAtOf and tbBankLine take the books side from booksFields (statusOfRow), unexplainedOf from statusOfRow', /\.\.\.booksFields\(row\)/.test(log) && /Object\.assign\(line, booksFields\(row\)\)/.test(log) && /statusOfRow\(row\)\)\)/.test(log));
  ok('guard: the practice list lays MOVED_SQL on its newest sign-off rows and reads unexplainedOf', /MOVED_SQL\('l'/.test(read('lib/books-practice.js')) && /log\.unexplainedOf\(bank\.rows\)/.test(read('lib/books-practice.js')));
  ok('guard: the Home card words come from WHY_WORDS and its numbers from the reader', /WHY_WORDS/.test(read('lib/home-facts-bank.js')) && /bankLog\.unexplained\(/.test(read('lib/home-facts-bank.js')));
  ok('guard: MOVED_SQL is books at the signed day minus the books figure signed, with NO made_at test (a seeded row cannot hide a difference)', /ms\.closing_books_minor/.test(BL.MOVED_SQL('l', '$1')) && !/created_at\s*>\s*ms\.made_at/.test(BL.MOVED_SQL('l', '$1')));
  const offenders = [];
  for (const dir of ['lib', 'routes']) {
    for (const file of fs.readdirSync(path.join(API, dir)).filter((n) => n.endsWith('.js'))) {
      if (dir === 'lib' && file === 'bank-rec-log.js') continue;
      const text = read(dir + '/' + file);
      if (/difference_minor\s*(===|==)\s*0\s*\?\s*'(reconciled|tied)'|state:\s*[^,}]*difference_minor[^,}]*'reconciled'/.test(text)) offenders.push(dir + '/' + file);
    }
  }
  ok('guard: no file outside lib/bank-rec-log.js derives a bank "reconciled" from a carried difference', offenders.length === 0, offenders.join(', '));
  console.log(pass + ' checks, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
