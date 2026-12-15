#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bas-breakdown-ties.test.cjs - BKS019 walk rows N2 / D3 (15 Dec 2026): a BAS box and the lines under it are ONE reading. Every box of the AU return ties to its ledgers
 * (split_ok true, lines + "and n more" = the box, two CARRIED totals) on BOTH bases, and a box that is 0 says nothing (no "does not add up" note, no lines).
 * Fixtures (AUD, hand figures, cents), October 2026, the pack's own ledger codes:
 *   part paid          invoice 100000 + GST 10000, 33333 paid               cash G1 33333 · 1A 3030 · 9 3030      accrual G1 110000 · 1A 10000
 *   nothing paid       invoice 10000 + GST 1000, nothing paid              cash G1 0 · 1A 0 · 1B 0 · 9 0 (the false alarm of the walk)   accrual G1 11000
 *   immediate sale     sales 20000 + GST 2000 + GST-free 5000, no debtors  G1 27000 · 1A 2000
 *   sundry taxed       sundry income 3000 + GST 300 (another ledger)       G1 3300 · 1A 300
 *   sales return       sales 20000 + GST 2000 less return 5000 + GST 500   G1 16500 · 1A 1500
 *   moved-in rows      GST control ledger 2250 read as gst_collected 900 and gst_paid 400, sales 9000 (api #1871 output rows)   G1 9900 · 1A 900 · 1B 400 · 9 500
 *   credit note held   a paid invoice carrying a credit note is held whole: cash G1 0
 *   empty month        every box 0
 * Mutations: (b) a nonzero box whose ledgers all read 0 (a per-ledger read that finds no rows, as before #1864) stays unsplit and counted; (c) a box with a null amount and a nonzero tax is not tied vacuously.
 * OWNER     cb-accounting
 * RISK      money
 * CALLED BY scripts/guards.cjs · CI.   CARD 14-accounting/README
 * ⭐ A mismatch is reported, never recomputed: only the box's carried figure and the lines' carried sum are compared.
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const E = require('../lib/books-engines');
const au = E.packs().packFor('AU');
const GR = require('../lib/gst-returns'), Period = require('../lib/books-period'), BR = require('../lib/books-box-rows'), Split = require('../lib/books-return-split');
let checks = 0;
const ok = (name, cond, why) => { assert.ok(cond, name + (why ? ' · ' + why : '')); checks++; console.log('   ok   ' + name); };
const codeOf = (role) => String(au.ledgers.find((a) => a.role === role).code);
const L = (role, dr, cr, code) => ({ role, code: code || codeOf(role), dr_minor: dr, cr_minor: cr });
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
const chart = au.ledgers.map((a) => ({ code: String(a.code), name: a.name, role: a.role, is_group: !!a.is_group }));
const doc = (ref, gross, lines, extra) => Object.assign({ ref, kind: 'sale', date: '2026-10-05', currency: 'AUD', gross_minor: gross, lines, posted: lines.filter((l) => l.role !== 'debtors') }, extra || {});
const sale = (ref, net, gst, extra) => doc(ref, net + gst, [L('debtors', net + gst, 0), L('sales', 0, net), L('gst_collected', 0, gst)], extra);
const paid = (ref, minor) => ({ doc: ref, on: '2026-10-10', amount_minor: minor, currency: 'AUD', reversed: false });
/** a fixture read the way the books read it: the engine's boxes, then the return's own box rows (split + gap + basis marks) */
function read(fixture, basis) {
  const documents = fixture.documents || [], rows = [].concat(...documents.map((d) => d.posted), fixture.loose || []);
  const docs = documents;
  const opts = basis === 'accrual' ? { simpler: true } : { simpler: true, basis: 'cash', cash: { start: '2026-10-01', end: '2026-10-31', timeline, documents: docs, allocations: fixture.allocations || [] } };
  const filed = GR.returnFor(au, '2026-10', rows, opts);
  assert.ok(filed.ok, 'the return reads: ' + filed.why);
  const out = BR.returnBoxes({ pack: au, period: { period: '2026-10' }, ledgerRows: rows, opts, currency: 'AUD', need: null }, Period.boxesOf(chart, filed.boxes, rows));
  return { boxes: out.boxes, notes: out.marked.notes || [] };
}
const FIXTURES = {
  'part paid': { documents: [sale('P', 100000, 10000)], allocations: [paid('P', 33333)], cash: { G1: 33333, '1A': 3030, 9: 3030 }, accrual: { G1: 110000, '1A': 10000 } },
  'nothing paid': { documents: [sale('U', 10000, 1000)], cash: { G1: 0, '1A': 0, '1B': 0, 9: 0 }, accrual: { G1: 11000, '1A': 1000 } },
  'immediate sale': { loose: [L('sales', 0, 20000), L('gst_collected', 0, 2000), L('sales_gst_free', 0, 5000)], cash: { G1: 27000, '1A': 2000 }, accrual: { G1: 27000, '1A': 2000 } },
  'sundry taxed': { loose: [L('sales_taxed_other', 0, 3000, '4900'), L('gst_collected', 0, 300)], cash: { G1: 3300, '1A': 300 }, accrual: { G1: 3300, '1A': 300 } },
  'sales return': { loose: [L('sales', 0, 20000), L('gst_collected', 0, 2000), L('sales_returns', 5000, 0), L('gst_collected', 500, 0)], cash: { G1: 16500, '1A': 1500 }, accrual: { G1: 16500, '1A': 1500 } },
  'moved-in rows': { loose: [L('gst_collected', 0, 900, '2250'), L('gst_paid', 400, 0, '2250'), L('sales', 0, 9000)], cash: { G1: 9900, '1A': 900, '1B': 400, 9: 500 }, accrual: { G1: 9900, '1A': 900, '1B': 400, 9: 500 } },
  'credit note held': { documents: [sale('H', 10000, 1000, { held: 'credit_note' })], allocations: [paid('H', 11000)], cash: { G1: 0, 9: 0 }, accrual: { G1: 11000, '1A': 1000 } },
  'empty month': { cash: { G1: 0, '1A': 0, '1B': 0, 9: 0 }, accrual: { G1: 0, '1A': 0, '1B': 0, 9: 0 } }
};
const linesPlusMore = (box, key) => (box.accounts || []).reduce((total, line) => total + Number(line[key] || 0), 0) + Number(box['accounts_more_' + key] || 0);
console.log('- every box of every fixture ties to its ledgers, both bases, no note -');
Object.keys(FIXTURES).forEach((name) => ['cash', 'accrual'].forEach((basis) => {
  const got = read(FIXTURES[name], basis);
  got.boxes.forEach((box) => {
    ok(name + ' · ' + basis + ' · box ' + box.code + ' ties (split_ok)', box.split_ok === true, JSON.stringify(box));
    if (box.amount_minor != null) ok(name + ' · ' + basis + ' · box ' + box.code + ': lines + "and n more" = the box (' + box.amount_minor + ')', linesPlusMore(box, 'amount_minor') === box.amount_minor);
  });
  ok(name + ' · ' + basis + ': no "does not add up" note', !got.notes.some((note) => /does not add up/.test(note)), JSON.stringify(got.notes));
  Object.keys(FIXTURES[name][basis]).forEach((code) => ok(name + ' · ' + basis + ': box ' + code + ' = ' + FIXTURES[name][basis][code], (got.boxes.find((box) => box.code === code) || {}).amount_minor === FIXTURES[name][basis][code]));
}));
console.log('- a box that is 0 says nothing: no lines, no count, no note -');
const zero = read(FIXTURES['nothing paid'], 'cash');
zero.boxes.filter((box) => box.amount_minor === 0).forEach((box) => ok('box ' + box.code + ' is 0: accounts_n 0 and no lines', box.accounts_n === 0 && (box.accounts || []).length === 0, JSON.stringify(box)));
console.log('- mutation (b/c): the tie is the carried comparison, never vacuous for a figure the lines do not explain -');
const none = () => ({ ok: true, boxes: [{ code: 'X', amount_minor: 0, tax_minor: 0 }] }); /* every ledger reads 0 */
const cashOpts = { cash: { start: 'a', end: 'b' } }, one = [{ code: '1', name: 'A' }];
const tied = (box) => Split.splitBoxes(none, {}, 'p', [{ code: '1' }], cashOpts, [Object.assign({ code: 'X', accounts: one }, box)], 'AUD')[0];
ok('box 0 and 0: tied, no lines, accounts_n 0', (() => { const b = tied({ amount_minor: 0, tax_minor: 0 }); return b.split_ok === true && b.accounts_n === 0 && b.accounts.length === 0; })());
ok('box with both figures null: tied (nothing is carried to explain)', tied({ amount_minor: null, tax_minor: null }).split_ok === true);
ok('box 5000 and every ledger 0: NOT tied, accounts_n = the count, so the note is said', (() => { const b = tied({ amount_minor: 5000, tax_minor: 0 }); return b.split_ok === false && b.accounts_n === 1; })());
ok('box with a null amount and tax 700 and every ledger 0: NOT tied', tied({ amount_minor: null, tax_minor: 700 }).split_ok === false);
ok('lines +5 and -5 net to a 0 box: tied', (() => { const two = (pack, period, r) => ({ ok: true, boxes: [{ code: 'X', amount_minor: r[0].code === '1' ? 500 : -500, tax_minor: null }] }); const b = Split.splitBoxes(two, {}, 'p', [{ code: '1' }, { code: '2' }], {}, [{ code: 'X', amount_minor: 0, tax_minor: null, accounts: [{ code: '1', name: 'A' }, { code: '2', name: 'B' }] }], 'AUD')[0]; return b.split_ok === true && b.accounts.length === 2; })());
console.log('\n' + checks + ' checks');
