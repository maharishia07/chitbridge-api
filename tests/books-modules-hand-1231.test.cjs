// @guard
/* books-modules-hand-1231.test.cjs — hand-worked cases for ten books and bank modules that no passing check had executed.
 * OWNS      one worked example or more per module: allocation SQL, cheque return, closed state, invoice number, own transfer, account held, line in books, bank return, pay account, still owed
 * CALLED BY scripts/guards.cjs (the // @guard line above)
 * FLOW      the module's own exported function ──▶ inputs written here, the answer worked out by hand ──▶ one ok or FAIL line each, exit 1 on any FAIL
 * CARD      14-accounting/books-posting
 * A case that fails or throws does not stop the others.
 */
'use strict';
const assert = require('assert');
const lib = (name) => require('../lib/' + name);

let failed = 0;
let passed = 0;
async function check(name, run) {
  try {
    await run();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failed++;
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0]);
  }
}
const UUID_ONE = '11111111-1111-4111-8111-111111111111';

async function main() {
  await check('allocation SQL: a taken-back row is one a reversal names; a bad alias never reaches the query', async () => {
    const sql = lib('books-allocation-sql');
    assert.ok(sql.reversedSql('a').includes("r.reverses_kind = 'allocation' AND r.reverses = a.item_id::text"));
    assert.strictEqual(sql.notCreditNoteSql('p'), "p.kind IS DISTINCT FROM 'credit_note'");
    assert.throws(() => sql.reversedSql('a; DROP TABLE party_item'), /plain table alias/);
    let asked;
    const db = { query: async (text, values) => ((asked = values), { rows: [{ ref: 'B-1', party_id: 'p1', undone: true }] }) };
    assert.strictEqual((await sql.heldRefOwners(db, 'e1', 'acc1', ['B-1']))[0].undone, true);
    assert.deepStrictEqual(asked, ['e1', 'acc1', ['B-1']]);
  });

  await check('cheque return: a returned cheque also undoes its own document, once', async () => {
    const cheques = lib('books-cheque-return');
    const cheque = { ref: 'pay:7', payment: { party_id: 'p1' }, acct: { account_id: 'a9' } };
    assert.deepStrictEqual(cheques.reversalDocumentsOf({ items: [] }, cheque), [{ party_id: 'p1', account_id: 'a9', ref: 'pay:7', ref_kind: 'advance' }]);
    const already = { items: [{ ref: 'pay:7', ref_kind: 'advance' }] };
    assert.strictEqual(cheques.reversalDocumentsOf(already, cheque).length, 1);
    assert.strictEqual(cheques.reversalDocumentsOf(already, null), already.items);
  });

  await check('closed state: CGST 900 + 100 paid and SGST 900 make 1,900 minor; an open period has no closed state', async () => {
    const closed = lib('books-closed-state');
    assert.strictEqual(closed.totalOfKeys(['cgst', 'sgst'], [{ cgst: 900, sgst: 900 }, { cgst: 100 }], 'INR'), 1900);
    assert.strictEqual(await closed.closedStateOf({}, null, 'e1', {}, {}, { state: 'open' }, null), null);
  });

  await check('invoice number: India numbers from the series unless a number was typed or the save has no reference', async () => {
    const numbers = lib('books-invoice-number');
    const shop = { s: { country: 'IN' } };
    assert.deepStrictEqual(numbers.numberingOf(shop, '', 'bank:x1'), { country: 'IN', source_ref: 'bank:x1', taken: null });
    assert.strictEqual(numbers.numberingOf(shop, 'INV-9', 'bank:x1'), null);
    assert.strictEqual(numbers.numberingOf(shop, '', ''), null);
    assert.strictEqual(numbers.numberingOf({ s: { country: 'AU' } }, '', 'bank:x1'), null);
  });

  await check('own transfer: 100.00 leaving on 1 March pairs with 100.00 arriving on 2 March, never with money that arrived before it left', async () => {
    const moves = lib('own-transfer');
    const out = { currency: 'AUD', amount_minor: 10000, date: '2027-03-01' };
    const late = { currency: 'AUD', amount_minor: 10000, date: '2027-03-02' };
    const early = { currency: 'AUD', amount_minor: 10000, date: '2027-02-28' };
    const paired = moves.pairsOf([out], [late]);
    assert.strictEqual(paired.pairs.length, 1);
    assert.strictEqual(paired.pairs[0].days, 1);
    const unpaired = moves.pairsOf([out], [early]);
    assert.deepStrictEqual([unpaired.pairs.length, unpaired.left_only.length, unpaired.arrived_only.length], [0, 1, 1]);
    assert.deepStrictEqual(moves.anotherOf({ client_ref: 'bank:x', another_than: [UUID_ONE] }), { another_than: [UUID_ONE] });
    assert.strictEqual(moves.anotherOf({ client_ref: 'keyed', another_than: [UUID_ONE] }), undefined);
  });

  await check('account held: only the last four of a statement account are read and shown', async () => {
    const held = lib('bank-account-held');
    assert.strictEqual(held.tailOf('06-2000 1234 5678'), '5678');
    assert.strictEqual(held.masked('5678'), '****5678');
    assert.strictEqual(held.statementTail({ text: '<OFX><ACCTID>123456789\n<ACCTTYPE>' }), '6789');
    assert.strictEqual(held.statementTail({ statement_account: '****4321', text: '<ACCTID>123456789' }), '4321');
    assert.strictEqual(held.statementTail({ text: 'date,amount' }), '');
  });

  await check('line in the books: the same money two days off is this line within three days and another payment beyond one', async () => {
    const books = lib('bank-line-in-books');
    const line = { ref: 'bank:abc', account_id: 'a1', side: 'out', amount_minor: 4550, date: '2027-03-10', days: 3 };
    const row = { entry_id: 'e-1', entry_no: 12, posting_date: '2027-03-08', kind: 'payment', reversed: false, source_ref: 'keyed-1', gap: 2 };
    assert.strictEqual(books.nearAnswer(books.askOf(line), row).why, 'same_payment');
    assert.strictEqual(books.nearAnswer(books.askOf(Object.assign({}, line, { days: 1 })), row), null);
    assert.strictEqual(books.nearAnswer(books.askOf(Object.assign({}, line, { taken: ['e-1'] })), row), null);
    assert.throws(() => books.askOf(Object.assign({}, line, { amount_minor: 0 })), /a line is/);
  });

  await check('refund to a customer: the note names the sale and this refund; with no reference it is asked for', async () => {
    const returns = lib('books-bank-return');
    const sale = { sale_ref: 'INV-4', gross_minor: 11000, currency: 'AUD', shown: 'INV-4' };
    assert.deepStrictEqual(returns.refundNote({ source_ref: 'bank:r1' }, sale, 5500), { sale_ref: 'INV-4', gross_minor: 11000, currency: 'AUD', shown: 'INV-4', minor: 5500, source_ref: 'bank:r1' });
    assert.throws(() => returns.refundNote({}, sale, 5500), /client_ref/);
  });

  await check('pay account: no account named is allowed; a foreign payment cannot name a ledger', async () => {
    const pay = lib('books-pay-account');
    assert.strictEqual(await pay.settledIn(null, 'e1', { account: '' }), null);
    await assert.rejects(pay.settledIn(null, 'e1', { account: 'not a code!' }), (error) => error.code === 'BANK_ACCOUNT_INVALID');
    assert.throws(() => pay.refuseForeign({ account_code: '1010' }, true), (error) => error.code === 'BANK_ACCOUNT_INVALID');
    pay.refuseForeign({ account_code: '1010' }, false);
  });

  await check('still owed: 1,000 left in the ledger pays the newest period 700 and the older one 300', async () => {
    const owed = lib('books-still-owed');
    const rows = [{ period: 'jun', payable_minor: 500 }, { period: 'sep', payable_minor: 700 }];
    const bound = owed.boundByLedger(rows, 1000, 'INR');
    assert.deepStrictEqual(bound.rows.map((row) => [row.period, row.payable_minor]), [['jun', 300], ['sep', 700]]);
    assert.strictEqual(bound.left, 0);
    assert.deepStrictEqual(owed.splitByPeriod(1000, 300, 'INR'), { payable: 300, rest: 700 });
    assert.deepStrictEqual(owed.splitByPeriod(200, 300, 'INR'), { payable: 200, rest: 0 });
    assert.deepStrictEqual(owed.splitByPeriod(1000, -50, 'INR'), { payable: 0, rest: 1000 });
  });

  console.log('\n  ' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
}
main();
