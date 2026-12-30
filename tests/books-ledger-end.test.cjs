#!/usr/bin/env node
// @guard
// @type: unit
/**
 * books-ledger-end.test.cjs — FW4-02 (22 Dec 2026): a bank ledger the owner added takes an expense's paid_from, an income's into and card takings' into, by its CODE; nothing else does.
 *
 * OWNS      books-pay-account.ledgerEnd (the fit: own shop, a ledger, active, cash or bank by cash-roles, the entry's currency, never suspense) both ways; and the source wiring that only expense, other_income, capital, drawings and bank_sale call endOf in books-manual.js (capital and drawings since 30 Dec: a bank rule may move money through a chosen account).
 * CALLED BY scripts/guards-discover.cjs · CI. The posted lines and the A$0.00 statement close are the booked-box proof of the lane.
 * FLOW      stubbed db + store ──▶ ledgerEnd(code) ──▶ the code, or a refusal in words (BANK_ACCOUNT_INVALID), or the pack-mode question (askAgain) for what is no ledger of the shop
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * MUTATION  return the code unchecked and the Sales / suspense / group / switched-off / other-currency refusals fail; call endOf from a loan builder and the wiring check fails.
 */
'use strict';
let checks = 0;
const assert = new Proxy(require('assert'), { get: (target, key) => (typeof target[key] === 'function' ? (...given) => { checks++; return target[key](...given); } : target[key]) });
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const accounts = [
  { code: '1400', account_id: 'g-bank', parent_id: null, role: null, is_group: true, active: true, currency: null },
  { code: '1500', account_id: 'a', parent_id: 'g-bank', role: 'bank', is_group: false, active: true, currency: null },
  { code: '1510', account_id: 'b', parent_id: 'g-bank', role: null, is_group: false, active: true, currency: 'AUD' },
  { code: '1520', account_id: 'c', parent_id: 'g-bank', role: null, is_group: false, active: false, currency: null },
  { code: '1530', account_id: 'd', parent_id: 'g-bank', role: null, is_group: false, active: true, currency: 'USD' },
  { code: '4000', account_id: 'g', parent_id: 'g-sales', role: 'sales', is_group: false, active: true, currency: null },
  { code: '2900', account_id: 'i', parent_id: 'g-susp', role: 'suspense', is_group: false, active: true, currency: null }
];
const stub = (file, exports) => { const id = require.resolve(path.join(root, file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
stub('lib/schema.js', { hasColumn: async () => true });
stub('lib/books-store.js', { accounts: async () => accounts });
stub('db/index.js', { withEntity: async (entity, work) => work({}) });
const P = require(path.join(root, 'lib', 'books-pay-account.js'));
const asked = () => { throw Object.assign(new Error('How was it paid?'), { asked: true }); };
const refused = async (code, currency) => { try { await P.ledgerEnd('e', code, currency || 'AUD', asked); } catch (e) { assert.ok(e.refused || e.asked, e.message); return e; } assert.fail('not refused: ' + code); };
(async () => {
  assert.strictEqual(await P.ledgerEnd('e', '1510', 'AUD', asked), '1510', 'the second bank is accepted by its code');
  assert.strictEqual(await P.ledgerEnd('e', '1500', 'AUD', asked), '1500', 'the main bank by its code is the same ledger');
  assert.strictEqual((await refused('4000')).code, 'BANK_ACCOUNT_INVALID', 'Sales is not a bank ledger');
  assert.strictEqual((await refused('2900')).code, 'BANK_ACCOUNT_INVALID', 'suspense is never an end');
  assert.strictEqual((await refused('1400')).code, 'BANK_ACCOUNT_INVALID', 'a group head is not a ledger');
  assert.strictEqual((await refused('1520')).code, 'BANK_ACCOUNT_INVALID', 'switched off');
  assert.strictEqual((await refused('1530')).code, 'BANK_ACCOUNT_INVALID', 'another currency than the entry');
  assert.ok((await refused('9999')).asked, 'a code the shop has not: the pack-mode question, as before');
  assert.ok((await refused('a b')).asked, 'not a ledger code: the pack-mode question');
  const manual = fs.readFileSync(path.join(root, 'lib', 'books-manual.js'), 'utf8');
  const users = manual.split('\n').filter((line) => /\bendOf\(/.test(line) && !/^const endOf/.test(line));
  assert.strictEqual(users.length, 4, 'payerOf (expense), other_income, capital and drawings call endOf: ' + users.join(' | ').slice(0, 300));
  assert.ok(/modeOf: endOf/.test(manual), 'bank_sale reads the ledger end');
  console.log('books-ledger-end: ok');
  console.log('  ' + checks + ' checks');
})().catch((e) => { console.error(e); { process.exitCode = 1; }; });
