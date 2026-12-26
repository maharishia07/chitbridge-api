// @type: unit
// @guard
'use strict';
/** tests/ord-107-confirmation.test.cjs - ORD-107: the confirmation of my own earlier acceptance is written although the order was cancelled meanwhile; an acceptance that confirms nothing of mine
 *  stays refused. Through lib/chit-proposal receiveDecision and the real lib/amend record; fake reads, the rail's closed question answers "cancelled". A file of its own: chit-proposals is at its size limit.
 *  CARD 01-rail-core-the-chit/status-the-one-status-writer */
const assert = require('assert');

const BUYER = 'aaaaaaaa-1111-4111-8111-111111111111';
const SELLER = 'bbbbbbbb-2222-4222-8222-222222222222';
const CHIT = 'cccccccc-3333-4333-8333-333333333333';
const LINE = 'dddddddd-4444-4444-8444-444444444444';

let round;
const written = [];
const head = () => ({
  sender_entity_id: BUYER, purpose: 'order', business_json: {}, summary_json: {},
  all_recipients: [{ entity_id: BUYER, role: 'sender' }, { entity_id: SELLER, role: 'receiver' }]
});
const query = async (sql) => {
  const s = sql.replace(/\s+/g, ' ');
  if (/INSERT INTO chit_line_amendment/.test(s)) written.push(1);
  const rows = /FROM chit_proposal/.test(s) ? [round] : /FROM chit_header/.test(s) ? [head()] : /FROM chit_detail/.test(s) ? [{ line_items: [{ line_id: LINE, particulars: 'Rice', quantity: 8, unit: 'kg', price: 100 }] }] : [];
  return { rows, rowCount: /^UPDATE chit_proposal SET/.test(s) ? 1 : rows.length }; /* the claim on an open round takes its row */
};
const tx = { query };
const db = require.resolve('../db');
require.cache[db] = {
  id: db, filename: db, loaded: true,
  exports: { query, pool: { query }, withEntity: async (id, fn) => fn(tx), withTransaction: async (fn) => fn(tx), onEntity: async (id, given, fn) => fn(tx), readBatch: async () => [], trySavepoint: async (c, fn) => fn(c) }
};
const rail = require('../lib/rail-status');
rail.refuseClosed = async () => {
  throw Object.assign(new Error('This order was cancelled.'), { status: 409, refused: true, code: 'ORDER_WITHDRAWN' });
};
require('../lib/ctpaddress').resolve = async (id) => ({ entity_id: id, local: false });
const schema = require('../lib/schema');
schema.hasTable = async () => true;
schema.hasColumn = async () => false;
const proposals = require('../lib/chit-proposal');

const offer = () => ({
  proposal_id: 'eeeeeeee-5555-4555-8555-555555555555', chit_id: CHIT, from_entity_id: SELLER, kind: 'offer', round: 2, status: 'proposed', decided_at: new Date().toISOString(),
  edits: [{ line_index: 0, line_id: LINE, line: { particulars: 'Rice', quantity: 8, unit: 'kg', price: 90 }, reason_code: 'other', reason: 'agreed' }]
});
const arrives = (localId, remoteId) => proposals.receiveDecision(localId, { identity_id: remoteId, bridge_id: 'x', display_name: 'the other side' }, CHIT, { proposal_id: round.proposal_id, decision: 'accept', by_name: 'the other side' });

(async () => {
  /* the buyer accepted and is waiting; the order was then cancelled; the seller's confirmation arrives */
  round = offer();
  const applied = await arrives(BUYER, SELLER);
  assert.strictEqual(applied.applied, true, 'the confirmation was not applied');
  assert.strictEqual(written.length, 1, 'the agreed price was not written');
  /* at the proposer, the buyer's acceptance confirms nothing of the seller's own: refused, nothing written */
  round = Object.assign(offer(), { decided_at: null });
  await assert.rejects(arrives(SELLER, BUYER), (e) => e.status === 409 && e.code === 'ORDER_WITHDRAWN');
  assert.strictEqual(written.length, 1, 'something was written');
  console.log('ord-107-confirmation: 4 checks ok');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
