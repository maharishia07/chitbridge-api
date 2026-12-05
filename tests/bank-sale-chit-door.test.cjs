#!/usr/bin/env node
// @type: unit
/**
 * tests/bank-sale-chit-door.test.cjs — B2 (laneBankAnswers, 5 Dec 2026): a customer sale raised from a bank line is a counter-style bill through POST /chits/send with business_json.bank_line 'bank:<fp>-<n>'.
 * Contract: (1) the rail number step numbers such a bill (blank bill_no) from the seller's series, exactly like a rail invoice, while a plain till bill with no bank_line stays the till's own (never numbered here);
 *           (2) the chit door is a FOURTH bank-source door: the entry keeps source_ref chit:<id>, the bank line rides in on the chit and reads as the same line the other doors name.
 * OWNS      the offline guard of lib/rail-invoice-number.js bankSale and the chit door of lib/bank-source-ref.js.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const sourceRef = require('../lib/bank-source-ref');
const { railNumberStep } = require('../lib/rail-invoice-number');
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };
const FP = 'a1b2c3d4e5f60718293a4b5c';
const HOOKS = { DOCUMENTS: { invoice: { prefix: 'INV' } }, nextSequence: async () => 7, numberOf: ({ prefix, sequence }) => prefix + '-' + String(sequence).padStart(4, '0'), giveBackNumber: async () => {} };
const send = (business, purpose) => ({ body: { purpose: purpose || 'invoice', business_json: business } });
const state = { sender_id: 'seller-1', client_ref: 'bank:' + FP + '-4' };
const res = { locals: {}, once() {} };
(async () => {
  await ok('a bank-line sale with no bill_no is numbered from the series, in AU where the format rule is not verified', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } });
    const step = railNumberStep(async () => 'AU', async () => null, HOOKS);
    await step(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'INV-0007');
    assert.strictEqual(req.body.business_json.printed_as, 'INV-0007');
    assert.strictEqual(req.body.business_json.number_assigned.verified, false, 'recorded as assigned and unverified');
    assert.strictEqual(req.body.business_json.number_assigned.assigned, 'series');
  });
  await ok('a bank-line bill with a TYPED number in an unverified country is not judged or changed', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', bill_no: 'X-1' });
    await railNumberStep(async () => 'AU', async () => null, HOOKS)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'X-1');
    assert.strictEqual(req.body.business_json.number_assigned, undefined);
  });
  await ok('the Bank sheet sends the sale as a counter bill (purpose order): numbered too, from the invoice series', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } }, 'order');
    await railNumberStep(async () => 'AU', async () => null, HOOKS)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'INV-0007');
  });
  await ok('an order with NO bank_line is untouched', async () => {
    const req = send({ till: { id: 'C1' } }, 'order');
    await railNumberStep(async () => 'AU', async () => null, HOOKS)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, undefined);
  });
  await ok('a till bill with NO bank_line is still the till\'s own: nothing is assigned here', async () => {
    const req = send({ till: { id: 'C1' }, customer: { party_id: 'p1' } });
    await railNumberStep(async () => 'AU', async () => null, HOOKS)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, undefined);
  });
  await ok('a bank_line that is not a bank ref does not turn a till bill into a bank sale (fails closed)', async () => {
    const req = send({ till: { id: 'C1' }, bank_line: 'free text' });
    await railNumberStep(async () => 'AU', async () => null, HOOKS)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, undefined);
  });
  await ok('the chit door: source_ref chit:<id> plus the chit\'s bank_line reads as the statement line', async () => {
    const line = sourceRef.bankLineOf('chit:7f3a0c52-1111-4222-8333-944455556666', 'bank:' + FP + '-4');
    assert.deepStrictEqual(line, { fingerprint: FP, place: 4 });
    assert.strictEqual(sourceRef.bankRefIn('chit:7f3a0c52-1111-4222-8333-944455556666', 'bank:' + FP + '-4'), 'bank:' + FP + '-4');
    assert.strictEqual(sourceRef.bankLineOf('chit:7f3a0c52-1111-4222-8333-944455556666', null), null, 'a chit with no bank line is no bank entry');
  });
  await ok('the SQL names the chit door beside the pay: door (one statement of "sourced by a bank line")', async () => {
    const sql = sourceRef.postedFromBankLineSql('je');
    assert.ok(/FROM chit_header bch/.test(sql) && /business_json ->> 'bank_line' LIKE 'bank:%'/.test(sql));
    assert.ok(/books_payment bpay/.test(sql));
  });
  await ok('bankSaleOf: true only for a valid bank ref (the figure is the gross whatever the shop price setting says)', async () => {
    assert.strictEqual(sourceRef.bankSaleOf({ bank_line: 'bank:' + FP + '-4' }), true);
    for (const bad of [null, {}, { bank_line: 'free text' }, { bank_line: 'bank:xyz-1' }, 'bank:' + FP + '-4']) assert.strictEqual(sourceRef.bankSaleOf(bad), false, JSON.stringify(bad));
  });
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
