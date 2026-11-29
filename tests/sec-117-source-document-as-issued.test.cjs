#!/usr/bin/env node
// @type: unit
/**
 * sec-117-source-document-as-issued.test.cjs — P1-4 (walk AU-R5, 28 Nov 2026): the auditor reads the SOURCE DOCUMENT as it was ISSUED: the owner's answer and the auditor's answer are the same on every issued field
 * (amount, tax, party, document date, lines, files); only what the grant excludes is cut (who else holds it, read marks, internal history and notes, another entity's id).
 * OWNS the proof of books-evidence.sourceView / SOURCE_KEEP / SOURCE_HEADER_KEEP against a full owner answer (the shape of a counter bill on credit, GET /api/chits/:id). A needed field cut, or an excluded one let through, fails here.
 * CALLED BY CI. No database, no network. CARD 04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const ev = require('../lib/books-evidence');

const SHOP = '11111111-1111-4111-8111-111111111111', CHIT = '22222222-2222-4222-8222-222222222222', BUYER = '33333333-3333-4333-8333-333333333333', ACTOR = '44444444-4444-4444-8444-444444444444';
const money = { net: 220, tax: 20, gross: 220, total: 220, bridge: { ok: true, lines: [{ line: 0, net_minor: 22000, tax_minor: 2000, gross_minor: 22000, total_minor: 22000, taxable_minor: 20000 }] } };
/** the owner's answer to GET /api/chits/:id for a counter bill on credit, with everything the route can carry */
const owner = {
  header: {
    header_id: 'h1', chit_id: CHIT, entity_id: SHOP, sender_entity_id: SHOP, sender_entity_bridge_id: 'CBSHOP', sender_entity_display_name: 'Banksia Corner Cafe', created_by_actor_id: ACTOR, created_by_actor_display_name: 'Till 1',
    all_recipients: [{ role: 'sender', bridge_id: 'CBSHOP', entity_id: SHOP, display_name: 'Banksia Corner Cafe' }, { role: 'receiver', bridge_id: 'CBBUY', entity_id: BUYER, display_name: 'Harbour Cafe Pty Ltd' }],
    purpose: 'order', auto_subject: 'Order from Banksia Corner Cafe - 2026-11-29', manual_subject: 'Counter sale S9', chit_ref: CHIT, previous_chit_id: null, created_at: '2026-11-28T13:10:26.451Z', sent_at: '2026-11-28T13:10:26.451Z',
    schema_version: '1', schema_id: 's', role: 'Sent', direction: 'out', currency_code: 'AUD', currency_source: 'shop', summary_json: { money, currency_code: 'AUD' },
    business_json: { till: { id: 'C2' }, bill_no: 'S9', billed_at: '2026-10-12T01:30:00.000Z', customer: { name: 'Harbour Cafe Pty Ltd', party_id: 'p1' }, payment: { mode: 'On credit', paid: 220 }, invoice: { ValDtls: { AssVal: 200, TaxVal: 20, TotInvVal: 220 } } }
  },
  detail: { detail_type: 'order', line_item_count: 1, total_value: '220.00', currency_code: 'AUD', line_items: [{ seq: 10, unit: 'piece', price: 220, total: 220, quantity: 1, gst_rate: 10, particulars: 'Catering, office event' }] },
  bill_total: { total: 220, agree: true, source: 'invoice', currency_code: 'AUD' }, attachments: [{ id: 'f1', filename: 'bill.pdf' }], amendments: [], amendments_migrated: false, doc: 'bill_issued', order_billed: null, live_set: [], lines_from: 'detail', line_delivery: [], delivery_summary: null,
  /* what the grant excludes */
  participants: [{ entity_id: BUYER, display_name: 'Harbour Cafe Pty Ltd', read_at: '2026-11-29T00:00:00Z', current_status: 'pending' }], state_log: [{ action: 'read', detail: 'internal note: chase this' }], bill_private: true, books_wait: { why: 'x' }, actions: { accept: { ok: true } }
};
const fresh = () => JSON.parse(JSON.stringify(owner));
const seen = ev.sourceView(fresh(), SHOP);
const pick = (answer, keys) => Object.fromEntries(keys.map((key) => [key, answer[key]]));

