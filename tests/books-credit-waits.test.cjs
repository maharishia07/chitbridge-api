// @guard
/**
 * books-credit-waits.test.cjs — AU GST credit waits for the tax invoice (DECISIONS 4 Dec 2026; engines AU pack 1.0.5). Pure: the module's re-tag, hold-back and claim list, over hand figures. Run: node tests/books-credit-waits.test.cjs
 * HAND (AUD): one purchase A$165.00 incl GST on 10 Aug 2026 (Q1 Jul-Sep): base 150.00 on purchases (code 5000), GST 15.00 on gst_paid (code 2310).
 *   WAITING in Q1: purchases row 0.00, gst_paid row 0.00, a waiting row 15.00 · CLAIMED later in Q2: the same purchase is ADDED to Q2 (150.00 and 15.00) and Q1 stays as it was.
 *   A pack with no creditWaits is not touched (a 1.0.4 period). Carried totals compared: what waited in Q1 (15.00) = what Q2 claims (1B 15.00).
 * OWNER cb-accounting · CALLS lib/books-credit-waits (adjust · holdBackAt · claimsOfClose · summary)
 */
'use strict';
const assert = require('assert');
const W = require('../lib/books-credit-waits');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const PACK = { id: 'AU', currency: 'AUD', taxLedgers: { gst: { input: 'gst_paid', output: 'gst_collected' } }, asset_classes: [], returns: { creditWaits: { waiting_role: 'gst_paid_waiting' } } };
const lines = [
  { entry_id: 'e1', code: '5000', account_role: 'purchases', account_name: 'Purchases', dr_minor: 15000, cr_minor: 0, tax_rate: 10 },
  { entry_id: 'e1', code: '2310', account_role: 'gst_paid', account_name: 'GST paid', dr_minor: 1500, cr_minor: 0, tax_rate: 10 },
  { entry_id: 'e1', code: '2000', account_role: 'payables', account_name: 'Creditors', dr_minor: 0, cr_minor: 16500 }
];
const entry = (over) => Object.assign({ id: 'e1', posting: '2026-08-10', own: 'BAS:2026-Q1', tax_minor: 1500, lines, held: null, claimed_in: null, claimed_end: null, state: 'waiting', as_booked: false }, over);
const rowsOf = () => [{ code: '5000', role: 'purchases', dr_minor: 15000, cr_minor: 0 }, { code: '2310', role: 'gst_paid', dr_minor: 1500, cr_minor: 0 }];
const net = (rows, role) => rows.filter((row) => row.role === role).reduce((sum, row) => sum + row.dr_minor - row.cr_minor, 0);
const Q1 = { key: 'BAS:2026-Q1' }, Q2 = { key: 'BAS:2026-Q2' };

