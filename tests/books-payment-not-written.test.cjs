'use strict';
// @guard
/* A payment insert that wrote nothing says "already there" ONLY for a row its reference holds, by hand: a hit on any other unique key leaves no such row, and that is an error, never a silent yes. */
const assert = require('assert');
const path = require('path');
const store = require(path.join(__dirname, '..', 'lib', 'books-store'));

const handle = (held) => ({ query: async (text) => ({ rows: /^\s*INSERT INTO books_payment/.test(text) ? [] : held }) });
const sent = { party_id: 'p', direction: 'in', amount_minor: 100, currency: 'AUD', mode: 'bank', received_at: '2026-09-20', client_ref: 'bank:0123456789abcdef01234567-1' };

(async () => {
  await assert.rejects(store.insertPayment(handle([]), 'e', sent), /was not written/, 'another unique key hit: an error');
  await assert.rejects(store.insertPayment(handle([]), 'e', Object.assign({}, sent, { client_ref: undefined })), /was not written/, 'no reference: nothing can hold it, an error');
  assert.deepStrictEqual(await store.insertPayment(handle([{ payment_id: 'first', mode: 'bank', tries: 1 }]), 'e', sent), { payment_id: 'first', duplicate: true }, 'the reference holds a row: that row');
  console.log('books-payment-not-written: 3 checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
