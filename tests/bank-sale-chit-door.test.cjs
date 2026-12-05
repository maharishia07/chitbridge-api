#!/usr/bin/env node
// @type: unit
// @guard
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
const bankOnce = require('../lib/bank-line-once'); /* a static require, so the trace graph sees which test reaches the module */
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };
const FP = 'a1b2c3d4e5f60718293a4b5c';
const HOOKS = { DOCUMENTS: { invoice: { prefix: 'INV' } }, nextSequence: async () => 7, numberOf: ({ prefix, sequence }) => prefix + '-' + String(sequence).padStart(4, '0'), giveBackNumber: async () => {} };
const send = (business, purpose) => ({ body: { purpose: purpose || 'invoice', business_json: business } });
const state = { sender_id: 'seller-1', client_ref: 'bank:' + FP + '-4' };
const res = { locals: {}, once() {} };
const none = async () => null; /* no earlier bill on this bank line */
(async () => {
  await ok('a bank-line sale with no bill_no is numbered from the series, in AU where the format rule is not verified', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } });
    const step = railNumberStep(async () => 'AU', async () => null, HOOKS, none);
    await step(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'INV-0007');
    assert.strictEqual(req.body.business_json.printed_as, 'INV-0007');
    assert.strictEqual(req.body.business_json.number_assigned.verified, false, 'recorded as assigned and unverified');
    assert.strictEqual(req.body.business_json.number_assigned.source, 'series');
  });
  await ok('a bank-line bill with a TYPED number in an unverified country is not judged or changed', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', bill_no: 'X-1' });
    await railNumberStep(async () => 'AU', async () => null, HOOKS, none)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'X-1');
    assert.strictEqual(req.body.business_json.number_assigned, undefined);
  });
  await ok('the Bank sheet sends the sale as a counter bill (purpose order): numbered too, from the invoice series', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } }, 'order');
    await railNumberStep(async () => 'AU', async () => null, HOOKS, none)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, 'INV-0007');
  });
  await ok('an order with NO bank_line is untouched', async () => {
    const req = send({ till: { id: 'C1' } }, 'order');
    await railNumberStep(async () => 'AU', async () => null, HOOKS, none)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, undefined);
  });
  await ok('a till bill with NO bank_line is still the till\'s own: nothing is assigned here', async () => {
    const req = send({ till: { id: 'C1' }, customer: { party_id: 'p1' } });
    await railNumberStep(async () => 'AU', async () => null, HOOKS, none)(state, req, res);
    assert.strictEqual(req.body.business_json.bill_no, undefined);
  });
  await ok('a bank_line that is not a bank ref does not turn a till bill into a bank sale (fails closed)', async () => {
    const req = send({ till: { id: 'C1' }, bank_line: 'free text' });
    await railNumberStep(async () => 'AU', async () => null, HOOKS, none)(state, req, res);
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
  await ok('bankSaleOf: true only for the Bank sheet bill (till BANK, a customer party, a valid bank ref)', async () => {
    const good = { till: { id: 'BANK' }, customer: { party_id: 'p1' }, bank_line: 'bank:' + FP + '-4' };
    assert.strictEqual(sourceRef.bankSaleOf(good), true);
    const bad = [null, {}, 'bank:' + FP + '-4', Object.assign({}, good, { bank_line: 'free text' }), Object.assign({}, good, { bank_line: 'bank:x' }), Object.assign({}, good, { till: { id: 'C1' } }), Object.assign({}, good, { till: undefined }), Object.assign({}, good, { customer: { name: 'x' } }), Object.assign({}, good, { customer: undefined })];
    for (const one of bad) assert.strictEqual(sourceRef.bankSaleOf(one), false, JSON.stringify(one));
  });
  await ok('SQL and JS read ONE shape: the chit door regex accepts exactly what bankLineOf accepts (a malformed bank:x counts in neither)', async () => {
    const sql = sourceRef.postedFromBankLineSql('je');
    const re = new RegExp(sql.match(/~ '(\^bank:[^']*)'/)[1]);
    for (const [ref, want] of [['bank:' + FP + '-4', true], ['bank:x', false], ['bank:9f8e7d:3', true], ['manual:bank:' + FP + '-4', false]]) assert.strictEqual(re.test(ref), want, ref);
    assert.ok(/till' ->> 'id' = 'BANK'/.test(sql) && /party_id/.test(sql) && /source_ref LIKE 'chit:%'/.test(sql), 'the chit door counts only the Bank sheet bill and is guarded by the chit: prefix');
  });
  await ok('a verified country (IN) with a bank_line and a blank number takes the rail path unchanged: no assigned-unverified note', async () => {
    const req = send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } }, 'order');
    await railNumberStep(async () => 'IN', async () => null, HOOKS, none)(state, req, res);
    assert.strictEqual(req.body.business_json.number_assigned, undefined);
  });
  await ok('one bank line, one sale: a second bill from the same bank line under another client_ref is refused 409 BANK_LINE_TAKEN, nothing numbered', async () => {
    const req = Object.assign(send({ till: { id: 'BANK' }, bank_line: 'bank:' + FP + '-4', customer: { party_id: 'p1' } }, 'order'), { headers: {}, id: 'req-1', method: 'POST', originalUrl: '/api/chits/send', get() { return undefined; } });
    assert.strictEqual(typeof bankOnce.bankLineTaken, 'function');
    const answers = { locals: {}, once() {}, headersSent: false, status(code) { this.statusCode = code; return this; }, set() { return this; }, type() { return this; }, json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; }, end() { return this; } };
    const taken = await railNumberStep(async () => 'AU', async () => null, HOOKS, async () => ({ chit_id: 'earlier' }))(state, req, answers);
    assert.ok(taken !== undefined || answers.statusCode === 409, 'the step answered the refusal');
    assert.strictEqual(answers.locals.code, 'BANK_LINE_TAKEN');
    assert.strictEqual(req.body.business_json.bill_no, undefined, 'nothing was numbered');
  });
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
