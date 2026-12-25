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
  await it('ACC-607: withholding with no wages beside it is asked about, entry by entry; a payment and its reversal, and a reversal of something outside the period, are not', async () => {
    const tax = (entry_id, entry_no, day, dr, cr, reverses) => ({ entry_id, entry_no, day, reverses_entry_id: reverses || null, role: 'payg_withholding_payable', dr_minor: String(dr), cr_minor: String(cr), spent: cr > 0 && !reverses && entry_id !== 'h' });
    const lines = [
      tax('a', 'MJ/000012', '2026-12-12', 0, 20000), /* wages typed on an own ledger: 200.00 withheld, asked about */
      tax('b', 'MJ/000013', '2026-12-15', 20000, 0), /* paid to the tax office: lowers what is owed, and must not hide the 200.00 */
      tax('c', 'MJ/000014', '2026-12-16', 5000, 0), tax('d', 'MJ/000015', '2026-12-17', 0, 5000, 'c'), /* a payment and its reversal */
      tax('e', 'MJ/000016', '2026-12-18', 0, 7000), tax('f', 'MJ/000017', '2026-12-19', 7000, 0, 'e'), /* typed and reversed: nil */
      tax('g', 'MJ/000018', '2026-12-20', 0, 900, 'last-year'), /* reverses an entry that is not in the period */
      tax('h', 'MJ/000019', '2026-12-21', 0, 13557100) /* the tax office's settlement journal: nothing spent, never asked */
    ];
    const rows = [];
    const asks = await payRunRows(handleOf(lines, []), 'e1', { pack: { returns: { payg: PAYG } }, s: { country: 'AU', functional_currency: 'AUD' } }, '2026-10-01', '2026-12-31', rows);
    assert.deepStrictEqual(rows, [], 'no figure moves');
    assert.strictEqual(asks.length, 1, asks.join(' | '));
    assert.ok(asks[0].startsWith('PAYG withholding of A$200.00 on 12 Dec (MJ/000012) has no wages beside it, so W1 and W2 leave it out.'), asks[0]);
  });
  await it('ACC-607: more than five are named five and the rest counted with their sum', async () => {
    const lines = Array.from({ length: 7 }, (_, at) => ({ entry_id: 'n' + at, entry_no: 'MJ/' + at, day: '2026-11-0' + (at + 1), reverses_entry_id: null, role: 'payg_withholding_payable', dr_minor: 0, cr_minor: 1000, spent: true }));
    const asks = await payRunRows(handleOf(lines, []), 'e1', { pack: { returns: { payg: PAYG } }, s: { country: 'AU', functional_currency: 'AUD' } }, '2026-10-01', '2026-12-31', []);
    assert.strictEqual(asks.length, 6);
    assert.ok(asks[5].startsWith('2 more entries') && asks[5].includes('A$20.00') && asks[5].includes(') are left out'), asks[5]);
    const six = await payRunRows(handleOf(lines.slice(0, 6), []), 'e1', { pack: { returns: { payg: PAYG } }, s: { country: 'AU', functional_currency: 'AUD' } }, '2026-10-01', '2026-12-31', []);
    assert.ok(six[5].startsWith('1 more entry with') && six[5].includes('(A$10.00) is left out'), six[5]);
  });
  await it('ACC-607: the way out works: reversed and entered again on the standard wages ledger = W1 1,000.00, W2 200.00 and no question', async () => {
    const tax = (entry_id, dr, cr, reverses, spent) => ({ entry_id, entry_no: entry_id, day: '2026-12-12', reverses_entry_id: reverses, role: 'payg_withholding_payable', dr_minor: dr, cr_minor: cr, spent });
    const ctx = { pack: { returns: { payg: PAYG } }, s: { country: 'AU', functional_currency: 'AUD' } };
    const asked = await payRunRows(handleOf([tax('own', 0, 20000, null, true)], []), 'e1', ctx, '2026-10-01', '2026-12-31', []);
    assert.ok(asked.length === 1 && asked[0].includes('reverse this entry and enter it again on the standard Wages ledger'), asked.join(' | '));
    const wages = { entry_id: 'again', reverses_entry_id: null, role: 'wages', dr_minor: 100000, cr_minor: 0, spent: true };
    const rows = [];
    const after = await payRunRows(handleOf([tax('own', 0, 20000, null, true), tax('undo', 20000, 0, 'own', false), wages, tax('again', 0, 20000, null, true)], []), 'e1', ctx, '2026-10-01', '2026-12-31', rows);
    assert.deepStrictEqual(after, []);
    assert.deepStrictEqual(rows.map((row) => [row.role, row.dr_minor, row.cr_minor]), [['wages', 100000, 0], ['payg_withholding_payable', 0, 20000]], 'W1 1,000.00 and W2 200.00');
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
