'use strict';
// @guard
/**
 * tests/books-au-release-a.test.cjs - AU release A (15 Dec 2026): the three small readers, each rule alone, each refusal path, and the fail-closed sweep. Hand figures (AUD, minor units):
 *   overpay: owed 8900 - 8900 passes, 8901 refuses with "You owe A$89.00. This is A$0.01 more."; owed 0 refuses 1 with "A$0.00"; two heads are each named; credit refuses in words; a pack that says nothing reads allow.
 *   close in order: open October (cumulative owed 10000) and November (20000): the list is [OCT 10000, NOV 10000] and the preview posts NOTHING; the confirm closes both, oldest first; a retry finds nothing earlier and closes only the asked period;
 *     a refusal in the second close rolls the first back (fail closed).
 *   closed state: a period closed by its set-off with 10000 paid on 2026-11-05 and 0 left reads exactly that; an open period reads null; unreadable payments read null amounts, never a guess.
 * Mutation: make the preview commit and 'the preview posts nothing' FAILS; refuse at >= instead of > and 'exactly what is owed passes' FAILS; drop the oldest-first order and the list test FAILS.
 * CARD 14-accounting/README
 */
const assert = require('assert');
const Overpay = require('../lib/books-overpay');
const Order = require('../lib/books-close-order');
const Closed = require('../lib/books-closed-state');
let pass = 0;
const refusal = async (fn) => { try { await fn(); } catch (e) { return e; } throw new Error('the close did not refuse'); }; /* a close that asks for a confirm is a coded refusal (409 BOOKS_CLOSE_ORDER / BOOKS_CLOSE_CHANGED), never a 200 answer */
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const refuse = (reason, code) => Object.assign(new Error(reason), { code, refused: true });
const shop = { country: 'AU', currency: 'AUD' };
const thrown = (fn) => { try { fn(); } catch (e) { return e; } return null; };

