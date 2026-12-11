// @guard
'use strict';
/**
 * tests/move-in-sides-credit.test.cjs — CON-206 (a contact's list comes from the open files) and CON-207 (the credit-note wordings), laneMoveIn1207, 7 Dec 2026.
 * Fixtures are the audit's SYNTHETIC exports (tests/fixtures/move-in/*-synth-*.csv, example.com, no real data). Pure over the planner.
 * Hand figures: Bondi + Northside are on the open invoices -> customers; Southern + Coastal ("Coastal Freight Pty Ltd" on the bills file) on the open bills -> suppliers;
 * Harbour Hardware is paid up (on neither) -> HELD, never put on a list by guess. A QuickBooks "Credit Memo" of 220.00 is Cr debtors 22000.
 * MIN unit-per-rule · MIN refusal-path · MIN fail-closed (an unreadable open file REFUSES, naming the file; it never sorts on a guess)
 * Each case FAILS on develop (side 'auto' did not exist: every row was a customer; "Credit Memo" was held).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const Sides = require('../lib/move-in-sides');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');

let pass = 0,
  fail = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log('  PASS  ' + name);
    pass++;
  } catch (e) {
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n        '));
    fail++;
  }
};
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'move-in', name), 'utf8');
const cellsOf = (kind, csv) => {
  const parsed = MI.readFile({ csv });
  return MI.cells(kind, parsed, MI.guess(kind, parsed.headers).guess.filter((x) => x.field).map((x) => ({ incoming: x.incoming, field: x.field })));
};
function chartFromPack(pack) {
  const rows = E.chartRows(pack),
    ids = new Map();
  return rows.map((r, i) => {
    const id = '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    ids.set(r.code, id);
    return { account_id: id, code: r.code, name: r.name, parent_id: r.parent ? ids.get((rows.find((x) => x.key === r.parent && x.is_group) || {}).code) || null : null, is_group: r.is_group, nature: r.nature, role: r.role || null, active: true, source_code: null };
  });
}
const base = (world) => ({ source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', world: Object.assign({ pack: AU, chart: chartFromPack(AU), parties: [] }, world || {}) });
const sides = () => Sides.read({ aged_receivable: fixture('xero-synth-ar.csv'), aged_payable: fixture('xero-synth-ap.csv') });
const contactsPlan = (extra) => MI.plan('contacts', Object.assign(base(), { side: 'auto', sides: sides(), rows: cellsOf('contacts', fixture('xero-synth-contacts.csv')) }, extra || {}));
const byName = (pl) => Object.fromEntries(pl.rows.map((r) => [r.what, r]));

console.log('\nCON-206 · a contact is on the list its open files say');
t('customers on the open invoices, suppliers on the open bills (a "Pty Ltd" spelling and a Total line do not break it)', () => {
  const rows = byName(contactsPlan());
  assert.strictEqual(rows['Bondi Pet Supplies'].data.side, 'customer');
  assert.strictEqual(rows['Northside Vet'].data.side, 'customer');
  assert.strictEqual(rows['Southern Pet Wholesale'].data.side, 'supplier');
  assert.strictEqual(rows['Coastal Freight'].data.side, 'supplier');
});
t('a paid-up supplier (on neither file) is HELD with code side, never put on a list', () => {
  const r = byName(contactsPlan())['Harbour Hardware'];
  assert.deepStrictEqual([r.action, r.code], ['hold', 'side']);
  assert.ok(/not guessed/.test(r.why), r.why);
  assert.ok(require('../lib/move-in-proof').HOLD_CODES.includes('side'));
});
t('a name on BOTH files lands once as a customer and says to run the file again as suppliers', () => {
  const both = Sides.read({ aged_receivable: fixture('xero-synth-ar.csv'), aged_payable: 'ContactName,InvoiceNumber,InvoiceAmountDue\nBondi Pet Supplies,B-1,10.00\n' });
  const r = byName(contactsPlan({ sides: both }))['Bondi Pet Supplies'];
  assert.strictEqual(r.data.side, 'customer');
  assert.ok(/run this file again as suppliers/.test(r.why), r.why);
});
t('that rerun as suppliers merges onto the SAME party (no second party)', () => {
  const world = { parties: [{ party_id: 'p-b', party_no: 'P-1', name: 'Bondi Pet Supplies', customer: true, supplier: false }] };
  const pl = MI.plan('contacts', Object.assign(base(world), { side: 'supplier', rows: cellsOf('contacts', fixture('xero-synth-contacts.csv')).filter((x) => /Bondi/.test(x.name)) }));
  assert.deepStrictEqual([pl.rows[0].action, pl.rows[0].data.party_id], ['merge', 'p-b']);
});
t('an open file that cannot be read is REFUSED, naming which file (fail-closed: no list is guessed)', () => {
  assert.throws(() => Sides.read({ aged_receivable: 'not,a,real\nreport' }), (e) => e.refused === true && /open invoices/.test(e.message));
});
t('a Total line on an open file is no contact name', () => {
  assert.ok(!sides().receivable.has('n:total'));
});
t('side customer / supplier behave as before (every row on that list)', () => {
  const pl = MI.plan('contacts', Object.assign(base(), { side: 'supplier', rows: cellsOf('contacts', fixture('xero-synth-contacts.csv')) }));
  assert.ok(pl.rows.every((r) => r.data.side === 'supplier'));
});

console.log('\nCON-207 · the credit-note wordings');
const PARTIES = [['Bondi Pet Supplies', true], ['Northside Vet', true], ['Southern Pet Wholesale', false]].map(([name, customer], i) => ({ party_id: 'p-' + i, party_no: 'P-' + i, name, customer, supplier: !customer }));
const openPlan = (side, file, source) => MI.plan('open_bills', Object.assign(base({ parties: PARTIES }), { source, side, rows: cellsOf('open_bills', fixture(file)) }));
t('QuickBooks "Credit Memo" -220.00 on the sales file is Cr debtors 22000 and says it is not tied to one invoice', () => {
  const pl = openPlan('receivable', 'qbo-synth-ar.csv', 'qbo');
  const r = pl.rows.find((x) => /CN-0003/.test(x.what));
  assert.strictEqual(r.action, 'add');
  assert.deepStrictEqual([r.data.dr_minor, r.data.cr_minor], [0, 22000]);
  assert.ok(r.data.notes.some((n) => /not tied to one invoice/.test(n)), JSON.stringify(r.data.notes));
  assert.strictEqual(pl.counts.hold, 0);
});
t('"Credit Memo" in a PURCHASES file is held (it is a sales word), "Vendor Credit" there is Dr creditors', () => {
  const rows = cellsOf('open_bills', 'Supplier,Num,Date,Open Balance,Transaction Type\nSouthern Pet Wholesale,X1,10/11/2026,$50.00,Credit Memo\nSouthern Pet Wholesale,X2,10/11/2026,$60.00,Vendor Credit\n');
  const pl = MI.plan('open_bills', Object.assign(base({ parties: [{ party_id: 'p-s', party_no: 'P-3', name: 'Southern Pet Wholesale', customer: false, supplier: true }] }), { source: 'qbo', side: 'payable', rows }));
  assert.deepStrictEqual([pl.rows[0].action, pl.rows[0].code], ['hold', 'doc_type']);
  assert.deepStrictEqual([pl.rows[1].action, pl.rows[1].data.dr_minor, pl.rows[1].data.cr_minor], ['add', 6000, 0]);
});

console.log('\nCON-203 · a payment journal names the invoice or bill it settles');
const glPlan = () => {
  const chart = chartFromPack(AU).concat([{ account_id: '00000000-0000-4000-8000-0000000fff01', code: '1500', name: 'Business Bank Account', parent_id: null, is_group: false, nature: 'asset', role: 'cash', active: true, source_code: null },
    { account_id: '00000000-0000-4000-8000-0000000fff02', code: '5100', name: 'Their cost of goods', parent_id: null, is_group: false, nature: 'expense', role: null, active: true, source_code: '300' },
    { account_id: '00000000-0000-4000-8000-0000000fff03', code: '4021', name: 'Their GST free sales', parent_id: null, is_group: false, nature: 'income', role: null, active: true, source_code: '201' }]);
  return MI.plan('general_ledger', Object.assign(base({ parties: PARTIES, chart }), { rows: cellsOf('general_ledger', fixture('xero-synth-gl.csv')), as_at: '2026-11-30' }));
};
const docOf = (pl, no) => pl.rows.find((r) => r.what === 'Journal ' + no).data.document;
t('INV-2001 (journal 1) is a receivable BILL, its receipt (journal 2) a PAYMENT of 1,100.00 naming INV-2001', () => {
  const pl = glPlan();
  assert.strictEqual(pl.counts.hold, 0, JSON.stringify(pl.rows.filter((r) => r.action === 'hold').map((r) => r.why)));
  assert.deepStrictEqual([docOf(pl, 1).kind, docOf(pl, 1).side, docOf(pl, 1).reference], ['bill', 'receivable', 'INV-2001']);
  assert.deepStrictEqual([docOf(pl, 2).kind, docOf(pl, 2).reference, docOf(pl, 2).amount_minor], ['payment', 'INV-2001', 110000]);
});
t('the purchase side: S-77 (journal 4) is a payable BILL, its payment (journal 5) names S-77 for 660.00; the cash sale (journal 7, no contact) names nothing', () => {
  const pl = glPlan();
  assert.deepStrictEqual([docOf(pl, 4).kind, docOf(pl, 4).side], ['bill', 'payable']);
  assert.deepStrictEqual([docOf(pl, 5).kind, docOf(pl, 5).reference, docOf(pl, 5).amount_minor], ['payment', 'S-77', 66000]);
  assert.strictEqual(docOf(pl, 7), null);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