/* 1. the issued fields are IDENTICAL to the owner's: amount, tax, party, document date, lines, files */
const ISSUED_HEADER = ['chit_id', 'sender_entity_bridge_id', 'sender_entity_display_name', 'purpose', 'auto_subject', 'manual_subject', 'created_at', 'sent_at', 'schema_version', 'role', 'direction', 'currency_code', 'summary_json', 'business_json'];
const ISSUED_TOP = ['detail', 'bill_total', 'attachments', 'amendments', 'amendments_migrated', 'doc', 'order_billed', 'live_set', 'lines_from', 'line_delivery', 'delivery_summary'];
assert.deepStrictEqual(pick(seen.header, ISSUED_HEADER), pick(owner.header, ISSUED_HEADER), 'the header facts as issued');
for (const key of ISSUED_TOP) assert.deepStrictEqual(seen[key], owner[key], key + " is the owner's");
assert.strictEqual(seen.header.summary_json.money.total, 220, 'the amount');
assert.strictEqual(seen.header.summary_json.money.tax, 20, 'the tax');
assert.strictEqual(seen.header.business_json.customer.name, 'Harbour Cafe Pty Ltd', 'the party');
assert.strictEqual(seen.header.business_json.billed_at, '2026-10-12T01:30:00.000Z', 'the document date (not the day the chit was opened)');
assert.strictEqual(seen.detail.line_items[0].price, 220, 'the line price');
assert.strictEqual(seen.bill_total.total, 220);
const sides = (answer) => answer.header.all_recipients.map((side) => [side.role, side.display_name, side.bridge_id]);
assert.deepStrictEqual(sides(seen), sides(owner), 'both sides of the document by name');

/* 2. the grant's exclusions: nobody else's id, no read marks, no history, no notes, no actions */
assert.deepStrictEqual(seen.header.all_recipients.map((side) => side.entity_id), [SHOP, undefined], "only the client's own entity id is named");
for (const gone of ['participants', 'state_log', 'bill_private', 'books_wait']) assert.strictEqual(seen[gone], undefined, gone + ' is cut');
for (const gone of ['entity_id', 'sender_entity_id', 'created_by_actor_id', 'created_by_actor_display_name', 'header_id', 'chit_ref', 'previous_chit_id']) assert.strictEqual(seen.header[gone], undefined, gone + ' is cut');
assert.deepStrictEqual(seen.actions, {});
assert.strictEqual(seen.read_only, true);
const text = JSON.stringify(seen);
for (const secret of [BUYER, ACTOR, 'read_at', 'internal note']) assert.ok(!text.includes(secret), 'nothing of ' + secret + ' in the auditor answer');
assert.strictEqual(ev.sourceView(fresh()).header.all_recipients.some((side) => side.entity_id), false, 'with no member named, no entity id at all');

/* 3. MUTATION: a needed field cut from an allow-list makes the equality fail */
assert.strictEqual(ev.SOURCE_HEADER_KEEP.has('all_recipients'), false, 'all_recipients is rebuilt by recipientsView, never copied whole');
for (const [set, key, top] of [[ev.SOURCE_HEADER_KEEP, 'business_json', false], [ev.SOURCE_HEADER_KEEP, 'summary_json', false], [ev.SOURCE_KEEP, 'detail', true], [ev.SOURCE_KEEP, 'bill_total', true], [ev.SOURCE_KEEP, 'doc', true]]) {
  set.delete(key);
  const cutDown = ev.sourceView(fresh(), SHOP);
  set.add(key);
  assert.throws(() => assert.deepStrictEqual(top ? cutDown[key] : cutDown.header[key], top ? owner[key] : owner.header[key]), key + ' cut -> the equality fails');
}
console.log('sec-117-source-document-as-issued: ok · 1 checks'); /* the guards runner reads the last "<n> checks" */
