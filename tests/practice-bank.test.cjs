'use strict';
/**
 * tests/practice-bank.test.cjs — ACC-675: the firm's bank facts (lib/books-practice-bank.js), the answer built from a client's rows. HAND figures (AUD, minor units); money in the account is positive, overdrawn or owed negative.
 *   A  bank 11,078.00, books 10,000.00            differ, bank minus books +1,078.00
 *   B  overdraft: statement -500.00, books -500.00  agree (same sign rule on both sides)
 *   C  overdraft: statement -500.00, books -450.00  differ, -50.00
 *   D  card: owed 200.00 is -20000 on both          agree
 *   E  no statement at all                          no_statement, never 0.00
 *   F  a file with no closing                       no_balance
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 * Run: node tests/practice-bank.test.cjs
 */
// @guard
const assert = require('assert');
const B = require('../lib/books-practice-bank');

const MONTHS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
const TODAY = '2026-12-10';
const FULL = [['2026-06-01', '2026-11-30']];
let ran = 0;
const same = (got, want, why) => { ran += 1; assert.deepStrictEqual(got, want, why); };

const account = (id, over) => Object.assign({ account_id: id, code: '10' + id, name: 'Bank ' + id, label: null, statement_to: '2026-11-30', closing_minor: '1000000', books_minor: '1000000', statement_currency: 'AUD', spans: FULL, first_day: '2025-07-05', made_on: null }, over || {});
const row = (accounts, over) => Object.assign({ entity_id: 'x', currency: 'AUD', currencies: 1, accounts, files: null, signed: null }, over || {});
const view = (accounts, over) => B.clientView(row(accounts, over), MONTHS, TODAY);

const a = view([account('a', { closing_minor: '1107800', books_minor: '1000000' })]);
same([a.state, a.accounts[0].bank_minus_books_minor, a.difference], ['differ', 107800, [{ currency: 'AUD', difference_minor: 107800, accounts_differing: 1 }]], 'A differs by 1,078.00');
same(a.accounts[0].days_old, 10, 'the statement is ten days old');

const b = view([account('b', { closing_minor: '-50000', books_minor: '-50000' })]);
same([b.state, b.accounts[0].bank_minus_books_minor, b.difference], ['agree', 0, []], 'B an overdraft agreeing');
const c = view([account('c', { closing_minor: '-50000', books_minor: '-45000' })]);
same([c.state, c.accounts[0].bank_minus_books_minor, c.difference[0].difference_minor], ['differ', -5000, 5000], 'C an overdraft 50.00 deeper at the bank; the client row shows the size');
const d = view([account('d', { closing_minor: '-20000', books_minor: '-20000' })]);
same(d.state, 'agree', 'D a card owing 200.00 on both');

const e = view([account('e', { statement_to: null, closing_minor: null, books_minor: null, statement_currency: null, spans: null })]);
same([e.state, e.accounts[0].state, e.accounts[0].bank_minor, e.accounts[0].books_minor, e.accounts[0].bank_minus_books_minor, e.statement_missing], ['statement_missing', 'no_statement', null, null, null, true], 'E no statement is never 0.00');
same(e.accounts[0].missing_months, MONTHS, 'every month shown is missing');

const f = view([account('f', { closing_minor: null })]);
same([f.state, f.accounts[0].state, f.accounts[0].bank_minus_books_minor], ['no_balance', 'no_balance', null], 'F a file with no closing cannot agree');

/* two accounts: the sizes are added, never netted against each other */
const two = view([account('g', { closing_minor: '1010000' }), account('h', { closing_minor: '990000' })]);
same(two.difference, [{ currency: 'AUD', difference_minor: 20000, accounts_differing: 2 }], 'plus 100.00 and minus 100.00 are 200.00 of difference, never 0');

/* a month before the account began is not missing; an account never used is left out */
const young = view([account('i', { first_day: '2026-10-12', spans: [['2026-10-12', '2026-11-30']] })]);
same([young.state, young.accounts[0].missing_months], ['agree', []], 'nothing is asked of the months before the account');
same(young.months.map((m) => m.have), [null, null, null, null, true, true], 'a month before the books began is neither kept nor missing');
same(view([account('j', { first_day: null, made_on: null, statement_to: null, spans: null })]).state, 'no_bank', 'a ledger never used and with no statement is not an account to reconcile');

/* a gap counts even when the newest statement agrees */
const gap = view([account('k', { spans: [['2026-06-01', '2026-08-31'], ['2026-10-01', '2026-11-30']] })]);
same([gap.state, gap.accounts[0].missing_months, gap.months.map((m) => m.have)], ['statement_missing', ['2026-09'], [true, true, true, false, true, true]], 'September missing');

same(view([account('l', { statement_currency: 'USD' })]).state, 'no_balance', 'another currency is not compared');

/* open lines: counted on a file no sign-off covers */
const waiting = view([account('m')], { files: [{ account_id: 'm', from: '2026-11-01', to: '2026-11-30', open_lines: 5 }], signed: [] });
same([waiting.open_lines, waiting.accounts[0].open_lines], [5, 5], 'five lines still to answer');

/* the tiles: a client both differing and missing counts in both; one not shown counts as a client only */
const both = view([account('n', { closing_minor: '1000100', spans: [['2026-11-01', '2026-11-30']] })]);
same(B.tilesOf([a, b, e, both, f], 2), { clients: 7, agree: 1, differ: 2, statement_missing: 2, not_checked: 2, not_shown: 2,difference: [{ currency: 'AUD', difference_minor: 107900, accounts_differing: 2 }] }, 'the tiles');

/* the statement can be built: every helper it splices is there (the first real database run found one that was not) */
const sql = B.statementSql({ closing: true, counts: true });
same([/undefined|\[object/.test(sql), /bank_statement_file/.test(sql)], [false, true], 'the statement of one client builds whole');

console.log(ran + ' checks passed (practice bank)');