(async () => {
  const row = (from, to, value) => ({ key: 'returns.overpay', from, to, value, level: 'refuse', source: 'policy', verified_on: null });
  await it('overpayOf reads the dated row that holds on the payment day: the day before from, on from, on to, the day after', () => {
    const pack = { returns: { overpay: [row('2026-12-15', '2027-06-30', 'refuse')] } };
    assert.throws(() => Overpay.overpayOf(pack, '2026-12-14', refuse), (e) => e.code === 'BOOKS_RULE_MISSING' && /2026-12-14/.test(e.message));
    assert.strictEqual(Overpay.overpayOf(pack, '2026-12-15', refuse), 'refuse');
    assert.strictEqual(Overpay.overpayOf(pack, '2027-06-30', refuse), 'refuse');
    assert.throws(() => Overpay.overpayOf(pack, '2027-07-01', refuse), (e) => e.code === 'BOOKS_RULE_MISSING');
  });
  await it('an open start and end holds on every day; the later row wins the day it starts (no gap, no overlap is the pack test)', () => {
    const pack = { returns: { overpay: [row(null, '2026-12-31', 'allow'), row('2027-01-01', null, 'credit')] } };
    assert.strictEqual(Overpay.overpayOf(pack, '2020-01-01', refuse), 'allow');
    assert.strictEqual(Overpay.overpayOf(pack, '2026-12-31', refuse), 'allow');
    assert.strictEqual(Overpay.overpayOf(pack, '2027-01-01', refuse), 'credit');
  });
  await it('a pack with no list reads allow; an unknown value reads allow (never refuse by accident)', () => {
    assert.strictEqual(Overpay.overpayOf({ returns: {} }, '2026-12-15', refuse), 'allow');
    assert.strictEqual(Overpay.overpayOf(null, '2026-12-15', refuse), 'allow');
    assert.strictEqual(Overpay.overpayOf({ returns: { overpay: [row(null, null, 'maybe')] } }, '2026-12-15', refuse), 'allow');
  });
  await it('exactly what is owed passes; one cent more is refused in words', () => {
    const owed = { heads: { gst_minor: 8900 } };
    assert.strictEqual(thrown(() => Overpay.checkAgainstOwed('refuse', owed, { minor: { gst: 8900 }, rcmMinor: {} }, 'AUD', refuse)), null);
    const over = thrown(() => Overpay.checkAgainstOwed('refuse', owed, { minor: { gst: 8901 }, rcmMinor: {} }, 'AUD', refuse));
    assert.ok(over && over.message === 'You owe A$89.00. This is A$0.01 more.', over && over.message);
    assert.strictEqual(over.code, 'BOOKS_PAYMENT_OVER');
  });
  await it('owed nothing: one cent is refused and the words say A$0.00', () => {
    const over = thrown(() => Overpay.checkAgainstOwed('refuse', { heads: { gst_minor: 0 } }, { minor: { gst: 1 }, rcmMinor: {} }, 'AUD', refuse));
    assert.ok(over && over.message === 'You owe A$0.00. This is A$0.01 more.', over && over.message);
  });
  await it('a head the owed figure does not name owes nothing (never a guess in the payer favour)', () => {
    const over = thrown(() => Overpay.checkAgainstOwed('refuse', { heads: {} }, { minor: { gst: 5 }, rcmMinor: {} }, 'AUD', refuse));
    assert.ok(over && /You owe A\$0\.00\. This is A\$0\.05 more\./.test(over.message), over && over.message);
  });
  await it('two heads over are each named; reverse charge is read by its own map', () => {
    const over = thrown(() => Overpay.checkAgainstOwed('refuse', { heads: { cgst_minor: 100, sgst_minor: 100 }, rcm: { cgst: 50 } }, { minor: { cgst: 150, sgst: 150 }, rcmMinor: { cgst: 60 } }, 'AUD', refuse));
    assert.ok(over && /CGST: You owe/.test(over.message) && /SGST: You owe/.test(over.message), over && over.message);
  });
  await it('credit is a legal value that refuses in words until the credit has a home', () => {
    const over = thrown(() => Overpay.checkAgainstOwed('credit', { heads: { gst_minor: 100 } }, { minor: { gst: 100 }, rcmMinor: {} }, 'AUD', refuse));
    assert.ok(over && /not available yet/.test(over.message) && over.code === 'BOOKS_PAYMENT_OVER', over && over.message);
  });

  /** a fake of the transaction and the closes: a close appends its key to `state.closed`; a thrown error restores the snapshot (what a rolled-back transaction does) */
  const rig = (earlierKeys, failOn) => {
    const state = { closed: [] }, cumulative = { '2026-10': 10000, '2026-11': 20000, '2026-09': 5000 };
    const deps = {
      earlier: async () => earlierKeys.map((key) => ({ period: key })),
      closeSpan: (s, body) => ({ period: { period: body.period }, label: body.period, start: body.period + '-01', end: body.period + '-28' }),
      closeOne: async (handle, entity, s, span) => {
        if (failOn === span.period.period) throw refuse('refused: ' + span.period.period, 'X');
        state.closed.push(span.period.period);
        return { owed_before_payments_total_minor: cumulative[span.period.period], still_to_pay_total_minor: cumulative[span.period.period], entry_no: 'E-' + span.period.period };
      },
      withEntity: async (e, fn) => { const snap = state.closed.slice(); try { return await fn({}); } catch (x) { state.closed = snap; throw x; } },
      ledgerOwedOn: async () => ({ payable_minor: 0 }),
      raiseUnreadClose: async () => {}
    };
    return { state, deps };
  };
  const target = { period: { period: '2026-11' }, label: '2026-11', start: '2026-11-01', end: '2026-11-30' };
  const orderRow = (from, to, value) => ({ key: 'returns.closeInOrder', from, to, value, level: 'override', source: 'policy', verified_on: null });
  await it('inOrder is true only where a dated row holds on the period start and says true', () => {
    assert.strictEqual(Order.inOrder({ returns: { closeInOrder: [orderRow(null, null, true)] } }, '2026-10-01'), true);
    assert.strictEqual(Order.inOrder({ returns: { closeInOrder: [orderRow('2026-11-01', null, true)] } }, '2026-10-01'), false);
    assert.strictEqual(Order.inOrder({ returns: { closeInOrder: [orderRow(null, null, 'yes')] } }, '2026-10-01'), false);
    assert.strictEqual(Order.inOrder({ returns: {} }, '2026-10-01'), false);
    assert.strictEqual(Order.inOrder(null, '2026-10-01'), false);
  });
  await it('nothing earlier open: the one close, no list', async () => {
    const { state, deps } = rig([]);
    const out = await Order.closeInOrder(deps, 'e', shop, { period: '2026-11' }, 'by', target);
    assert.strictEqual(out.needs_confirm, undefined);
    assert.deepStrictEqual(state.closed, ['2026-11']);
  });
  await it('earlier open, not confirmed: the list [OCT 10000, NOV 10000] oldest first and NOTHING posted', async () => {
    const { state, deps } = rig(['2026-10']);
    const out = await refusal(() => Order.closeInOrder(deps, 'e', shop, { period: '2026-11' }, 'by', target));
    assert.strictEqual(out.code, 'BOOKS_CLOSE_ORDER');
    assert.deepStrictEqual(out.periods.map((p) => [p.period, p.amount_minor]), [['2026-10', 10000], ['2026-11', 10000]]);
    assert.deepStrictEqual(state.closed, [], 'the preview posted');
  });
  await it('a confirm for ANOTHER period is not a confirm (the list is asked again)', async () => {
    const { state, deps } = rig(['2026-10']);
    const out = await refusal(() => Order.closeInOrder(deps, 'e', shop, { period: '2026-11', sweep: true, through: '2026-12' }, 'by', target));
    assert.strictEqual(out.code, 'BOOKS_CLOSE_ORDER');
    assert.deepStrictEqual(state.closed, []);
  });
  await it('confirmed: both close oldest first, each with its own amount and its own entry', async () => {
    const { state, deps } = rig(['2026-10']);
    const out = await Order.closeInOrder(deps, 'e', shop, { period: '2026-11', sweep: true, through: '2026-11', previewed: [{ period: '2026-10', amount_minor: 10000 }, { period: '2026-11', amount_minor: 10000 }] }, 'by', target);
    assert.deepStrictEqual(state.closed, ['2026-10', '2026-11']);
    assert.deepStrictEqual(out.closed.map((c) => [c.period, c.amount_minor, c.entry_no]), [['2026-10', 10000, 'E-2026-10'], ['2026-11', 10000, 'E-2026-11']]);
  });
  await it('fail closed: a refusal in the second close rolls the first back', async () => {
    const { state, deps } = rig(['2026-10'], '2026-11');
    let caught = null;
    try { await Order.closeInOrder(deps, 'e', shop, { period: '2026-11', sweep: true, through: '2026-11', previewed: [{ period: '2026-10', amount_minor: 10000 }, { period: '2026-11', amount_minor: 10000 }] }, 'by', target); } catch (e) { caught = e; }
    assert.ok(caught && /refused: 2026-11/.test(caught.message));
    assert.deepStrictEqual(state.closed, [], 'October stayed closed');
  });
  await it('a retry of the same confirm finds nothing earlier and posts nothing more than the asked period', async () => {
    const { state, deps } = rig([]);
    state.closed.push('2026-10');
    await Order.closeInOrder(deps, 'e', shop, { period: '2026-11', sweep: true, through: '2026-11' }, 'by', target);
    assert.deepStrictEqual(state.closed, ['2026-10', '2026-11']);
  });

  const closedDeps = (named, still) => ({ closeSpan: () => ({ key: 'BAS:2026-10' }), namedPayments: async () => named, gstStillOwed: async () => still, today: () => '2026-12-25' });
  const noRecords = { query: async () => ({ rows: [] }) }; /* the store holds no close record to read back */
  await it('closed state: closed by set-off, 10000 paid on 2026-11-05, nothing left', async () => {
    const out = await Closed.closedStateOf(closedDeps({ ok: true, output: { gst: 10000 }, rcm: {}, lastDate: '2026-11-05' }, { still_minor: 0 }), noRecords,'e', shop, {}, { state: 'set_off', period: '2026-10', start: '2026-10-01' });
    assert.deepStrictEqual(out, { closed: true, paid_minor: 10000, paid_on: '2026-11-05', still_to_pay_minor: 0 });
  });
  await it('closed state: an open period or one locked with its months reads null', async () => {
    assert.strictEqual(await Closed.closedStateOf(closedDeps({}, null), {}, 'e', shop, {}, { state: 'open', period: '2026-10', start: '2026-10-01' }), null);
    assert.strictEqual(await Closed.closedStateOf(closedDeps({}, null), {}, 'e', shop, {}, { state: 'months_locked', period: '2026-10', start: '2026-10-01' }), null);
    assert.strictEqual(await Closed.closedStateOf(closedDeps({}, null), {}, 'e', shop, {}, null), null);
  });
  await it('closed state: payments that cannot be read give null amounts, never 0', async () => {
    const out = await Closed.closedStateOf(closedDeps({ ok: false, note: 'x' }, null), noRecords,'e', shop, {}, { state: 'set_off', period: '2026-10', start: '2026-10-01' });
    assert.deepStrictEqual(out, { closed: true, paid_minor: null, paid_on: null, still_to_pay_minor: null });
  });
  console.log(pass + ' passed');
})();
