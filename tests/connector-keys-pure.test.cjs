// @guard
'use strict';
/**
 * tests/connector-keys-pure.test.cjs — pins the pure parts of the connector doors (no database):
 *   · lib/connectors-gates.js hashKey is the sha256 hex of the key (only the hash is stored) · hasConnector is true only for an array holding 'connector'
 *   · lib/erp-receipt.js identityOf before b852 (keyed false): the payload hash only, and null when hashFallback is off (an ingest event)
 *   · keyed with hashFallback off: a header key or a doc_ref still identifies, no key is null · doc_type is part of the doc_ref key (an invoice and a credit note numbered alike are two documents)
 *   · the one stale limit is a positive number of minutes
 */
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
process.env.DATABASE_URL = process.env.DATABASE_URL || '';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'connector-keys-pure';
const G = require(path.join(__dirname, '..', 'lib', 'connectors-gates'));
const R = require(path.join(__dirname, '..', 'lib', 'erp-receipt'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message)); } };

t('hashKey is the sha256 hex of the key', () => assert.strictEqual(G.hashKey('abc'), crypto.createHash('sha256').update('abc').digest('hex')));
t('hasConnector: only an array holding connector', () => {
  assert.strictEqual(G.hasConnector(['connector', 'x']), true);
  for (const v of [null, undefined, [], ['till'], 'connector', { connector: true }]) assert.strictEqual(G.hasConnector(v), false);
});
t('identityOf before b852 keys on the payload hash, null with no fallback', () => {
  assert.deepStrictEqual(R.identityOf({ keyed: false, idempotencyKey: 'k', docRef: 'R', payloadHash: 'h' }), { column: 'payload_hash', value: 'h', source: 'hash' });
  assert.strictEqual(R.identityOf({ keyed: false, payloadHash: 'h', hashFallback: false }), null);
});
t('identityOf keyed, no hash fallback: header and doc_ref identify, nothing is null', () => {
  assert.strictEqual(R.identityOf({ keyed: true, idempotencyKey: 'k', payloadHash: 'h', hashFallback: false }).source, 'header');
  assert.strictEqual(R.identityOf({ keyed: true, docType: 'invoice', docRef: 'R', payloadHash: 'h', hashFallback: false }).source, 'doc_ref');
  assert.strictEqual(R.identityOf({ keyed: true, payloadHash: 'h', hashFallback: false }), null);
});
t('doc_type is part of the doc_ref key; the header key is hashed, never stored raw', () => {
  const a = R.identityOf({ keyed: true, docType: 'invoice', docRef: 'N1', payloadHash: 'h' }).value;
  const b = R.identityOf({ keyed: true, docType: 'credit_note', docRef: 'N1', payloadHash: 'h' }).value;
  assert.notStrictEqual(a, b);
  const h = R.identityOf({ keyed: true, idempotencyKey: 'secret-key', payloadHash: 'h' }).value;
  assert.ok(h.startsWith('h:') && !h.includes('secret-key') && h === 'h:' + R.sha256('secret-key'));
});
t('the stale limit is a positive number of minutes', () => assert.ok(R.PENDING_STALE_MINUTES > 0));
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
