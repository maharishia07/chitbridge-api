#!/usr/bin/env node
// @type: unit
/**
 * tests/firmseat-right-store.test.cjs - REQ-FIRM-SEAT-WRONG-DOCUMENT item 3: an accountant working in client B whose page carries client A's id is refused on EVERY firm write door, and nothing is changed.
 *
 * OWNS      the proof that the stale-page test (lib/right-store) sits in front of every write a firm seat makes into a client's books: statement files, marks, sign-off, events, payments, undo, re-open, evidence.
 *           Refused 409 STORE_MISMATCH in the one error shape, BEFORE the grant look (no look, no transaction, no write). The same request carrying B's id (or no id) still reaches the look.
 * Run: node tests/firmseat-right-store.test.cjs · MIN unit-per-rule · refusal-path · fail-closed (a stale page is refused, never passed on; where the id is required, none carried is refused too)
 * CALLED BY CI (unit). No database; the grant store is stubbed and counts the looks. CARD 04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rs_test_secret_at_least_32_chars_padding_xx';
const path = require('path');
const assert = require('assert');
const API = path.join(__dirname, '..');
const storePath = require.resolve(path.join(API, 'lib', 'books-grant.js'));
const real = require(storePath);
let looks = 0; /* every look is a log row and a transaction: a refused stale page makes none */
require.cache[storePath].exports = Object.assign({}, real, { liveRoleOf: async () => 'adviser', look: async () => { looks++; return { allowed: false, grant: null, outcome: 'no_grant', status: 403, code: 'BOOKS_GRANT_NONE', words: 'No access has been given for these books.' }; } });
const A = require(path.join(API, 'middleware', 'books-grant.js'));
const registry = new Set(JSON.parse(require('fs').readFileSync(path.join(API, 'docs', 'error-codes.json'), 'utf8')).codes.map((row) => row.code));

const BOOK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOOK_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const firm = '11111111-1111-4111-8111-111111111111';
const accountant = { identity_id: '2a', access_level: 'editor', can_see_costs: false, parent_entity_id: firm, identity_type: 'actor', whole_entity: true };
const DOORS = [['POST', '/bank/statement-files'], ['POST', '/bank/marks'], ['POST', '/bank/statements'], ['POST', '/events'], ['POST', '/payments'], ['POST', '/bank/statements/9f1c2d3e-0000-4000-8000-000000000001/undo'], ['POST', '/bank/statements/3/reopen'], ['POST', '/evidence']];

function drive(method, url, headers, body) {
  const gate = A.frontOf(Object.assign((req, res, next) => { req.identity = Object.assign({}, accountant); next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id }));
  const req = { headers: Object.assign({ 'x-books-for': BOOK_B, 'x-books-role': 'adviser' }, headers || {}), method, path: url, url, originalUrl: '/api/books' + url, baseUrl: '/api/books', query: {}, body: body || {}, id: 'r1' };
  const out = {};
  const res = { status(c) { out.status = c; return this; }, set() { return this; }, setHeader() {}, type() { return this; }, json(b) { out.body = b; return this; }, send(b) { out.body = b; return this; }, end() { return this; } };
  res.req = req;
  return new Promise((resolve) => { gate(req, res, () => { out.nexted = true; resolve(out); }); setTimeout(() => resolve(out), 150); });
}
let pass = 0; let fail = 0;
const t = async (name, fn) => { try { looks = 0; await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).split('\n')[0]); } };

