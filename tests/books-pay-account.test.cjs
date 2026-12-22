#!/usr/bin/env node
// @guard
// @type: unit
/**
 * books-pay-account.test.cjs — BANK-SECOND-ACCOUNT-1: the ledger a payment settles in, the pure half (no database).
 *
 * OWNS      settledIn's refusals (not a ledger code, b960 not run, unknown / group / switched-off / other-currency account) and sameAccount's reading of NULL as the ledger the mode's role resolves to;
 *           and the three places that must carry the account to the engine: paymentEvent (account), refundEvent via journalOf (account_code in place of the mode's role), insertPayment (account_code column, only when named).
 * CALLED BY scripts/guards-discover.cjs · CI. The posted lines on a real database are tests/bank-second-account.realstack.cjs (a booked box).
 * FLOW      stubbed schema + store ──▶ settledIn / sameAccount ──▶ source reads of books.js, books-pay-side.js, books-store.js
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * MUTATION  drop `account: payment.account_code` from paymentEvent, or the account_code term of journalOf, and the source checks fail; read first.account_code as always-equal in sameAccount and the replay checks fail.
 */
'use strict';
let checks = 0;
const assert = new Proxy(require('assert'), { get: (target, key) => (typeof target[key] === 'function' ? (...given) => { checks++; return target[key](...given); } : target[key]) }); /* every assertion counts: the guard runner reads the last "<n> checks" */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let ready = true;
const accounts = [
  { code: '1500', role: 'bank', is_group: false, active: true, currency: null },
  { code: '1510', role: null, is_group: false, active: true, currency: 'AUD' },
  { code: '1400', role: null, is_group: true, active: true, currency: null },
  { code: '1520', role: null, is_group: false, active: false, currency: null },
  { code: '1530', role: null, is_group: false, active: true, currency: 'USD' }
];
const stub = (file, exports) => { const id = require.resolve(path.join(root, 'lib', file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
stub('schema.js', { hasColumn: async () => ready });
stub('books-store.js', { accounts: async () => accounts });
stub('books.js', { packOf: () => ({ chart: { paymentModes: { bank: 'bank', cash: 'cash' } } }), settingOf: async () => ({}) });
const P = require(path.join(root, 'lib', 'books-pay-account.js'));
const refused = async (payment, code) => { try { await P.settledIn({}, 'e', payment); } catch (e) { assert.strictEqual(e.code, code, e.message); assert.ok(e.refused); return; } assert.fail('not refused: ' + JSON.stringify(payment)); };
(async () => {
  assert.strictEqual(await P.settledIn({}, 'e', { currency: 'AUD' }), null, 'no account named: null, the mode\'s role as before');
  assert.strictEqual(await P.settledIn({}, 'e', { currency: 'AUD', account: ' 1510 ' }), '1510');
  await refused({ currency: 'AUD', account: 'a b' }, 'BANK_ACCOUNT_INVALID');
  await refused({ currency: 'AUD', account: '9999' }, 'BANK_ACCOUNT_INVALID');
  await refused({ currency: 'AUD', account: '1400' }, 'BANK_ACCOUNT_INVALID');
  await refused({ currency: 'AUD', account: '1520' }, 'BANK_ACCOUNT_INVALID');
  await refused({ currency: 'AUD', account: '1530' }, 'BANK_ACCOUNT_INVALID');
  ready = false;
  await refused({ currency: 'AUD', account: '1510' }, 'BANK_ACCOUNT_NOT_READY');
  assert.strictEqual(await P.settledIn({}, 'e', { currency: 'AUD' }), null, 'before b960 a payment with no account is untouched');
  ready = true;
  /* replay: NULL stored = the ledger the mode's role resolves to (1500); a body that names no account is not held against the stored one */
  const same = (sent, first) => P.sameAccount({}, 'e', sent, first);
  assert.strictEqual(await same({ mode: 'bank' }, { mode: 'bank', account_code: '1510' }), true, 'no account sent: not held against it');
  assert.strictEqual(await same({ mode: 'bank', account: '1500' }, { mode: 'bank', account_code: null }), true, 'the role ledger by code equals a NULL row of mode bank');
  assert.strictEqual(await same({ mode: 'bank', account: '1510' }, { mode: 'bank', account_code: null }), false, 'another ledger under the same ref is another body');
  assert.strictEqual(await same({ mode: 'bank', account: '1500' }, { mode: 'bank', account_code: '1510' }), false);
  assert.strictEqual(await same({ mode: 'bank', account: '1510' }, { mode: 'bank', account_code: '1510' }), true);
  assert.strictEqual(await same({ mode: 'cash', account: '1500' }, { mode: 'cash', account_code: null }), false, 'a doubt (the mode resolves to no ledger here) is "not the same", the harmless 409');
  const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.ok(/account: payment\.account_code \|\| undefined/.test(src('lib/books.js')), 'paymentEvent hands the account to the engine');
  assert.ok(/payment\.account_code \|\| pack\.chart\.paymentModes\[/.test(src('lib/books-pay-side.js')), 'a refund posts to the named ledger, not the mode\'s role');
  assert.ok(src('lib/books-store.js').includes('created_by${named.column}'), 'insertPayment writes the column only when one is named');
  assert.ok(/settledIn\(handle, entity, payment\)/.test(src('lib/books.js')), 'recordPayment checks the account before it writes');
  assert.ok(/sameAccount\(handle, entity, sent, first\)/.test(src('lib/books-event-guard.js')), 'the replay compare reads the account');
  console.log('books-pay-account: ' + checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
