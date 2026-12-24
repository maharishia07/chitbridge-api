// @guard
/**
 * books-cash-credit-wait.test.cjs — ACC-CASH-WAIT-1 (14 Dec 2026): on the CASH basis a purchase over A$82.50 with no tax invoice held waits for it, as on accrual (GST Act 1999 s.29-10(3), quoted in lib/reg-au-v105.js CREDIT_WAITS).
 * Pure: books-credit-waits.applyToCash (what the cash documents are told), adjust and holdBackAt (what is left to the non-document entries), and the AU engine's own cash reading over the told documents. Run: node tests/books-cash-credit-wait.test.cjs
 * HAND (AUD, written before the run): bill d1 A$99.00 (taxable 90.00, GST 9.00) dated 10 Oct 2026, paid in full on 15 Oct, no tax invoice.
 *   waiting: told 'credit_wait' -> the engine counts no row for October (and lists it); the same bill unpaid is NOT told (an unpaid bill counts nothing already).
 *   invoice held in December (October already closed), claimed in December: its payment of 15 Oct counts on 1 Dec -> October rows: none; December rows: GST 9.00 (900), purchases 90.00 (9000). Only the paid part counts.
 *   an expense paid at once (no document) is moved by adjust() as on accrual; a bill is never moved by adjust() too (held once): holdBackAt counts the expense only.
 * Mutation: with applyToCash made a no-op, the 'told' and 'engine' cases fail (the paid bill is counted in October).
 * OWNER cb-accounting · CALLS lib/books-credit-waits (applyToCash · adjust · holdBackAt) · lib/reg-au-v106 (attribute)
 */
'use strict';
const assert = require('assert');
const W = require('../lib/books-credit-waits');
const V106 = require('../lib/reg-au-v106');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const PACK = { id: 'AU', currency: 'AUD', taxLedgers: { gst: { input: 'gst_paid', output: 'gst_collected' } }, asset_classes: [], returns: { creditWaits: { waiting_role: 'gst_paid_waiting' } } };
const lines = (id) => [
  { entry_id: id, code: '5000', account_role: 'purchases', account_name: 'Purchases', dr_minor: 9000, cr_minor: 0, tax_rate: 10 },
  { entry_id: id, code: '2310', account_role: 'gst_paid', account_name: 'GST paid', dr_minor: 900, cr_minor: 0, tax_rate: 10 },
  { entry_id: id, code: '2000', account_role: 'payables', account_name: 'Creditors', dr_minor: 0, cr_minor: 9900 }
];
const entry = (id, over) => Object.assign({ id, posting: '2026-10-10', own: 'BAS:2026-10', tax_minor: 900, net_minor: 900, lines: lines(id), held: null, claimed_in: null, claimed_end: null, claimed_start: null, state: 'waiting', as_booked: false }, over);
const doc = (ref, extra) => Object.assign({ ref, kind: 'purchase', date: '2026-10-10', currency: 'AUD', gross_minor: 9900, lines: [
  { role: 'purchases', dr_minor: 9000, cr_minor: 0, label: 'taxable' }, { role: 'gst_paid', dr_minor: 900, cr_minor: 0, label: 'taxable' }, { role: 'creditors', dr_minor: 0, cr_minor: 9900, label: 'taxable' }], posted: [] }, extra || {});
const alloc = (docRef, on) => ({ doc: docRef, on, amount_minor: 9900, currency: 'AUD', reversed: false });
const inputsOf = (docs, allocations, entryOf) => ({ documents: docs, allocations, entry_of: entryOf });
const net = (rows, role) => rows.filter((row) => row.role === role).reduce((sum, row) => sum + row.dr_minor - row.cr_minor, 0);
const OCT = { key: 'BAS:2026-10' }, DEC = { key: 'BAS:2026-12' };

