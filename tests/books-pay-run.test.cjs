// @guard
'use strict';
/**
 * tests/books-pay-run.test.cjs — the api side of BAS W1 / W2 (REQ-BAS-WAGES-W1-W2, docs PR 327): the pay-run reader and the "Pay run" entry kind.
 * Offline (no database): a fake handle answers the one query, so the test proves WHEN the reader asks, WHAT it asks (a reversal is found by reverses_entry_id, a pay run by event_type),
 * and how its answer becomes tagged rows. The posted figures are proved end to end by the booked-box business run (hand figures: W1 9,700.00, W2 1,710.00).
 */
const assert = require('assert');
const { payRunRows } = require('../lib/books-pay-run');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const PAYG = { tag: 'pay_run', w1_roles: ['wages', 'salary'], w2_roles: ['payg_withholding_payable'] };
const handleOf = (rows, seen) => ({ query: async (sql, args) => { seen.push({ sql, args }); return { rows }; } });

(async () => {
  await it('a pack with no returns.payg (IN, AE, NZ, AU before 1.0.6) is read exactly as before: no query, no rows', async () => {
    const seen = [], rows = [{ role: 'sales' }];
    await payRunRows(handleOf([], seen), 'e1', { pack: { returns: { id: 'GSTR3B' } } }, '2026-10-01', '2026-12-31', rows);
    await payRunRows(handleOf([], seen), 'e1', { pack: {} }, '2026-10-01', '2026-12-31', rows);
    assert.strictEqual(seen.length, 0);
    assert.deepStrictEqual(rows, [{ role: 'sales' }]);
  });
  await it('one trip: the window, the W1 and W2 roles and the pay_run event type; a reversal is read through reverses_entry_id', async () => {
    const seen = [];
    await payRunRows(handleOf([], seen), 'e1', { pack: { returns: { payg: PAYG } } }, '2026-10-01', '2026-12-31', []);
    assert.strictEqual(seen.length, 1);
    assert.deepStrictEqual(seen[0].args, ['e1', '2026-10-01', '2026-12-31', ['wages', 'salary', 'payg_withholding_payable'], 'pay_run']);
    assert.ok(/reverses_entry_id/.test(seen[0].sql) && /event_type = \$5/.test(seen[0].sql));
    assert.ok(!/payg_withholding_payable.*bank/.test(seen[0].sql), 'a remittance is not selected by shape');
  });
  await it('the answer becomes rows tagged for: pay_run with whole minor units', async () => {
    const rows = [];
    await payRunRows(handleOf([{ role: 'wages', dr_minor: '970000', cr_minor: '0' }, { role: 'payg_withholding_payable', dr_minor: '0', cr_minor: '171000' }], []), 'e1', { pack: { returns: { payg: PAYG } } }, '2026-10-01', '2026-12-31', rows);
    assert.deepStrictEqual(rows.map((r) => [r.role, r.for, r.dr_minor, r.cr_minor]), [['wages', 'pay_run', 970000, 0], ['payg_withholding_payable', 'pay_run', 0, 171000]]);
  });
  await it('the Pay run kind is offered only where the pack has the PAYG withholding ledger', async () => {
    const manual = require('../lib/books-manual');
    const books = require('../lib/books');
    const AU = require('../lib/reg-au');
    const has = (pack) => manual.catalogue({ country: pack.id, currency: pack.currency }).events.some((e) => e.kind === 'pay_run');
    const orig = books.packOf;
    try {
      books.packOf = () => AU;
      assert.strictEqual(has(AU), true);
      books.packOf = () => Object.assign({}, AU, { id: 'IN', ledgers: AU.ledgers.filter((l) => l.role !== 'payg_withholding_payable') });
      assert.strictEqual(manual.catalogue({}).events.some((e) => e.kind === 'pay_run'), false);
    } finally { books.packOf = orig; }
  });
  await it('the entry builder refuses the tax withheld above the gross pay in words, posts nothing, and a pack with no returns.payg fails closed: never queried, never a row', async () => {
    const { build } = require('../lib/books-pay-run');
    const helpers = { ownerEvent: (x, event) => event, narr: () => 'n', sourceRef: () => 'r' };
    await assert.rejects(() => build({ cur: 'AUD', s: {} }, { gross_minor: 1000, withheld_minor: 2000 }, helpers), /cannot be more than the gross/);
    const ok = await build({ cur: 'AUD', s: {} }, { gross_minor: 400000, withheld_minor: 80000, date: '2026-11-13' }, helpers);
    assert.strictEqual(ok.ev.type, 'pay_run');
    assert.strictEqual(ok.ev.gross, 4000);
    assert.strictEqual(ok.ev.withheld, 800);
    const seen = [], rows = [];
    await payRunRows(handleOf([{ role: 'wages', dr_minor: '1', cr_minor: '0' }], seen), 'e1', { pack: { returns: {} } }, '2026-10-01', '2026-12-31', rows);
    assert.strictEqual(seen.length, 0);
    assert.strictEqual(rows.length, 0);
  });
  console.log('\n' + pass + ' passed');
})();