(async () => {
  console.log('\nfirm seat · the right store on every firm write door (offline)');
  for (const [method, url] of DOORS) {
    await t(`${method} ${url}: working in B, header says A -> 409 STORE_MISMATCH, no look, nothing changed`, async () => {
      const out = await drive(method, url, { 'x-books-store': BOOK_A });
      assert.strictEqual(out.status, 409);
      assert.strictEqual(out.body.code, 'STORE_MISMATCH');
      assert.ok(out.body.detail && /Nothing was saved/.test(out.body.detail), 'the words say nothing was saved');
      assert.ok(!/aaaaaaaa/i.test(JSON.stringify(out.body)), 'the other client is never named');
      assert.ok(!out.nexted, 'the handler was not reached');
      assert.strictEqual(looks, 0, 'no look, so no log row and no transaction');
    });
  }
  await t('a body store_id is NOT this door on a books write (only books-actions carries one): it reaches the look', async () => {
    await drive('POST', '/events', {}, { store_id: BOOK_A });
    assert.strictEqual(looks, 1);
  });
  await t('no books contract but books-actions names a store_id body key (so the body fallback can never refuse another meaning)', async () => {
    const holders = ['books-contract', 'books-grants-contract', 'books-may-contract', 'books-actions-contract'].filter((name) => /["']store_id["']/.test(JSON.stringify(require(path.join(API, 'lib', name + '.js')).OPERATIONS || {}, (k, v) => (typeof v === 'function' ? undefined : v))));
    assert.deepStrictEqual(holders, ['books-actions-contract']);
  });
  await t('case and spaces in the id do not slip past', async () => {
    const out = await drive('POST', '/bank/marks', { 'x-books-store': ' ' + BOOK_A.toUpperCase() + ' ' });
    assert.strictEqual(out.status, 409);
  });
  await t('the right store (B on B) reaches the grant look as before', async () => {
    await drive('POST', '/bank/statement-files', { 'x-books-store': BOOK_B.toUpperCase() });
    assert.strictEqual(looks, 1);
  });
  await t('no store id carried: unchanged, the grant row decides (the look is made)', async () => {
    await drive('POST', '/bank/statement-files', {});
    assert.strictEqual(looks, 1);
  });
  await t('the owner on their own books (no X-Books-For) carrying a store_id is not this door', async () => {
    const out = await drive('POST', '/events', { 'x-books-for': '' }, { store_id: BOOK_A });
    assert.ok(!out.status || out.status !== 409);
  });
  await t('a READ with a stale id is not this door (GET passes to the look)', async () => {
    await drive('GET', '/bank/log', { 'x-books-store': BOOK_A });
    assert.strictEqual(looks, 1);
  });
  await t('fail closed: where the id is required (books-actions), none carried is refused; a wrong one is refused; the right one passes', async () => {
    const rs = require(path.join(API, 'lib', 'right-store.js'));
    assert.strictEqual(rs.mismatch({ headers: {}, body: {} }, BOOK_B, true), true);
    assert.strictEqual(rs.mismatch({ headers: {}, body: { store_id: BOOK_A } }, BOOK_B, true), true);
    assert.strictEqual(rs.mismatch({ headers: {}, body: { store_id: BOOK_B } }, BOOK_B, true), false);
    assert.strictEqual(rs.refusal().status, 409);
  });
  await t('a header-only GET gets no validator chain (the firm headers are documentation, not input)', async () => {
    const books = require(path.join(API, 'lib', 'books-contract.js'));
    const headerOnly = Object.keys(books.OPERATIONS).filter((key) => key.startsWith('GET ') && !books.OPERATIONS[key].requestBody && (books.OPERATIONS[key].parameters || []).length > 0 && books.OPERATIONS[key].parameters.every((param) => param.in === 'header'));
    assert.ok(headerOnly.length >= 5, 'found ' + headerOnly.length + ' header-only reads');
    headerOnly.forEach((key) => assert.ok(books.checked(key.replace('/api/books', '')).length <= 1, key + ' has a validator chain'));
  });
  await t('the books router asks the one kit test, not its own copy of it', async () => {
    const source = require('fs').readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
    assert.ok(/readsInput\(operation\)/.test(source) && !/operation\.parameters \|\|/.test(source), 'routes/books.js must use contract-kit readsInput');
  });
  await t('the code is in the register (one error shape)', async () => {
    assert.ok(registry.has('STORE_MISMATCH'));
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
