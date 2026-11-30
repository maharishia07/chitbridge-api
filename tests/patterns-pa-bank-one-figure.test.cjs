'use strict';
/**
 * tests/patterns-pa-bank-one-figure.test.cjs — PATTERN PA (one fact, one writer), R8-01: the three figures a bank sign-off stores are the SAME on the Home line, the Bank page's line and the trial balance's line.
 * OWNS      the tie of lib/bank-rec-log unexplainedOf · asAtOf · tbBankOf on one stored row, every number written by hand below
 * CALLED BY npm run guards (scripts/guards-list-4.cjs)
 * FLOW      one bank_rec_log row ──▶ the three readers ──▶ statement, books signed and unexplained agree to the cent
 * HAND      bank closing A$21,212.50 = 2121250 minor · books figure signed A$21,287.50 = 2128750 · remainder after the timing items -75.00 → unexplained 7500 (absolute) · apart |2121250 - 2128750| = 7500
 * FAILS WHEN  one reader computes a figure by itself again (tests/patterns-guard.test.cjs fails first: the expression is in two places) or a reader drops the absolute value
 */
const assert = require('assert');
const LOG = require('../lib/bank-rec-log');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };

const AS = '2026-10-25';
const row = { account_id: 'a1', period_to: AS, difference_minor: -7500, closing_bank_minor: 2121250, closing_books_minor: 2128750, currency: 'AUD', made_at: '2026-10-26 09:00:00+00', seq: 3 };
const chart = [{ account_id: 'a1', code: '1500', name: 'Business bank account', role: 'bank' }];
const tbRows = [{ code: '1500', debit_minor: 2128750, credit_minor: 0 }];

const home = LOG.unexplainedOf([row]).accounts[0];
const page = LOG.asAtOf([row], AS).accounts[0];
const line = LOG.tbBankOf([row], [row], AS, tbRows, chart, 'AUD')[0];

t('Home line: unexplained 75.00 (absolute)', () => assert.strictEqual(home.unexplained_minor, 7500));
t('Bank page line: statement 21,212.50, books signed 21,287.50, unexplained 75.00, apart 75.00', () => {
  assert.strictEqual(page.statement_minor, 2121250); assert.strictEqual(page.books_signed_minor, 2128750);
  assert.strictEqual(page.unexplained_minor, 7500); assert.strictEqual(page.apart_minor, 7500);
});
t('trial balance line: the same four figures', () => {
  assert.strictEqual(line.statement_minor, 2121250); assert.strictEqual(line.books_signed_minor, 2128750);
  assert.strictEqual(line.unexplained_minor, 7500); assert.strictEqual(line.apart_minor, 7500);
});
t('the three readers agree on the unexplained figure', () => assert.deepStrictEqual([home.unexplained_minor, page.unexplained_minor, line.unexplained_minor], [7500, 7500, 7500]));
t('a tied sign-off reads 0 on all three', () => {
  const tied = Object.assign({}, row, { difference_minor: 0 });
  assert.deepStrictEqual([LOG.unexplainedOf([tied]).accounts[0].unexplained_minor, LOG.asAtOf([tied], AS).accounts[0].unexplained_minor, LOG.tbBankOf([tied], [tied], AS, tbRows, chart, 'AUD')[0].unexplained_minor], [0, 0, 0]);
});
t('the source has ONE writer of each figure (bank-status statementMinor/booksSignedMinor/unexplainedMinor); the scan finds none in bank-rec-log', () => {
  const scan = require('./support/pattern-scan.cjs');
  assert.deepStrictEqual(scan.scanPA(scan.ROOT).filter((hit) => /bank-rec-log|bank-status/.test(hit.file)), []);
});
console.log(process.exitCode ? 'patterns-pa-bank FAILED' : 'patterns-pa-bank ok (' + pass + ')');
console.log(pass + ' passed, ' + (process.exitCode ? 1 : 0) + ' failed');
