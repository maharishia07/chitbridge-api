'use strict';
// @guard
/**
 * tests/books-bank-one-rule.test.cjs - one rule for a shop's bank months, asked through Period end (lib/books-period-end) and through the firm's list (lib/books-practice-bank). No database.
 * OWNER     cb-accounting
 * RISK      money (a read)
 * HAND (AUD, today 10 Dec 2026, months Jun to Nov). Main account 1020 and a second account 1021, both in use since 1 Jul 2025.
 *   1020: files Jun to Nov, books entries every month. 1021: a file for every month but September (no entries in September), signed off to 31 Aug.
 *   So September is short of a statement on both pages, through the second account only.
 */
const assert = require('assert');
const View = require('../lib/books-period-end');
const Firm = require('../lib/books-practice-bank');
const Files = require('../lib/bank-statement-file');
const roles = require('../lib/cash-roles');

let ran = 0;
const same = (got, want, why) => { ran += 1; assert.deepStrictEqual(got, want, why); };
const TODAY = '2026-12-10';
const MONTHS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];

/* which ledgers a statement is asked of */
const chart = [
  { account_id: 'g', is_group: true, role: null, parent_id: null },
  { account_id: 'main', role: 'bank', parent_id: 'g' },
  { account_id: 'second', role: null, parent_id: 'g' },
  { account_id: 'card', role: 'card', parent_id: 'g' },
  { account_id: 'od', role: 'bank_od', parent_id: 'o' },
  { account_id: 'od2', role: null, parent_id: 'o' },
  { account_id: 'sales', role: 'sales', parent_id: 'i' }
];
same(chart.filter((item) => !item.is_group && roles.isBankLedger(chart, item)).map((item) => item.account_id), ['main', 'second', 'card'], 'the accounts the Bank page offers; the overdraft ledger comes later on every page at once');

/* one shop, both pages */
const spans = { main: [['2026-06-01', '2026-11-30']], second: [['2026-06-01', '2026-08-31'], ['2026-10-01', '2026-11-30']] };
const periodFacts = (more) => Object.assign({
  accounts: [{ account_id: 'main', starts: '2025-07-01' }, { account_id: 'second', starts: '2025-07-01' }],
  entries: new Map(MONTHS.map((month) => [month, new Set(['main'])])),
  files: [].concat(...Object.entries(spans).map(([id, list]) => list.map(([from, to]) => ({ account_id: id, from, to, added_at: '2026-12-01T00:00:00.000Z', added_day: '2026-12-01' })))),
  signedTo: new Map([['second', '2026-08-31']])
}, more || {});
const cell = (facts, month) => View.bankOf(facts, { key: month, from: month + '-01', to: Files.monthBounds(month).last }, TODAY);
const account = (id, over) => Object.assign({ account_id: id, code: id === 'main' ? '1020' : '1021', name: id, label: null, active: true, statement_to: '2026-11-30', newest_to: '2026-11-30', closing_minor: '1000000', books_minor: '1000000', statement_currency: 'AUD', spans: spans[id], first_day: '2025-07-01', made_on: null }, over || {});
const firm = (accounts, latest) => Firm.clientView({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts, files: null, signed: null, latest: latest || null }, MONTHS, TODAY);

const both = firm([account('main'), account('second')], [{ account_id: 'second', period_to: '2026-08-31' }]);
same(MONTHS.filter((month) => cell(periodFacts(), month).state === 'no_statement'), ['2026-09'], 'Period end: September only');
same(both.months.filter((one) => one.have === false).map((one) => one.month), ['2026-09'], 'the firm\'s list: September only');
same([both.state, both.statement_missing, both.accounts[1].missing_months], ['statement_missing', true, ['2026-09']], 'through the second account');
same(cell(periodFacts(), '2026-09'), { state: 'no_statement', words: 'no statement' }, 'the main account has entries in September');

/* a quiet month: no entries anywhere, the account in use, no statement */
const quiet = periodFacts({ entries: new Map(), files: [], signedTo: new Map() });
same(cell(quiet, '2026-09'), { state: 'no_statement', words: 'no statement, no entries in the books' }, 'Period end says it, and says why it looks quiet');
same(firm([account('main', { spans: null, statement_to: null, newest_to: null, closing_minor: null })]).accounts[0].missing_months, MONTHS, 'the firm\'s list says the same');