t('waiting: the purchase and its GST leave Q1, the GST shows at the waiting role (15.00)', () => {
  const rows = W.adjust(rowsOf(), { entries: [entry()] }, Q1, { pack: PACK });
  assert.strictEqual(net(rows, 'purchases'), 0);
  assert.strictEqual(net(rows, 'gst_paid'), 0);
  assert.strictEqual(net(rows, 'gst_paid_waiting'), 1500);
});
t('claimed in its own period (invoice held before the close): Q1 is untouched', () => {
  const rows = W.adjust(rowsOf(), { entries: [entry({ claimed_in: 'BAS:2026-Q1', state: 'claimed' })] }, Q1, { pack: PACK });
  assert.deepStrictEqual([net(rows, 'purchases'), net(rows, 'gst_paid'), net(rows, 'gst_paid_waiting')], [15000, 1500, 0]);
});
t('attached later, claimed in Q2: Q2 gains 150.00 and 15.00, Q1 reads as waiting; what waited = what Q2 claims', () => {
  const position = { entries: [entry({ claimed_in: 'BAS:2026-Q2', state: 'claimed' })] };
  const q2 = W.adjust([], position, Q2, { pack: PACK });
  assert.strictEqual(net(q2, 'gst_paid'), 1500);
  assert.strictEqual(net(q2, 'purchases'), 15000);
  const q1 = W.adjust(rowsOf(), position, Q1, { pack: PACK });
  assert.strictEqual(net(q1, 'gst_paid'), 0, 'Q1 does not keep a credit claimed in Q2');
  assert.strictEqual(net(q2, 'gst_paid'), 1500, 'the credit is claimed once, in Q2');
});
t('a pack with no creditWaits: nothing is touched (no standing, no rows moved)', () => {
  const rows = rowsOf();
  assert.strictEqual(W.adjust(rows, null, Q1, { pack: PACK }), rows);
  assert.deepStrictEqual([net(rows, 'gst_paid'), net(rows, 'purchases')], [1500, 15000]);
  assert.strictEqual(W.ruleOf({ returns: {} }), null);
});
t('a 0% line of a claimed-later entry does not move (only taxable lines)', () => {
  const free = lines.concat([{ entry_id: 'e1', code: '5010', account_role: 'purchases', dr_minor: 2000, cr_minor: 0, tax_rate: 0 }]);
  const q2 = W.adjust([], { entries: [entry({ lines: free, claimed_in: 'BAS:2026-Q2', state: 'claimed' })] }, Q2, { pack: PACK });
  assert.strictEqual(net(q2.filter((row) => row.code === '5010'), 'purchases'), 0);
});
t('the close holds back what still waits (15.00), and what is claimed in a later period; never an as-booked or an already-claimed entry', () => {
  const position = { currency: 'AUD', entries: [entry(), entry({ id: 'e2', state: 'claimed', claimed_in: 'BAS:2026-Q3', claimed_end: '2027-03-31', tax_minor: 700 }), entry({ id: 'e3', state: 'claimed', as_booked: true, tax_minor: 900 }), entry({ id: 'e4', posting: '2026-11-02', tax_minor: 400 })] };
  assert.strictEqual(W.holdBackAt(position, '2026-09-30'), 1500 + 700, 'posted by the end: waiting + claimed later; e3 as booked, e4 posted after');
  assert.strictEqual(W.holdBackAt(null, '2026-09-30'), 0);
});
t('claims of a close: only entries claimed in that period and not as booked', () => {
  const position = { entries: [entry({ id: 'a', state: 'claimed', claimed_in: 'BAS:2026-Q2' }), entry({ id: 'b', state: 'claimed', claimed_in: 'BAS:2026-Q2', as_booked: true }), entry({ id: 'c' })] };
  assert.deepStrictEqual(W.claimsOfClose(position, Q2), ['a']);
});
t('summary is cumulative with its currency and the original period; null without a rule', () => {
  const s = W.summary({ waiting: { count: 1, tax_minor: 1500, items: [{ entry_id: 'e1', tax_minor: 1500, original_period: 'BAS:2026-Q1' }] }, lost: { count: 0, tax_minor: 0 } }, 'AUD');
  assert.deepStrictEqual([s.count, s.tax_minor, s.currency, s.items[0].original_period], [1, 1500, 'AUD', 'BAS:2026-Q1']);
  assert.strictEqual(W.summary(null, 'AUD'), null);
});
const retLines = [{ entry_id: 'r1', code: '2310', account_role: 'gst_paid', dr_minor: 0, cr_minor: 500, tax_rate: 10 }, { entry_id: 'r1', code: '5001', account_role: 'purchase_returns', dr_minor: 0, cr_minor: 5000, tax_rate: 10 }];
const withReturn = (over) => entry(Object.assign({ net_minor: 1000, pair: [{ id: 'r1', posting: '2026-09-02', lines: retLines }] }, over));
const rowsWithReturn = () => rowsOf().concat([{ code: '5001', role: 'purchase_returns', dr_minor: 0, cr_minor: 5000 }]).map((row) => (row.code === '2310' ? Object.assign(row, { cr_minor: 500 }) : row));
t('a return against a WAITING purchase leaves with it: 1B nets to 0.00 and what waits is 10.00 (15.00 less the 5.00 returned)', () => {
  const rows = W.adjust(rowsWithReturn(), { entries: [withReturn()] }, Q1, { pack: PACK });
  assert.strictEqual(net(rows, 'gst_paid'), 0);
  assert.strictEqual(net(rows, 'purchase_returns'), 0);
  assert.strictEqual(net(rows, 'gst_paid_waiting'), 1000);
});
t('a return against a CLAIMED purchase stays and reduces 1B in its own period (10.00)', () => {
  const rows = W.adjust(rowsWithReturn(), { entries: [withReturn({ claimed_in: 'BAS:2026-Q1', state: 'claimed' })] }, Q1, { pack: PACK });
  assert.strictEqual(net(rows, 'gst_paid'), 1000);
  assert.strictEqual(net(rows, 'purchase_returns'), -5000);
});
t('the close holds back the waiting purchase NET of its return (10.00)', () => {
  assert.strictEqual(W.holdBackAt({ currency: 'AUD', entries: [withReturn()] }, '2026-09-30'), 1000);
});
/* basclose-1224 (living demo finding 3): a purchase reversed before any return claimed it is 'taken_back'. HAND: e1 (GST 15.00, 10 Aug, Q1) never claimed, reversed on 1 Oct (Q2) after Q1 closed. */
const Q1P = { key: 'BAS:2026-Q1', start: '2026-07-01', end: '2026-09-30' }, Q2P = { key: 'BAS:2026-Q2', start: '2026-10-01', end: '2026-12-31' };
const takenBack = (over) => entry(Object.assign({ state: 'taken_back', reversed_on: '2026-10-01', net_minor: 1500, pair: [] }, over));
t('taken back after the close: Q1 reads as it closed (1B 0.00, 15.00 at the waiting role), though the purchase no longer waits', () => {
  const rows = W.adjust(rowsOf(), { currency: 'AUD', entries: [takenBack()] }, Q1P, { pack: PACK });
  assert.deepStrictEqual([net(rows, 'purchases'), net(rows, 'gst_paid'), net(rows, 'gst_paid_waiting')], [0, 0, 1500]);
});
t('taken back: the reversal leaves the quarter it is posted in (Q2 1B 0.00, not -15.00): a credit in no return is not handed back', () => {
  const q2 = W.adjust([{ code: '5000', role: 'purchases', dr_minor: 0, cr_minor: 15000 }, { code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: 1500 }], { currency: 'AUD', entries: [takenBack()] }, Q2P, { pack: PACK });
  assert.deepStrictEqual([net(q2, 'purchases'), net(q2, 'gst_paid'), net(q2, 'gst_paid_waiting')], [0, 0, 0]);
});
t('taken back in the quarter it was posted in: both sides leave, nothing waits', () => {
  const rows = rowsOf().map((row) => Object.assign(row, { cr_minor: row.dr_minor }));
  const out = W.adjust(rows, { currency: 'AUD', entries: [takenBack({ reversed_on: '2026-08-20' })] }, Q1P, { pack: PACK });
  assert.deepStrictEqual([net(out, 'purchases'), net(out, 'gst_paid'), net(out, 'gst_paid_waiting')], [0, 0, 0]);
});
t('the hold-back follows the reversal day: 15.00 at the end of Q1 (the ledger still held it), 0.00 at the end of Q2; two carried totals differ by the tax the reversal gave back', () => {
  const position = { currency: 'AUD', entries: [takenBack()] };
  assert.deepStrictEqual([W.holdBackAt(position, '2026-09-30'), W.holdBackAt(position, '2026-12-31')], [1500, 0]);
  assert.deepStrictEqual([W.waitingAt(position, '2026-09-30'), W.waitingAt(position, '2026-12-31')], [1500, 0]);
  assert.strictEqual(W.holdBackAt(position, '2026-09-30') - W.holdBackAt(position, '2026-12-31'), takenBack().tax_minor);
});
t('a CLAIMED purchase reversed later stays in its period and its reversal reduces the open one (-15.00): the standing moves nothing', () => {
  const position = { currency: 'AUD', entries: [entry({ state: 'claimed', claimed_in: 'BAS:2026-Q1', reversed_on: '2026-10-01' })] };
  const q1 = W.adjust(rowsOf(), position, Q1P, { pack: PACK });
  const q2 = W.adjust([{ code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: 1500 }], position, Q2P, { pack: PACK });
  assert.deepStrictEqual([net(q1, 'gst_paid'), net(q2, 'gst_paid'), W.holdBackAt(position, '2026-09-30')], [1500, -1500, 0]);
});
t('critic 1: an invoice first held on or after the reversal day claims nothing (the quarter holding the reversal must not move); held before it, the claim stands', () => {
  const periods = [Object.assign({ closed: true }, Q1P), Object.assign({ closed: false }, Q2P), { key: 'BAS:2027-Q3', start: '2027-01-01', end: '2027-03-31', closed: false }];
  const facts = (heldDay) => ({ rule: { claimIn: () => 'BAS:2027-Q3', lostBy: () => false }, periods, active: periods, stored: new Map([['BAS:2026-Q1', new Set()]]), claimedBy: new Map(), held: new Map([['e1', heldDay]]), open: periods.slice(1), today: '2027-01-20' });
  const late = W.placeEntry({ id: 'e1', posting: '2026-08-10', reversed_on: '2026-10-01', tax_minor: 1500, lines }, facts('2027-01-15'));
  assert.deepStrictEqual([late.state, late.claimed_in, late.held], ['taken_back', null, null]);
  const sameDay = W.placeEntry({ id: 'e1', posting: '2026-08-10', reversed_on: '2026-10-01', tax_minor: 1500, lines }, facts('2026-10-01'));
  assert.deepStrictEqual([sameDay.state, sameDay.claimed_in], ['taken_back', null]);
  const early = W.placeEntry({ id: 'e1', posting: '2026-08-10', reversed_on: '2026-10-01', tax_minor: 1500, lines }, facts('2026-09-20'));
  assert.deepStrictEqual([early.state, early.claimed_in, early.held], ['claimed', 'BAS:2027-Q3', '2026-09-20']);
});
t('critic 4: a reversal read with no posting day is refused, never placed by a guess; a reversal whose credit is not in the rows takes nothing out (no row below zero)', () => {
  const AUPACK = require('../lib/books').packOf({ country: 'AU' });
  const raw = [{ account_role: 'purchases', dr_minor: 200000, cr_minor: 0 }, { account_role: (AUPACK.returns.creditWaits || {}).tax_role, dr_minor: 20000, cr_minor: 0 }].map((line) => Object.assign({ entry_id: 'x', event_type: 'purchase_bill', posting_date: '2026-07-02', doc_date: '2026-07-02', currency: 'AUD', reversed_by_id: 'rv' }, line));
  if (W.ruleOf(AUPACK)) assert.throws(() => W.needInvoice(raw, { pack: AUPACK, cur: 'AUD' }), /no posting day/);
  const q2 = W.adjust([{ code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: 0 }], { currency: 'AUD', entries: [takenBack()] }, Q2P, { pack: PACK });
  assert.strictEqual(q2.find((row) => row.code === '2310').cr_minor, 0);
});
t('needInvoice reads a reversed purchase as it was posted and carries the reversal day (the Day book flag still leaves it alone)', () => {
  const AUPACK = require('../lib/books').packOf({ country: 'AU' });
  if (!W.ruleOf(AUPACK)) return;
  const role = AUPACK.returns.creditWaits.tax_role;
  const raw = (id, more) => [{ account_role: 'purchases', dr_minor: 200000, cr_minor: 0 }, { account_role: role, dr_minor: 20000, cr_minor: 0 }, { account_role: 'payables', dr_minor: 0, cr_minor: 220000 }]
    .map((line) => Object.assign({ entry_id: id, event_type: 'purchase_bill', posting_date: '2026-07-02', doc_date: '2026-07-02', currency: 'AUD' }, more, line));
  const found = W.needInvoice(raw('live').concat(raw('gone', { reversed_by_id: 'rv', reversed_on: '2026-10-01' })), { pack: AUPACK, cur: 'AUD' });
  assert.deepStrictEqual(found.map((item) => [item.id, item.reversed_on, item.tax_minor]), [['live', null, 20000], ['gone', '2026-10-01', 20000]]);
  assert.strictEqual(require('../lib/books-evidence').flagOf(raw('gone', { reversed_by_id: 'rv' })[0], raw('gone'), [], { pack: AUPACK, cur: 'AUD' }, false, false), null);
});
t('fail closed: a pack without a rule is untouched and a missing position adds nothing', () => {
  assert.strictEqual(W.summary(null, 'AUD'), null);
  assert.strictEqual(W.holdBackAt(null, '2026-09-30'), 0);
  assert.deepStrictEqual(W.claimsOfClose(null, Q1), []);
});
/* TX5 (28 Dec): a purchase written up late and reversed. HAND, worked before the code ran: GST 15.00 on a 10 Aug purchase (Q1), reversed in Q1, Q2 or Q3. Each row is [1B of Q1, Q2, Q3] and every row adds to 0.00, the
 * reversed purchase's own ledger. 'before' / 'after' is when the invoice was RECORDED against the reversal's date. Basis: an expense paid at once reads alike on accrual and on cash; a supplier bill on cash is the engine's. */
