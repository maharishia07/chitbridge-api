// @guard
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
/**
 * tests/error-defence-proofs4-1218.test.cjs — MORE CODES NO ROUTE REACHES, EACH RAISED BY ITS OWN FUNCTION (error capture, lane error-capture-1218b; ATHI-DECISIONS item 8). Fourth file of the set.
 * The database is a stub; nothing is read or written. books-payment-advice.partyItems is stubbed BEFORE lib/books loads, so books' own binding is the stub.
 *   DEBIT_NOTE_TOO_BIG (books settleOnNamedBill: a debit note the bill cannot take, owner side → refused) · BOOKS_NOT_FOUND (books-bill-ref heldBill: no such bill of the party)
 *   PACK_NO_FILE (GET /packs/:id/file on a pack with no stored file → 409)
 * It goes red when: an inner check stops refusing, or its code or status changes.
 * CARD      28-platform-and-operations/api-standard
 */
const assert = require('assert');
let n = 0;
const reply = () => ({ code: null, body: null, locals: {}, status(c) { this.code = c; return this; }, set() { return this; }, setHeader() { return this; }, json(b) { this.body = b; return this; } });

(async () => {
  require('../lib/books-payment-advice').partyItems = async () => [];
  const Books = require('../lib/books');
  const stub = { query: async () => ({ rows: [] }) };

  /* DEBIT_NOTE_TOO_BIG: the bill is open for 100 minor, the books' confirm says no */
  const restore = [];
  const patch = (obj, key, value) => { restore.push([obj, key, obj[key]]); obj[key] = value; };
  patch(require('../lib/books-store'), 'lockParty', async () => {});
  patch(require('../lib/books-debit-check'), 'openOf', () => 100);
  patch(require('../lib/books-bill-ref'), 'shownBill', async () => 'bill B-1');
  try {
    const receivables = { confirmItems: () => ({ ok: false, why: 'the note is above what the bill owes' }) };
    await assert.rejects(() => Books.settleOnNamedBill(stub, 'e', { owner: true, type: 'purchase_return', against_ref: 'B-1' }, { receivables, line: { party_id: 'p', account_id: 'a', currency: 'AUD' }, signed: -5000, id: 'i1', extra: {}, docDate: '2026-01-02', made: [], rows: [] }), (e) => e.code === 'DEBIT_NOTE_TOO_BIG' && e.refused === true); n++;
  } finally { restore.reverse().forEach(([obj, key, was]) => { obj[key] = was; }); }

  /* BOOKS_NOT_FOUND: a bill number no bill of this party carries */
  await assert.rejects(() => require('../lib/books-bill-ref').heldBill(stub, 'e', { against_ref: '', party: 'p', status: 'disputed' }, { account_id: 'a' }), (e) => e.code === 'BOOKS_NOT_FOUND' && e.refused === true); n++;

  /* PACK_NO_FILE: the route's own handler, the pack read stubbed to "found, nothing stored" */
  const pack = require('../lib/books-pack'), was = pack.download;
  pack.download = async () => ({ found: true, stored: false });
  try {
    const router = require('../routes/books');
    const layer = router.stack.find((item) => item.route && item.route.path === '/packs/:id/file' && item.route.methods.get);
    assert.ok(layer, 'the pack file route exists'); n++;
    const handler = layer.route.stack[layer.route.stack.length - 1].handle, said = reply();
    await handler({ params: { id: '00000000-0000-4000-8000-0000000000aa' }, identity: { identity_id: 'e' }, id: 'r1', headers: {}, query: {} }, said);
    assert.deepStrictEqual([said.code, said.body && said.body.code], [409, 'PACK_NO_FILE']); n++;
  } finally { pack.download = was; }
  console.log(n + ' passed, 0 failed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