/* signed off without a kept file: not missing on either page */
const signed = periodFacts({ files: [], signedTo: new Map([['main', '2026-11-30'], ['second', '2026-11-30']]) });
same(cell(signed, '2026-09'), { state: 'checked', words: 'signed off' }, 'Period end');
const signedFirm = firm([account('main', { spans: null, statement_to: null, newest_to: null, closing_minor: null })], [{ account_id: 'main', period_to: '2026-11-30' }]);
same([signedFirm.statement_missing, signedFirm.accounts[0].missing_months, signedFirm.state], [false, [], 'no_balance'], 'the firm\'s list: nothing missing, and never "agree" with no balance');

/* before the account began, a running month, a closed account */
same(cell(periodFacts({ accounts: [{ account_id: 'main', starts: '2026-10-05' }], entries: new Map(), files: [], signedTo: new Map() }), '2026-09'), { state: 'none', words: 'no bank entries' }, 'before it began');
same(cell(quiet, '2026-12'), { state: 'none', words: 'no bank entries' }, 'a month still running is not short while the books have nothing in it');
same(cell(periodFacts({ accounts: [{ account_id: 'main', starts: '2025-07-01', active: false }], entries: new Map(), files: [], signedTo: new Map() }), '2026-09').state, 'none', 'a closed account with no entries');

