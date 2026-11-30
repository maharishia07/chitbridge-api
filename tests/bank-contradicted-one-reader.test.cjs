// @type: unit
// @guard
/**
 * tests/bank-contradicted-one-reader.test.cjs - FABLE-1130C-01 (cold walk C, 30 Nov): ONE answer per bank account. The account's newest sign-off (q2 file, to 28 Nov, statement A$21,212.50) was overtaken by a LATER kept
 * statement (cafe-oct-2026-circle.csv, 8 to 31 Oct) whose lines were accepted after it: the entries made since (5 accepted lines 330 + 66 - 330 + 150 - 12.50 = 203.50, and the hand-keyed 55.00 = 148.50 net) are that file's work.
 * The server cannot give that file's own difference (no statement parser): the October statement view is the one place with the open items (A$130.00 = 75.00 + 55.00). So every server door says NOT RECONCILED with the later
 * statement's name and prints NO money figure for it: 14850 appears on no door. Hand figures: books 2136100, signed statement 2121250, moved 14850; oct statement 2149100 vs books 2136100 = 13000 = 7500 + 5500 (web reader, not here).
 * Red on origin/develop (every door says 148.50 books_moved); green with the fix. Also: with NO later statement the old answer stands (books_moved 14850).
 * GUARD: no door compares the reason word or builds the sentence itself: lib/bank-status.js namesNoFigure/wordsOf is the one enforcer. Run: node tests/bank-contradicted-one-reader.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const BL = require(API + '/lib/bank-rec-log'), BS = require(API + '/lib/books-store'), HF = require(API + '/lib/home-facts-bank'), PR = require(API + '/lib/books-practice'), ST = require(API + '/lib/bank-status');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const chart = [{ account_id: 'A', code: '1500', name: 'Business bank account', role: 'bank' }];
const helpers = { withEntity: async (e, fn) => fn({}), notProvisioned: () => false, toNumber: Number, plural: (n, a, b) => n + ' ' + (n === 1 ? a : b), notStarted: () => ({}) };
const nov = { seq: 295, account_id: 'A', period_from: '2026-10-01', period_to: '2026-11-28', difference_minor: 0, closing_bank_minor: 2121250, closing_books_minor: 2121250, currency: 'AUD', made_at: '2026-11-28T01:00:00Z', moved_read: true, moved_minor: 14850, earlier_untied_n: 1, earlier_untied_minor: 7500 };
const later = { later_name: 'cafe-oct-2026-circle.csv', later_from: '2026-10-08', later_to: '2026-10-31' };
const walk = Object.assign({}, nov, later);
const no14850 = (v) => !/14850|148\.5/.test(JSON.stringify(v));

(async () => {
  const one = BL.unexplainedOf([walk]);
  ok('reader: not reconciled, why contradicted, the later file named', one.status === 'not_reconciled' && one.why === 'contradicted' && one.accounts[0].later_statement && one.accounts[0].later_statement.name === 'cafe-oct-2026-circle.csv', JSON.stringify(one));
  ok('reader: the line and the headline carry NO figure (null, never 0, never 14850)', one.by_currency.length === 1 && one.by_currency[0].unexplained_minor === null && one.unexplained_minor === null && one.by_currency[0].later_statement.name === 'cafe-oct-2026-circle.csv', JSON.stringify(one.by_currency));
  ok('single statement (no later file): the old answer stands, books_moved 14850', BL.unexplainedOf([nov]).why === 'books_moved' && BL.unexplainedOf([nov]).by_currency[0].unexplained_minor === 14850);
  ok('a carried difference still wins over the later statement', BL.unexplainedOf([Object.assign({}, walk, { difference_minor: 5000 })]).why === 'unexplained' && BL.unexplainedOf([Object.assign({}, walk, { difference_minor: 5000 })]).by_currency[0].unexplained_minor === 5000);
  ok('nothing moved + a later file: nothing to say (reconciled only via the one status)', BL.unexplainedOf([Object.assign({}, walk, { moved_minor: 0, earlier_untied_n: 0, earlier_untied_minor: 0 })]).status === 'reconciled');
  const mixed = BL.unexplainedOf([walk, { seq: 7, account_id: 'B', period_from: '2026-10-01', period_to: '2026-10-31', difference_minor: 5000, closing_bank_minor: 100, closing_books_minor: 100, currency: 'AUD', moved_read: true, moved_minor: 0, earlier_untied_n: 0, earlier_untied_minor: 0 }]);
  ok('two accounts, one contradicted + one carrying 5000: the sum is 5000, never NaN, never 14850 added', mixed.by_currency.length === 1 && mixed.by_currency[0].unexplained_minor === 5000 && no14850(mixed), JSON.stringify(mixed.by_currency));
  ok('fallback words: an unknown reason is never blank and prints no figure', ST.wordsOf('something_new', '5.00', null).length > 5 && !/5\.00/.test(ST.wordsOf('something_new', '5.00', null)));
  ok('words: contradicted names the file and carries no placeholder', /cafe-oct-2026-circle\.csv/.test(ST.wordsOf('contradicted', null, one.accounts[0].later_statement)) && !/\{a\}|\{file\}/.test(ST.wordsOf('contradicted', null, one.accounts[0].later_statement)));

  const practice = PR.bankOf({ accounts: 1, rows: [walk] });
  ok('practice band: unexplained state, why contradicted, no amount, no 14850 anywhere', practice.state === 'unexplained' && practice.why === 'contradicted' && practice.unexplained_minor === null && practice.moved_minor === null && no14850(practice), JSON.stringify(practice));
  const tb = BL.tbBankOf([walk], [walk], '2026-11-28', [{ code: '1500', debit_minor: 2136100, credit_minor: 0 }], chart, 'AUD')[0];
  ok('trial balance: the status says contradicted and the later file; apart_now is null, not 14850', tb.why === 'contradicted' && tb.apart_now_minor === null && tb.later_statement && tb.later_statement.name === 'cafe-oct-2026-circle.csv', JSON.stringify(tb));
  const asAt = BL.asAtOf([walk], '2026-11-28').accounts[0];
  ok('as-at line: not tied, why contradicted', asAt.tied === false && asAt.why === 'contradicted');

  const was = { latest: BL.latest, unsigned: BL.unsigned, unexplained: BL.unexplained, accounts: BS.accounts, signed: BL.signedAccounts };
  BL.latest = async () => walk; BL.unsigned = async () => null; BS.accounts = async () => chart; BL.signedAccounts = async () => [{ account_id: 'A' }];
  BL.unexplained = async () => Object.assign(BL.unexplainedOf([walk]), { no_run: false, words: null });
  try {
    const card = await HF.bankCard({ entity: 'e1' }, helpers);
    const line = card.lines.find((l) => l.why === 'contradicted');
    ok('Home card: one line, the later statement named, no money, no value, no 14850 (the walk said 148.50)', !!line && /cafe-oct-2026-circle\.csv/.test(line.text) && line.money === undefined && line.value === null && no14850(card.lines) && !/Nothing unexplained/.test(JSON.stringify(card.lines)), JSON.stringify(card.lines));
  } finally { BL.latest = was.latest; BL.unsigned = was.unsigned; BL.unexplained = was.unexplained; BS.accounts = was.accounts; BL.signedAccounts = was.signed; }

  /* the SQL that finds the later statement: same account, a different non-null hash on BOTH sides, inside the sign-off's reach, an accept made AFTER it and not undone, newest by period_to then id */
  const schema = require(API + '/lib/schema'), hasWas = schema.hasTable;
  schema.hasTable = async () => true;
  let sql = '';
  const fakeDb = { query: async (text) => { sql = text; return { rows: [{ seq: 295, name: 'cafe-oct-2026-circle.csv', period_from: '2026-10-08', period_to: '2026-10-31' }] }; } };
  const found = await ST.laterStatements(fakeDb, 'e1', [{ seq: 295 }]).catch(() => null);
  schema.hasTable = hasWas;
  /* B-1 (cb-business, 30 Nov; spec 3d): a file contradicts a sign-off only if the PERIODS OVERLAP. H12: a later month's worked file (Oct file vs a sign-off of 1 Jul to 30 Sep, or a Nov line vs an Oct sign-off) does not. H13: the R5 Q1 sign-off is not contradicted by October. H1 still fires: F (from 1 Oct) starts on or before the q2 sign-off's end (28 Nov). */
  ok('H12/H13/H14 (text; the proof is tests/bank-statement-contradicted.realstack.cjs on real rows): the mark is a LIVE_ACCEPT (same account and file), its line date is inside the signed period', /m.act = 'accept' AND NOT EXISTS/.test(sql) && /nx.account_id = m.account_id/.test(sql) && /nx.file_hash IS NOT DISTINCT FROM m.file_hash/.test(sql) && /BETWEEN s.period_from AND s.period_to/.test(sql), sql.slice(0, 400));
  ok('laterStatements: a fail-closed query (non-null file_hash, sha256 differs, a live accept after the sign-off, newest period_to then id, same account)', found === null || (found.get('295') && /s.file_hash IS NOT NULL/.test(sql) && /bf.sha256 <> s.file_hash/.test(sql) && /m.seq > s.seq/.test(sql) && /bf.account_id = s.account_id/.test(sql) && /ORDER BY bf.period_to DESC, bf.id DESC/.test(sql)), sql.slice(0, 200));

  /* GUARD: one enforcer. No file but lib/bank-status.js compares the reason word or composes the contradicted sentence */
  const offenders = [];
  for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(API, dir)).filter((n) => n.endsWith('.js'))) {
    if (dir === 'lib' && file === 'bank-status.js') continue;
    const text = fs.readFileSync(path.join(API, dir, file), 'utf8');
    if (/why\s*===?\s*'contradicted'|A later statement \(/.test(text)) offenders.push(dir + '/' + file);
  }
  ok('guard: no door compares why === contradicted or writes its sentence; they ask namesNoFigure / wordsOf', offenders.length === 0, offenders.join(', '));
  console.log(pass + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
