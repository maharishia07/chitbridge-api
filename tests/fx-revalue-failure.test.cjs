'use strict';
// @guard
/**
 * tests/fx-revalue-failure.test.cjs - the period-end FX revaluation (lib/fx-rates.js revalue) in the FAILURE direction: no rate, a rate of nothing, a locked or closed period, nothing to revalue, a month the books do not know.
 * OWNS      the proof that revalue() refuses in words and writes NOTHING when: a closing rate is missing (or older than the month), a stored rate is zero or negative, the month is locked (soft or hard), the year is closed, no foreign balance is open, the month is not one the books know
 * FAILS WHEN  a revaluation is posted at a zero or negative rate, a locked or closed month takes the entry, a refusal leaves a half entry behind, or a refusal loses its code or words
 * CARD      14-accounting/foreign-currency
 * No database: the books run on the in-memory store (tests/support/books-harness.cjs). The success direction, the reversal and the duplicate answer are in tests/fx-rates.test.cjs; the door (route) shape is in the contract tests.
 * Run: node tests/fx-revalue-failure.test.cjs
 */
const assert = require('assert');
const path = require('path');
const H = require('./support/books-harness.cjs');

const SHOP = '11111111-1111-4111-8111-111111111111', BUYER = '22222222-2222-4222-8222-222222222222';
const FY = '2026-27';
let n = 0;
const ok = async (what, fn) => { await fn(); n++; console.log('  ok  ' + what); };
const said = async (fn) => { try { await fn(); } catch (err) { return err; } return null; };