/* the newest statement has no balance: the figures stand on the newest one that has, and the answer says so */
const later = firm([account('main', { statement_to: '2026-10-31', newest_to: '2026-11-30', closing_minor: '1107800' })]);
same([later.state, later.accounts[0].statement_to, later.accounts[0].bank_minus_books_minor, later.accounts[0].newer_without_balance], ['differ', '2026-10-31', 107800, '2026-11-30'], 'differs on 31 October, a later file carries no balance');
same(firm([account('main')]).accounts[0].newer_without_balance, null, 'nothing newer');
const sql = Firm.statementSql({ closing: true, counts: true, log: true, evidence: true });
same([/closing_minor IS NOT NULL/.test(sql), /AS latest/.test(sql), /undefined|\[object/.test(sql)], [true, true, false], 'the read takes the newest statement that carries a balance, and the sign-offs');

/* 1020 Bank agreeing and 2020 Bank overdraft, 500.00 owed, no file ever: 2020 stays on the list with its figure, nothing is asked of it */
same(roles.SHOWN_ONLY_ROLES, ['bank_od'], 'the one place that says which are only shown');
const overdraft = (over) => account('od', Object.assign({ code: '2020', name: 'Bank overdraft', asked: false, spans: null, statement_to: null, newest_to: null, closing_minor: null, statement_currency: null, books_minor: '-50000' }, over || {}));
const pair = firm([account('main'), overdraft()]);
same([pair.state, pair.statement_missing, pair.accounts.length], ['agree', false, 2], 'the client\'s word comes from the account that is asked');
same([pair.accounts[1].state, pair.accounts[1].books_minor, pair.accounts[1].missing_months, pair.accounts[1].open_lines], ['no_statement', -50000, [], 0], 'the overdraft row says no statement, never agree');
same(pair.months.every((one) => one.have === true), true, 'no month is short through it');
const alone = firm([overdraft()]);
same([alone.state, alone.statement_missing, Firm.tilesOf([alone], 0).not_checked], ['no_statement', false, 1], 'alone: no statement, nothing to do counted');
same(firm([account('main'), overdraft({ books_minor: '0' })]).accounts.length, 1, 'no balance and no file: nothing to show');

/* signed to a day inside the month: September signed to the last bank line, the 19th */
const upTo = (main, second) => cell(periodFacts({ signedTo: new Map([['main', main], ['second', second]].filter((one) => one[1])), files: [].concat(...['main', 'second'].map((id) => [{ account_id: id, from: '2026-06-01', to: '2026-11-30', added_at: '2026-12-01T00:00:00.000Z' }])) }), '2026-09');
same(upTo('2026-09-19', '2026-09-19'), { state: 'unchecked', words: 'signed off to 19 Sep 26' }, 'last line 19 September: said, and not finished');
same(upTo('2026-09-15', '2026-09-30'), { state: 'unchecked', words: 'signed off to 15 Sep 26' }, 'half a month, the other account whole: the earliest day');
same(upTo('2026-09-19', '2026-09-12'), { state: 'unchecked', words: 'signed off to 12 Sep 26' }, 'two part-signed: the earliest day');
same(upTo('2026-09-30', null), { state: 'unchecked', words: 'not signed off' }, 'one account not signed at all');
same(upTo('2026-09-19', '2026-08-31'), { state: 'unchecked', words: 'not signed off' }, 'a sign-off that ends before the month does not reach into it');
same(upTo('2026-10-31', '2026-10-31'), { state: 'checked', words: 'signed off' }, 'the next month signed (same balance carried): September is whole');
same(upTo('2026-09-30', '2026-09-30'), { state: 'checked', words: 'signed off' }, 'to the 30th exactly');

/* card and UPI ledgers: asked only once a statement is kept or signed for them (the Bank page's rule) */
const channels = chart.concat({ account_id: 'upi', role: 'upi', parent_id: 'g' });
const askedOf = (held) => channels.filter((item) => !item.is_group && roles.isAskedForStatement(channels, item, held.includes(item.account_id))).map((item) => item.account_id);
same(askedOf([]), ['main', 'second'], 'no card statement: card and UPI are not asked, the second bank account is');
same(askedOf(['card']), ['main', 'second', 'card'], 'a card statement kept once: asked from then on');
same(askedOf(['upi', 'od']), ['main', 'second', 'upi'], 'UPI the same; the overdraft stays as decided');
/* the firm's list: a shop with card sales and no card statement */
const card = (over) => account('card', Object.assign({ code: '1520', name: 'Card', asked: false, ledger: true, spans: null, statement_to: null, newest_to: null, closing_minor: null, statement_currency: null, books_minor: '0' }, over || {}));
const shop = firm([account('main'), card()]);
same([shop.state, shop.statement_missing, shop.accounts.length, shop.accounts[1].missing_months, shop.months.every((one) => one.have === true)], ['agree', false, 2, [], true], 'the months can finish; the card stays listed, also at nil');
const once = firm([account('main'), card({ asked: true, spans: [['2026-06-01', '2026-06-30']], statement_to: '2026-06-30', newest_to: '2026-06-30', closing_minor: '0' })]);
same([once.statement_missing, once.accounts[1].missing_months], [true, ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']], 'its gaps count');
/* the SQL twin names the two channels from the one list */
const askedSql = require('../lib/bank-statement-file').statementAskedSql('la', '$1', true);
same([askedSql.includes('NOT IN (' + roles.TRANSIT_ROLES.map((role) => "'" + role + "'").join(',') + ')'), /bank_statement_file/.test(askedSql), /bank_rec_log/.test(askedSql)], [true, true, true], 'the twin');

/* the practice list: an asked account with entries and no sign-off means not reconciled */
const Practice = require('../lib/books-practice'),
  Health = require('../lib/practice-health');
const signedRow = { account_id: 'main', period_to: '2026-06-30', difference_minor: 0, currency: 'AUD' };
const practiceOf = (unsigned) => Practice.bankOf({ accounts: 1, rows: [signedRow], any: [signedRow], unsigned });
const gist = (bank) => [bank.state, bank.reconciled_to, bank.status, bank.words];
same(gist(practiceOf(1)), ['no_run', null, 'not_reconciled', 'one bank account is not signed off'], 'two accounts, one signed');
same(gist(practiceOf(2))[3], '2 bank accounts are not signed off', 'more than one');
same([practiceOf(0).state, practiceOf(0).reconciled_to], ['reconciled', '2026-06-30'], 'both signed; card settlements that are not asked are not counted');
const fyDays = Array.from({ length: 12 }, (_, index) => Files.monthBounds(index < 6 ? '2025-' + String(index + 7).padStart(2, '0') : '2026-' + String(index - 5).padStart(2, '0')).last);
const yearOf = (bank) => Health.yearEndOf(fyDays.map((end, index) => ({ fiscal_year: 2025, period: index + 1, end_date: end, status: 'hard_locked' })), bank, TODAY);
same([yearOf(practiceOf(0)).complete, yearOf(practiceOf(1)).complete], [true, false], 'the year is complete only with every asked account signed');
const unsigned = Practice.unsignedSql('$1');
same([unsigned.includes('NOT IN (' + roles.TRANSIT_ROLES.map((role) => "'" + role + "'").join(',') + ')'), /NOT ue\.is_opening/.test(unsigned), /FROM bk WHERE/.test(unsigned)], [true, true, true], 'the count asks the one rule, entries, the run');

/* October signed, September not: October's own sign-off counts, the month before is named */
const span = (month) => ({ from: month + '-01', to: Files.monthBounds(month).last });
const signedFacts = (months, withFile, more) => periodFacts(Object.assign({
  accounts: [{ account_id: 'main', starts: '2026-09-01' }],
  files: withFile ? [Object.assign({ account_id: 'main' }, span('2026-10'))] : [],
  signedTo: new Map(),
  signedSpans: new Map([['main', months.map(span)]])
}, more || {}));
for (const withFile of [true, false]) {
  const alone = cell(signedFacts(['2026-10'], withFile), '2026-10');
  same([alone.state, alone.words, alone.earlier.month], ['unchecked', 'signed off, an earlier month is not', '2026-09'], 'October signed alone, kept file: ' + withFile);
}
const bothSigned = signedFacts(['2026-09', '2026-10'], false, { signedTo: new Map([['main', '2026-10-31']]) });
same([cell(bothSigned, '2026-09').words, cell(bothSigned, '2026-10').words], ['signed off', 'signed off'], 'September signed too');
same(cell(signedFacts(['2026-09', '2026-10'], false), '2026-10').words, 'signed off', 'covered by their own periods, nothing earlier is open');
const two = signedFacts(['2026-10'], false, { accounts: [{ account_id: 'main', starts: '2026-10-01' }, { account_id: 'second', starts: '2026-09-01' }], signedSpans: new Map([['main', [span('2026-10')]], ['second', [span('2026-10')]]]) });
same(cell(two, '2026-10').earlier.month, '2026-09', 'two accounts: the one with a month before is named');
same(cell(signedFacts(['2026-10'], false, { signedSpans: new Map([['main', [{ from: '2026-10-16', to: '2026-10-31' }]]]) }), '2026-10').state === 'checked', false, 'the later half alone does not cover October');
/* the firm's list: a signed month without a kept file is not missing */
const october = Firm.clientView({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts: [account('main', { first_day: '2026-10-01', spans: null, statement_to: null, newest_to: null, closing_minor: null, statement_currency: null })], files: [], signed: [Object.assign({ account_id: 'main' }, span('2026-10'))], latest: null }, ['2026-10'], TODAY);
same([october.accounts[0].missing_months, october.statement_missing], [[], false], 'firm list: October is not missing');

/* a signed September says signed on Period end and on the firm's list, with the run (signed_to) and by its own period alone */
const september = (latest) => Firm.clientView({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts: [account('main', { first_day: '2026-09-01', spans: [['2026-09-01', '2026-09-30']] })], files: [], signed: [Object.assign({ account_id: 'main' }, span('2026-09'))], latest }, ['2026-09'], TODAY);
for (const latest of [[{ account_id: 'main', period_to: '2026-09-30' }], null]) {
  const seen = september(latest);
  same([seen.accounts[0].missing_months, seen.statement_missing, seen.months[0].have], [[], false, true], 'firm list: September signed');
}
same(cell(signedFacts(['2026-09'], true, { files: [Object.assign({ account_id: 'main' }, span('2026-09'))] }), '2026-09').words, 'signed off', 'Period end: September signed');

/* Two Halves: files 02-04 and 17-19 Sep, 05-31 Oct; signed 17-19 Sep and 05-31 Oct. October opens with the September close, so the signed spans count it from 20 Sep (counts_from, books cases); 02-04 Sep stays to be signed */
const kept = (from, to) => ({ account_id: 'main', from, to });
const halves = (countsFrom) => periodFacts({ accounts: [{ account_id: 'main', starts: '2026-09-02' }], entries: new Map([['2026-09', new Set(['main'])], ['2026-10', new Set(['main'])]]),
  files: [kept('2026-09-02', '2026-09-04'), kept('2026-09-17', '2026-09-19'), kept('2026-10-05', '2026-10-31')], signedTo: new Map(),
  signedSpans: new Map([['main', [{ from: '2026-09-17', to: '2026-09-19' }, { from: '2026-10-05', to: '2026-10-31', counts_from: countsFrom }]]]) });
same([cell(halves('2026-09-20'), '2026-10').words, cell(halves('2026-09-20'), '2026-10').earlier.month], ['signed off, an earlier month is not', '2026-09'], 'October carries on from September: covered, September named');
same(cell(halves('2026-09-20'), '2026-09').words, '02 to 04 Sep 26 not signed off', 'September says which statement is left');
same([cell(halves(null), '2026-10').words, cell(halves(null), '2026-09').state], ['not signed off', 'unchecked'], 'opening does not match: the days stay open');

console.log(ran + ' checks passed (one bank rule)');