t('told: a PAID bill still waiting for its invoice is held credit_wait; an UNPAID one is not (it counts nothing already)', () => {
  const position = { entries: [entry('e1'), entry('e2')] };
  const input = inputsOf([doc('d1'), doc('d2')], [alloc('d1', '2026-10-15')], { d1: 'e1', d2: 'e2' });
  W.applyToCash(position, input);
  assert.strictEqual(input.documents[0].held, 'credit_wait');
  assert.strictEqual(input.documents[1].held, undefined);
  assert.deepStrictEqual([...position.document_entries].sort(), ['e1', 'e2']);
});
t('told: a hold the bill already has (a payment on account not taken) is never replaced', () => {
  const input = inputsOf([doc('d1', { held: 'unallocated' })], [alloc('d1', '2026-10-15')], { d1: 'e1' });
  W.applyToCash({ entries: [entry('e1')] }, input);
  assert.strictEqual(input.documents[0].held, 'unallocated');
});
t('told: claimed in a LATER period, a payment dated before it counts on its first day; a later payment keeps its day', () => {
  const claimed = entry('e1', { claimed_in: 'BAS:2026-12', claimed_start: '2026-12-01', claimed_end: '2026-12-31', state: 'claimed' });
  const input = inputsOf([doc('d1')], [alloc('d1', '2026-10-15'), alloc('d1', '2026-12-20')], { d1: 'e1' });
  W.applyToCash({ entries: [claimed] }, input);
  assert.deepStrictEqual(input.allocations.map((row) => row.on), ['2026-12-01', '2026-12-20']);
  assert.strictEqual(input.documents[0].held, undefined);
});
t('told: claimed in its OWN period, or counted as booked (a legacy close): nothing moves', () => {
  const own = entry('e1', { claimed_in: 'BAS:2026-10', claimed_start: '2026-10-01', state: 'claimed' });
  const booked = entry('e2', { claimed_in: 'BAS:2026-10', claimed_start: '2026-10-01', state: 'claimed', as_booked: true });
  const input = inputsOf([doc('d1'), doc('d2')], [alloc('d1', '2026-10-15'), alloc('d2', '2026-10-15')], { d1: 'e1', d2: 'e2' });
  W.applyToCash({ entries: [own, booked] }, input);
  assert.deepStrictEqual(input.allocations.map((row) => row.on), ['2026-10-15', '2026-10-15']);
  assert.deepStrictEqual(input.documents.map((row) => row.held), [undefined, undefined]);
});
t('engine: the told bill counts nothing in October; claimed in December its payment counts there, GST 9.00 and purchases 90.00, once', () => {
  const timeline = [{ from: '1900-01-01', basis: 'cash' }];
  const waiting = inputsOf([doc('d1')], [alloc('d1', '2026-10-15')], { d1: 'e1' });
  W.applyToCash({ entries: [entry('e1')] }, waiting);
  const oct = V106.attribute({ period: { start: '2026-10-01', end: '2026-10-31' }, timeline, documents: waiting.documents, allocations: waiting.allocations });
  assert.deepStrictEqual(oct.rows, []);
  assert.deepStrictEqual(oct.waiting.map((item) => item.code), ['credit_wait']);
  const later = inputsOf([doc('d1')], [alloc('d1', '2026-10-15')], { d1: 'e1' });
  W.applyToCash({ entries: [entry('e1', { claimed_in: 'BAS:2026-12', claimed_start: '2026-12-01', claimed_end: '2026-12-31', state: 'claimed' })] }, later);
  const octAgain = V106.attribute({ period: { start: '2026-10-01', end: '2026-10-31' }, timeline, documents: later.documents, allocations: later.allocations });
  const dec = V106.attribute({ period: { start: '2026-12-01', end: '2026-12-31' }, timeline, documents: later.documents, allocations: later.allocations });
  assert.deepStrictEqual(octAgain.rows, [], 'October (closed) never gains the credit');
  assert.deepStrictEqual([net(dec.rows, 'gst_paid'), net(dec.rows, 'purchases')], [900, 9000]);
});
t('held once: adjust leaves a bill alone but names it waiting; an expense paid at once leaves the period', () => {
  const position = { entries: [entry('e1'), entry('e3')], document_entries: new Set(['e1']) };
  const rows = [{ code: '5000', role: 'purchases', dr_minor: 18000, cr_minor: 0 }, { code: '2310', role: 'gst_paid', dr_minor: 1800, cr_minor: 0 }]; /* both purchases posted in October */
  W.adjust(rows, position, OCT, { pack: PACK });
  /* e1 (bill): its rows stay for the engine to hold; e3 (expense): its 90.00 and 9.00 leave; both wait: 9.00 + 9.00 at the waiting role */
  assert.deepStrictEqual([net(rows, 'gst_paid'), net(rows, 'purchases'), net(rows, 'gst_paid_waiting')], [900, 9000, 1800]);
});
t('held once: the close holds back the expense only; the bill is held by pendingFor', () => {
  const position = { currency: 'AUD', entries: [entry('e1'), entry('e3')], document_entries: new Set(['e1']) };
  assert.strictEqual(W.holdBackAt(position, '2026-10-31'), 900);
  assert.strictEqual(W.holdBackAt({ currency: 'AUD', entries: [entry('e1'), entry('e3')] }, '2026-10-31'), 1800, 'accrual: no documents, both held back, as before');
});
t('refund: a waiting bill whose return took back 5.00 of its 9.00 is held at 9.00 by the engine, so the close gives back 5.00 (the ledger holds 4.00); an expense is held at its net by holdBackAt and gives nothing back', () => {
  const position = { currency: 'AUD', entries: [entry('e1', { net_minor: 400 }), entry('e3', { net_minor: 400 })], document_entries: new Set(['e1']) };
  assert.strictEqual(W.documentReturnsAt(position, '2026-10-31'), 500);
  assert.strictEqual(W.holdBackAt(position, '2026-10-31'), 400);
  assert.strictEqual(W.documentReturnsAt({ currency: 'AUD', entries: position.entries }, '2026-10-31'), 0, 'accrual: no documents');
});
t('IN, AE and NZ: no pack of theirs carries creditWaits, so no position is read and nothing is told or moved (AU does)', () => {
  const Books = require('../lib/books');
  const has = (country, currency) => !!W.ruleOf(Books.packOf({ country, currency }));
  assert.deepStrictEqual(['IN', 'AE', 'NZ'].map((c) => has(c, { IN: 'INR', AE: 'AED', NZ: 'NZD' }[c])), [false, false, false]);
  assert.strictEqual(has('AU', 'AUD'), true);
  W.applyToCash(null, inputsOf([doc('d1')], [alloc('d1', '2026-10-15')], { d1: 'e1' }));
});
/* basclose-1224 (living demo finding 3), CASH basis. HAND: GST 9.00 on a purchase of 10 Oct (October closed, never claimed), reversed on 1 Nov. */
const OCTP = { key: 'BAS:2026-10', start: '2026-10-01', end: '2026-10-31' }, NOVP = { key: 'BAS:2026-11', start: '2026-11-01', end: '2026-11-30' };
const octRows = () => [{ code: '5000', role: 'purchases', dr_minor: 9000, cr_minor: 0 }, { code: '2310', role: 'gst_paid', dr_minor: 900, cr_minor: 0 }];
const novRows = () => [{ code: '5000', role: 'purchases', dr_minor: 0, cr_minor: 9000 }, { code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: 900 }];
t('cash, an EXPENSE (no document) taken back after its month closed: October reads as it closed (1B 0.00, 9.00 waiting), November hands nothing back, the hold-back follows the reversal day', () => {
  const position = { currency: 'AUD', entries: [entry('x1', { state: 'taken_back', reversed_on: '2026-11-01' })] };
  W.applyToCash(position, inputsOf([], [], {}));
  const oct = W.adjust(octRows(), position, OCTP, { pack: PACK }), nov = W.adjust(novRows(), position, NOVP, { pack: PACK });
  assert.deepStrictEqual([net(oct, 'gst_paid'), net(oct, 'gst_paid_waiting'), net(nov, 'gst_paid'), net(nov, 'purchases')], [0, 900, 0, 0]);
  assert.deepStrictEqual([W.holdBackAt(position, '2026-10-31'), W.holdBackAt(position, '2026-11-30'), W.waitingAt(position, '2026-10-31'), W.waitingAt(position, '2026-11-30')], [900, 0, 900, 0]);
});
t('cash, a BILL (document) taken back: the engine is told nothing more (it holds a reversed document itself), adjust never moves it, and October keeps its waiting row and its waiting figure until the reversal day', () => {
  const position = { currency: 'AUD', entries: [entry('e1', { state: 'taken_back', reversed_on: '2026-11-01' })] };
  const input = inputsOf([doc('d1', { reversed: true })], [alloc('d1', '2026-10-15')], { d1: 'e1' });
  W.applyToCash(position, input);
  assert.strictEqual(input.documents[0].held, undefined);
  assert.deepStrictEqual([...position.document_entries], ['e1']);
  const oct = W.adjust(octRows(), position, OCTP, { pack: PACK }), nov = W.adjust(novRows(), position, NOVP, { pack: PACK });
  assert.deepStrictEqual([net(oct, 'gst_paid'), net(oct, 'gst_paid_waiting'), net(nov, 'gst_paid')], [900, 900, -900], 'the ledger rows of a cash bill are the engine\'s to place; only the waiting row is the standing\'s');
  assert.deepStrictEqual([W.waitingAt(position, '2026-10-31'), W.waitingAt(position, '2026-11-30'), W.holdBackAt(position, '2026-10-31')], [900, 0, 0]);
});
console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
