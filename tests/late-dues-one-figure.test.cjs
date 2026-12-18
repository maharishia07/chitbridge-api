#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/late-dues-one-figure.test.cjs — FW2-03 (walk 19 Dec): Home and To do said the shop owed A$660.00 and never that the customer owes A$1,650.00, A$1,100.00 of it 40 days late.
 * OWNS      the proof that the late figure on Home's Finance card and on the To do row IS the Dues page's own needs.customer.overdue_minor (one helper, books-dues lateFromRows), and that both put it first.
 * HAND FIGURES (the 19 Dec walk shop: Harbour Cafe owes 1,650.00; 550.00 not yet due, 1,100.00 due 9 Nov 2026, the shop's day 19 Dec 2026 = 40 days): late 110000, owed 165000, supplier 66000.
 * It fails if Home or To do stop reading books-dues (lateOfCustomers / lateFromRows), or add up an overdue figure of their own, or the late line stops leading, or the row stops sorting first.
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert'), fs = require('fs'), path = require('path');
const Dues = require('../lib/books-dues'), Finance = require('../lib/home-facts-finance'), Late = require('../lib/books-todo-late-dues'), Order = require('../lib/books-todo-order');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('   ok   ' + name); };

const harbour = { party_id: 'p1', name: 'Harbour Cafe Pty Ltd', side: 'customer', balance_minor: 165000, oldest_due: '2026-11-09', needs: { overdue: 1, overdue_minor: 110000, bills: 1 } };
const quiet = { party_id: 'p2', name: 'Quiet Co', side: 'customer', balance_minor: 5000, oldest_due: null, needs: { overdue: 0, overdue_minor: 0, bills: 0 } };
const rows = [harbour, quiet];
const late = { needs: Dues.lateFromRows(rows), rows: [harbour] };
const helpers = { plural: (n, word) => n + ' ' + word, toNumber: Number };
const states = { dueList: [], late: [], next: null, held: [] };

ok('the late figure is the Dues page\'s own needs.customer (lateFromRows is needsBySide over the same rows)', () => {
  assert.deepStrictEqual(Dues.lateFromRows(rows), Dues.needsBySide(rows, ['debtors']).customer);
  assert.strictEqual(Dues.lateFromRows(rows).overdue_minor, 110000);
});

ok('Home: the late line leads, then what customers owe, then what the shop owes; the late line carries the Dues figure', () => {
  const lines = Finance.chequeLines({ toCollect: 165000, toPay: 66000, lateDues: late.needs.overdue_minor, remind: { on: true } }, states, 'AUD', helpers);
  assert.deepStrictEqual(lines.map((line) => line.text), ['Customers are late with {money}', 'Customers owe you {money} net', 'You owe suppliers {money} net', 'No cheque waiting']);
  assert.strictEqual(lines[0].money.amount, 1100);
  assert.strictEqual(lines[0].tone, 'dn');
  assert.strictEqual(lines[1].money.amount, 1650);
});

ok('Home: nothing late adds no late line (the card reads as before)', () => {
  const lines = Finance.chequeLines({ toCollect: 165000, toPay: 66000, lateDues: 0, remind: { on: true } }, states, 'AUD', helpers);
  assert.strictEqual(lines[0].text, 'Customers owe you {money} net');
});

ok('To do: the row says who, how much and how long, in the one money word, and carries the party\'s own figures', () => {
  const made = [];
  Late.addCustomersLate((kind, count, words, action, items) => made.push({ kind, count, words, action, items }), late, '2026-12-19', 'AUD');
  assert.strictEqual(made.length, 1);
  assert.strictEqual(made[0].kind, 'customers_late');
  assert.strictEqual(made[0].count, 1);
  assert.ok(/Harbour Cafe Pty Ltd is 40 days late with A\$1,100\.00 of the A\$1,650\.00 owed/.test(made[0].words), made[0].words);
  assert.strictEqual(made[0].items[0].overdue_minor, 110000);
  assert.strictEqual(made[0].items[0].balance_minor, 165000);
  assert.strictEqual(made[0].items[0].days_late, 40);
  assert.strictEqual(made[0].action.screen, 'dues');
});

ok('To do: nothing late is no row', () => {
  const made = [];
  Late.addCustomersLate((kind) => made.push(kind), null, '2026-12-19', 'AUD');
  Late.addCustomersLate((kind) => made.push(kind), { needs: { overdue_minor: 0 }, rows: [] }, '2026-12-19', 'AUD');
  assert.strictEqual(made.length, 0);
});

ok('To do: the row sorts first (its due day is past), ahead of a tidy-up', () => {
  const list = [{ kind: 'months_not_locked', items: [{ month: '2026-10' }] }, { kind: 'customers_late', items: [{ due: '2026-11-09' }] }];
  assert.deepStrictEqual(Order.inWorkOrder(list, '2026-12-19').map((row) => row.kind), ['customers_late', 'months_not_locked']);
});

ok('source: Home and To do read the Dues page\'s helper and add no overdue figure up themselves', () => {
  for (const file of ['home-facts-finance.js', 'books-todo-late-dues.js']) {
    const text = read(file);
    assert.ok(/lateOfCustomers/.test(text), file + ' must read books-dues lateOfCustomers');
    assert.ok(!/sumMinor|\.reduce\(/.test(text.replace(/dueList\.reduce/g, '')), file + ' must not add money up (one calculation, the Dues page\'s)');
  }
  assert.ok(/lateFromRows\(rows\)/.test(read('books-dues.js')) && /needsBySide\(rows, \['debtors'\]\)\.customer/.test(read('books-dues.js')), 'lateFromRows must be needsBySide over the rows');
});

/* a late-dues read that fails is closed, never a guess: no row (the failure is logged); a read of nothing late is no row either */
(async () => {
  const wasRead = Dues.lateOfCustomers, req = { books: null };
  try {
    Dues.lateOfCustomers = async () => { throw new Error('dues unavailable'); };
    assert.strictEqual(await Late.lateRead({}, 'shop', req, '2026-12-19', {}), null);
    Dues.lateOfCustomers = async () => ({ needs: { overdue_minor: 0 }, rows: [] });
    assert.strictEqual(await Late.lateRead({}, 'shop', req, '2026-12-19', {}), null);
    Dues.lateOfCustomers = async () => late;
    assert.strictEqual((await Late.lateRead({}, 'shop', req, '2026-12-19', {})).needs.overdue_minor, 110000);
    pass++;
    console.log('   ok   To do: a failed late-dues read is closed (no row, logged), nothing late is no row, a late customer is the Dues figure');
  } finally {
    Dues.lateOfCustomers = wasRead;
  }
  console.log('late-dues-one-figure: ' + pass + ' ok');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