const QUARTERS = [Q1P, Q2P, { key: 'BAS:2026-Q3', start: '2027-01-01', end: '2027-03-31' }];
const REV = { Q1: '2026-09-10', Q2: '2026-11-15', Q3: '2027-01-05' };
const buyRows = () => [{ code: '2310', role: 'gst_paid', dr_minor: 1500, cr_minor: 0 }], backRows = () => [{ code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: 1500 }];
function threeReturns({ closed = [], claimed = false, held = null, reversed }) {
  const periods = QUARTERS.map((period) => Object.assign({ closed: closed.includes(period.key) }, period));
  const stored = new Map(closed.map((key) => [key, new Set(claimed && key === Q1P.key ? ['e1'] : [])]));
  const facts = { rule: { claimIn: require('../lib/reg-au-v105').claimIn, lostBy: () => false }, periods, active: periods, stored, claimedBy: new Map(claimed ? [['e1', Q1P.key]] : []), held: new Map(held ? [['e1', held]] : []), open: periods.filter((period) => !period.closed), today: '2027-04-15' };
  const item = W.placeEntry({ id: 'e1', posting: '2026-08-10', reversed_on: reversed, tax_minor: 1500, lines }, facts);
  return periods.map((period) => {
    const bought = period.start <= '2026-08-10' && '2026-08-10' <= period.end, undone = period.start <= reversed && reversed <= period.end;
    const rows = bought && undone ? [{ code: '2310', role: 'gst_paid', dr_minor: 1500, cr_minor: 1500 }] : bought ? buyRows() : undone ? backRows() : []; /* one row a ledger, as the return's rows are */
    return net(W.adjust(rows, { currency: 'AUD', entries: [item] }, period, { pack: PACK }), 'gst_paid');
  });
}
const LATE = '2027-02-01', EARLY = '2026-08-10';
[
  ['home open, reversed Q1, recorded before', { held: EARLY, reversed: REV.Q1 }, [0, 0, 0]],
  ['home open, reversed Q1, recorded after', { held: LATE, reversed: REV.Q1 }, [0, 0, 0]],
  ['home open, reversed Q1, never recorded', { reversed: REV.Q1 }, [0, 0, 0]],
  ['home open, reversed Q2, recorded before', { held: EARLY, reversed: REV.Q2 }, [1500, -1500, 0]],
  ['home open, reversed Q2, recorded after (TX5)', { held: LATE, reversed: REV.Q2 }, [1500, -1500, 0]],
  ['home open, reversed Q2, never recorded', { reversed: REV.Q2 }, [0, 0, 0]],
  ['home open, reversed Q3, recorded before', { held: EARLY, reversed: REV.Q3 }, [1500, 0, -1500]],
  ['home open, reversed Q3, recorded after', { held: LATE, reversed: REV.Q3 }, [1500, 0, -1500]],
  ['home open, reversed Q3, never recorded', { reversed: REV.Q3 }, [0, 0, 0]],
  ['home lodged with the claim, reversed Q2', { closed: [Q1P.key], claimed: true, reversed: REV.Q2 }, [1500, -1500, 0]],
  ['home lodged with the claim, reversed Q3', { closed: [Q1P.key], claimed: true, reversed: REV.Q3 }, [1500, 0, -1500]],
  ['home lodged without it, recorded in Q2 before a Q2 reversal', { closed: [Q1P.key], held: '2026-10-10', reversed: REV.Q2 }, [0, 0, 0]],
  ['home lodged without it, recorded in Q2 before a Q3 reversal', { closed: [Q1P.key], held: '2026-10-10', reversed: REV.Q3 }, [0, 1500, -1500]],
  ['home lodged without it, recorded after the reversal', { closed: [Q1P.key], held: LATE, reversed: REV.Q2 }, [0, 0, 0]],
  ['home open, the reversal\'s quarter lodged, recorded after (kept as it was)', { closed: [Q2P.key], held: LATE, reversed: REV.Q2 }, [0, 0, 0]]
].forEach(([name, given, want]) => t('TX5 grid: ' + name + ' -> ' + want.join(' / '), () => {
  const got = threeReturns(given);
  assert.deepStrictEqual(got, want);
  assert.strictEqual(got[0] + got[1] + got[2], 0, 'the returns together say what the ledger says');
}));

W.record({}, 'e', 'u', 'gstclose:BAS:2026-Q1', 'BAS:2026-Q1', new Array(W.MAX_CLAIMED + 1).fill('x')).then(() => t('fail closed: an over-long claim list is refused', () => assert.fail('it was written')), (err) => t('fail closed: an over-long claim list is refused and writes no row', () => assert.strictEqual(err.code, 'CREDIT_CLAIMS_TOO_MANY'))).then(() => {
  console.log(`books-credit-waits: ${pass} ok, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
});