(async () => {
  const X = H.load();
  if (!X.src.dir) { console.log('SKIP: ' + X.src.why); return; }
  const { B, T, store, db } = X;
  const FX = require(path.join(H.API, 'lib', 'fx-rates'));
  if (typeof X.E.posting().fxRevaluation !== 'function') { console.log('SKIP: the engines are older than v1.45.0 (no fxRevaluation)'); return; }
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-20T06:00:00Z');
  T.parties.push({ owner: SHOP, party_id: BUYER, name: 'Acme Inc (US)', customer: true, credit_days: 30 });
  await B.enable(db, SHOP, { by: SHOP, today: '2026-10-01', country: 'IN' });
  const s = await B.settingOf(db, SHOP);

  /* a USD sale on 14 Oct at 83.25 leaves USD 1,000 open at 31 Oct */
  await FX.add(db, SHOP, s, { date: '2026-10-14', currency: 'USD', rate: 83.25 }, SHOP);
  const sale = { type: 'sale_bill', date: '2026-10-14', currency: 'USD', party: BUYER, by_rate: [{ rate: 0, taxable: 1000 }], source_ref: 'chit:ex1', ref: 'EX-1', source_chit_id: 'c0000000-0000-4000-8000-0000000000e1' };
  const bill = await B.postEntry(db, SHOP, sale);
  assert.ok(bill.ok, JSON.stringify(bill));
  const revalued = () => T.entries.filter((x) => /^fxrev:/.test(x.source_ref || ''));
  const entries = T.entries.length;
  const oct = (rate, date) => ({ entity_id: SHOP, from_ccy: 'USD', to_ccy: 'INR', rate_date: date || '2026-10-31', rate, source: 'manual', rate_id: 100 + T.fxRates.length });
  const setLock = async (status, months) => { for (const p of months) await store.setPeriodStatus(db, SHOP, FY, p, status, SHOP, 'month end'); };
  const unchanged = (what) => { assert.strictEqual(T.entries.length, entries, what + ': an entry was written'); assert.deepStrictEqual(revalued(), [], what + ': a revaluation entry was written'); };
  await B.ensureYear(db, SHOP, FY, B.packOf(s), true); /* the twelve months exist, so a month can be locked */

  await ok('1 November has no USD rate on or before its last day: named in words, nothing posted', async () => {
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 8, SHOP));
    assert.ok(err && /^No USD closing rate for 30 Nov/.test(err.message), err && err.message);
    unchanged('november');
  });

  await ok('2 a rate dated BEFORE the month is not its closing rate: refused in words, nothing posted', async () => {
    T.fxRates.splice(0, T.fxRates.length, oct(84, '2026-09-30'));
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err && /^No USD closing rate for 31 Oct/.test(err.message), err && err.message);
    unchanged('a September rate');
  });

  await ok('3 a stored rate of ZERO and a stored rate below zero are never revalued at: refused, nothing posted (the table forbids both; the engine must too)', async () => {
    for (const bad of [0, -84]) {
      T.fxRates.splice(0, T.fxRates.length, oct(bad));
      const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
      assert.ok(err, 'a revaluation at a rate of ' + bad + ' was posted: ' + JSON.stringify(revalued().map((x) => x.entry_no)));
      assert.ok(/rate/i.test(err.message), err.message);
      unchanged('a rate of ' + bad);
    }
  });

  await ok('4 a rate that is not a number is refused the same way', async () => {
    T.fxRates.splice(0, T.fxRates.length, oct('abc'));
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err, 'a revaluation at a rate of "abc" was posted');
    unchanged('a rate that is not a number');
  });

  T.fxRates.splice(0, T.fxRates.length, oct(84));

  await ok('5 a SOFT-LOCKED month: revalue is refused with the books\' own code (PERIOD_LOCKED), nothing posted', async () => {
    await setLock('soft_locked', [7]);
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err && err.code === 'PERIOD_LOCKED', err && (err.code + ' ' + err.message));
    unchanged('a soft-locked month');
  });

  await ok('6 a HARD-LOCKED month is refused the same way', async () => {
    await setLock('hard_locked', [7]);
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err && err.code === 'PERIOD_LOCKED', err && (err.code + ' ' + err.message));
    unchanged('a hard-locked month');
  });

  await ok('7 a CLOSED year (all twelve months hard-locked): YEAR_CLOSED, nothing posted', async () => {
    await setLock('hard_locked', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err && err.code === 'YEAR_CLOSED', err && (err.code + ' ' + err.message));
    unchanged('a closed year');
    await setLock('open', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  await ok('8 the REVERSAL\'s month locked (October open, November locked): refused with PERIOD_LOCKED; the pair is one transaction, so the caller\'s rollback leaves neither', async () => {
    await setLock('soft_locked', [8]);
    const err = await said(() => FX.revalue(db, SHOP, s, FY, 7, SHOP));
    assert.ok(err && err.code === 'PERIOD_LOCKED', err && (err.code + ' ' + err.message));
    /* the in-memory store has no rollback: the first entry of the pair may stay here, and the real withEntity transaction (routes/books.js POST /fx-revalue) takes it back. Never more than the first. */
    assert.ok(revalued().length <= 1, 'more than the first entry of the pair was written: ' + revalued().length);
    T.entries.splice(entries); /* what the transaction's rollback does */
    await setLock('open', [8]);
    unchanged('after the rollback');
  });

  await ok('9 nothing to revalue (no open foreign balance) is refused in words, and a month the books do not know is refused in words', async () => {
    const none = await said(() => FX.revalue(db, SHOP, s, FY, 4, SHOP));
    assert.ok(none && (/Nothing to revalue/.test(none.message) || /No USD closing rate/.test(none.message)), none && none.message);
    for (const period of [0, 13]) {
      const err = await said(() => FX.revalue(db, SHOP, s, FY, period, SHOP));
      assert.ok(err && /not one the books know|Which month/i.test(err.message), 'period ' + period + ': ' + (err && err.message));
    }
    const year = await said(() => FX.revalue(db, SHOP, s, 'abc', 7, SHOP));
    assert.ok(year && /not one the books know/.test(year.message), year && year.message);
    unchanged('nothing to revalue');
  });

  await ok('10 the control: with an open month and a good rate the same call posts (so the refusals above are the guards, not a broken rig)', async () => {
    const out = await FX.revalue(db, SHOP, s, FY, 7, SHOP);
    assert.ok(out.ok && out.entry_no && out.reversal_no, JSON.stringify(out));
    assert.strictEqual(revalued().length, 2);
  });

  await ok('11 the same month again under the other spelling of the year (2026 for 2026-27) posts nothing new: the balance is already at the closing rate, so it is refused, never doubled', async () => {
    const err = await said(() => FX.revalue(db, SHOP, s, '2026', 7, SHOP));
    assert.ok(err && /Nothing to revalue/.test(err.message), err && err.message);
    assert.strictEqual(revalued().length, 2, 'a second pair of revaluation entries was written');
  });

  console.log('fx-revalue-failure ok · ' + n + ' checks');
})().catch((err) => { console.error('fx-revalue-failure FAILED', err); process.exitCode = 1; });
