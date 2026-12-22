// @guard
'use strict';
/**
 * tests/posted-date-lodged-mark-1222.test.cjs — b959 data slice: a moved-in journal keeps the day its SOURCE posted it (Xero "Posted Date"), and the owner's lodged word reads in one place. NO figure changes.
 * Pure (no database): the column guess, the cell reader, the insert column with the schema stubbed, the lodged mark over month rows.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const Posted = require('../lib/books-source-posted');
const Mark = require('../lib/books-lodged-mark');
const Past = require('../lib/books-year-past');

let pass = 0,
  fail = 0;
const t = async (name, fn) => {
  try {
    await fn();
    console.log('  PASS  ' + name);
    pass++;
  } catch (e) {
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n        '));
    fail++;
  }
};
const fieldsOf = (headers) => Object.fromEntries(MI.guess('general_ledger', headers).guess.map((g) => [g.incoming, g.field]));
const XERO = ['Date', 'Journal ID', 'Account Code', 'Account', 'Debit', 'Credit', 'Posted Date'];
const QB = ['Transaction date', 'Transaction type', 'Name', 'Account Name', 'Debit', 'Credit', 'Journal number'];

(async () => {
  await t('the Xero header maps Posted Date to posted and Date still to date', () => {
    const map = fieldsOf(XERO);
    assert.strictEqual(map['Posted Date'], 'posted');
    assert.strictEqual(map['Date'], 'date');
    assert.strictEqual(map['Journal ID'], 'journal');
  });
  await t('the same file without the Posted Date column maps every other column exactly as before', () => {
    const without = fieldsOf(XERO.slice(0, 6)),
      withIt = fieldsOf(XERO);
    XERO.slice(0, 6).forEach((header) => assert.strictEqual(withIt[header], without[header], header));
  });
  await t('a file with ONLY Posted Date and no Date never reads the posted day as the journal date: date stays missing and the door asks for it', () => {
    const answer = MI.guess('general_ledger', ['Posted Date', 'Journal ID', 'Account Code', 'Account', 'Debit', 'Credit']);
    assert.ok(answer.missing.includes('date'), 'date must be reported missing');
    assert.ok(!answer.guess.some((item) => item.field === 'date'), 'no column may be guessed as the journal date');
    assert.strictEqual(answer.ready, false);
  });
  await t('"Posting date" alone is still the journal date (unchanged), and a header with both reads each once', () => {
    assert.strictEqual(fieldsOf(['Posting date', 'Account', 'Debit', 'Credit'])['Posting date'], 'date');
    const both = fieldsOf(['Date', 'Posted Date', 'Account', 'Debit', 'Credit']);
    assert.deepStrictEqual([both['Date'], both['Posted Date']], ['date', 'posted']);
  });
  await t('every QuickBooks header maps exactly as the pre-change map (date, type, name, account, debit, credit, journal)', () => {
    const map = fieldsOf(QB);
    assert.deepStrictEqual([map['Transaction date'], map['Account Name'], map['Debit'], map['Credit'], map['Journal number']], ['date', 'account', 'debit', 'credit', 'journal']);
    assert.ok(!Object.values(map).includes('posted'));
    const withJournalDate = fieldsOf(QB.concat(['Journal date']));
    assert.ok(!Object.values(withJournalDate).includes('posted'), 'QuickBooks Journal date is not a posted date');
  });
  await t('QuickBooks headers map nothing to posted (its journal export has no such column)', () => {
    assert.ok(!Object.values(fieldsOf(QB)).includes('posted'));
  });
  await t('postedAtOf: date and minute, date only, blank and not-a-day', () => {
    assert.strictEqual(Posted.postedAtOf('2026-11-25 22:15'), '2026-11-25 22:15');
    assert.strictEqual(Posted.postedAtOf('2026-12-07'), '2026-12-07');
    assert.strictEqual(Posted.postedAtOf('07/12/2026'), '2026-12-07');
    assert.strictEqual(Posted.postedAtOf(''), null);
    assert.strictEqual(Posted.postedAtOf(undefined), null);
    assert.strictEqual(Posted.postedAtOf('2026-02-30'), null);
    assert.strictEqual(Posted.postedAtOf('soon'), null);
  });
  await t('the posted date never enters the journal key or the source_ref', () => {
    const source = fs.readFileSync(path.join(__dirname, '../lib/move-in-ledger.js'), 'utf8');
    const body = /function sourceRefOf[\s\S]*?\n}\n/.exec(source)[0];
    assert.ok(!/posted/i.test(body), 'sourceRefOf must not read posted');
    const key = /const key = [^\n]*\n/.exec(source)[0];
    assert.ok(!/posted/i.test(key), 'the journal grouping key must not read posted');
  });
  await t('column(): adds source_posted_at only when a day is named AND b959 has run', async () => {
    const schemaPath = require.resolve('../lib/schema');
    const real = require.cache[schemaPath].exports;
    const stub = (has) => (require.cache[schemaPath].exports = { hasColumn: async () => has });
    try {
      stub(true);
      const values = ['a'];
      const named = await Posted.within('2026-11-25 22:15', () => Posted.column(values));
      assert.deepStrictEqual(named, { columns: ', source_posted_at', marks: ',$2::timestamp' });
      assert.deepStrictEqual(values, ['a', '2026-11-25 22:15']);
      assert.deepStrictEqual(await Posted.column([]), { columns: '', marks: '' }, 'nothing named, nothing added');
      assert.deepStrictEqual(await Posted.within(null, () => Posted.column([])), { columns: '', marks: '' });
      stub(false);
      assert.deepStrictEqual(await Posted.within('2026-11-25', () => Posted.column([])), { columns: '', marks: '' }, 'before b959 the insert is what it was');
    } finally {
      require.cache[schemaPath].exports = real;
    }
  });
  const month = (period, reason, status) => ({ fiscal_year: 'FY27', period, row: { status: status || 'hard_locked', reason } });
  const word = Past.yearCloseReason('FY26', true),
    plain = Past.yearCloseReason('FY26', false),
    prepared = 'Tax period closed — FY27 Q1';
  await t('lodged mark: the year-close word says it with no day; a tax close alone says nothing', () => {
    assert.deepStrictEqual(Mark.markOfMonths([month(1, word), month(2, word), month(3, word)], new Map()), { said: true, on: null });
    assert.deepStrictEqual(Mark.markOfMonths([month(1, prepared, 'soft_locked'), month(2, prepared, 'soft_locked'), month(3, prepared, 'soft_locked')], new Map()), { said: false, on: null });
    assert.deepStrictEqual(Mark.markOfMonths([month(1, plain), month(2, plain)], new Map()), { said: false, on: null }, 'a year closed without the word is not lodged');
  });
  await t('lodged mark: said only when EVERY month is; the day only when all months agree', () => {
    const days = (pairs) => new Map(pairs.map(([period, day]) => ['FY27/' + period, day]));
    const open = (period) => month(period, '', 'open');
    assert.deepStrictEqual(Mark.markOfMonths([open(1), open(2), open(3)], days([[1, '2026-10-21'], [2, '2026-10-21'], [3, '2026-10-21']])), { said: true, on: '2026-10-21' });
    assert.deepStrictEqual(Mark.markOfMonths([open(1), open(2), open(3)], days([[1, '2026-10-21'], [2, '2026-10-21']])), { said: false, on: null });
    assert.deepStrictEqual(Mark.markOfMonths([open(1), open(2)], days([[1, '2026-10-21'], [2, '2026-10-28']])), { said: true, on: null });
    assert.deepStrictEqual(Mark.markOfMonths([], new Map()), { said: false, on: null });
    assert.deepStrictEqual(Mark.markOfMonths([{ fiscal_year: 'FY27', period: 1, row: null }], days([[1, '2026-10-21']])), { said: false, on: null }, 'a month the books hold no row for is not said');
  });
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
