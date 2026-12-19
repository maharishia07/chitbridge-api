#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/acc-479-cash-part-payments.test.cjs — AU cash-basis BAS: the GST of a PART payment (ACC-479, 7 Dec 2026; leaders-based, the owner 7 Dec: "What is industry standard or leaders follow").
 * Contract: the invoice's GST is worked ONCE on the invoice and shared across its payments by the CUMULATIVE paid share (round half up), so the payments' GST adds up to the invoice's GST to the cent.
 *   Never rounded payment by payment (that loses or gains a cent per invoice). The ONE reader is the pack's returns.basis.read (src/reg-au-v106.js, adopted in lib/reg-au-v106.js); nothing here recomputes it.
 * Hand figures (A$, in cents). Invoice INV-479: sales 100000 + GST 10000 = 110000. Paid 33333 + 33333 + 43334 = 110000.
 *   cumulative GST: 10000 x 33333 / 110000 = 3030.27 -> 3030 · 10000 x 66666 / 110000 = 6060.55 -> 6061 · 10000 -> 10000.   GST per payment 3030 + 3031 + 3939 = 10000.
 *   (the rule NOT taken, per payment half up: 3030 + 3030 + 3939 = 9999, one cent short.)   ex-GST per payment: 30303 + 30302 + 39395 = 100000.
 *   Payments 1 and 2 fall in the BAS quarter Jul-Sep (FY Q1), payment 3 in Oct-Dec (FY Q2): BAS 1A 6061 then 3939, G1 66666 then 43334, box 9 = 1A.
 * OWNS      the stored test of the part-payment rule.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const E = require('../lib/books-engines');
const au = E.packs().packFor('AU');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };

const posted = [
  { role: 'sales', dr_minor: 0, cr_minor: 100000 },
  { role: 'gst_collected', dr_minor: 0, cr_minor: 10000 },
  { role: 'debtors', dr_minor: 110000, cr_minor: 0 }
];
const doc = { ref: 'INV-479', kind: 'sale', date: '2026-07-01', lines: posted, posted: posted.slice(0, 2) };
const payments = [
  { doc: 'INV-479', on: '2026-07-20', amount_minor: 33333 },
  { doc: 'INV-479', on: '2026-08-20', amount_minor: 33333 },
  { doc: 'INV-479', on: '2026-10-05', amount_minor: 43334 }
];
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
/* the host's door: a period holds the invoice's posted rows only when the invoice is dated in it (those rows are replaced by the paid share); a later period holds none */
const readOf = (start, end) => {
  const inPeriod = doc.date >= start && doc.date <= end, held = inPeriod ? posted.slice(0, 2) : [];
  const read = au.returns.basis.read(held, { start, end, timeline, documents: [Object.assign({}, doc, { posted: held })], allocations: payments });
  assert.strictEqual(read.ok, true);
  return read.rows;
};
const sumOf = (rows, role) => rows.filter((row) => row.role === role).reduce((total, row) => total + row.cr_minor - row.dr_minor, 0);
const basLabels = (start, end, period) => au.returns.bas({ period }, readOf(start, end)).labels;
const boxOf = (labels, code) => Number(labels[code].minor);

const months = [['2026-07-01', '2026-07-31'], ['2026-08-01', '2026-08-31'], ['2026-10-01', '2026-10-31']];

ok('GST per payment is the cumulative share, and the three add up to the invoice GST', () => {
  const gst = months.map(([start, end]) => sumOf(readOf(start, end), 'gst_collected'));
  assert.deepStrictEqual(gst, [3030, 3031, 3939]);
  assert.strictEqual(gst[0] + gst[1] + gst[2], 10000);
});

ok('ex-GST per payment is what is left of each payment, and adds to the invoice net', () => {
  const net = months.map(([start, end]) => sumOf(readOf(start, end), 'sales'));
  assert.deepStrictEqual(net, [30303, 30302, 39395]);
  assert.strictEqual(net[0] + net[1] + net[2], 100000);
});

ok('BAS 1A, G1 and box 9 per quarter (FY: Jul-Sep = Q1, Oct-Dec = Q2) equal the hand figures (6061 + 3939 = 10000)', () => {
  const q3 = basLabels('2026-07-01', '2026-09-30', '2026-Q1'), q4 = basLabels('2026-10-01', '2026-12-31', '2026-Q2');
  assert.strictEqual(boxOf(q3, '1A'), 6061);
  assert.strictEqual(boxOf(q4, '1A'), 3939);
  assert.strictEqual(boxOf(q3, 'G1'), 66666);
  assert.strictEqual(boxOf(q4, 'G1'), 43334);
  assert.strictEqual(boxOf(q3, '9'), 6061);
  assert.strictEqual(boxOf(q3, '1A') + boxOf(q4, '1A'), 10000);
});

ok('scope: a part-paid document that carries a credit note is HELD and named, never read (R9 not confirmed); a payment-per-payment rule is not the answer for it', () => {
  const held = au.returns.basis.attribute({ period: { start: '2026-07-01', end: '2026-09-30' }, timeline, documents: [Object.assign({}, doc, { held: 'credit_note' })], allocations: payments });
  assert.deepStrictEqual(held.rows, []);
  assert.strictEqual(held.waiting.length, 1);
  assert.strictEqual(held.waiting[0].code, 'credit_note');
});

console.log(pass + ' passed');
