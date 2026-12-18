// @guard
'use strict';
/**
 * tests/movein-assumed-links-twin-1218.test.cjs — a reversal cancels the receipt that is still ON ACCOUNT (xero3 sit-grund 18 Dec 2026: 92 of 108 unpaired reversals had one; ATHI-DECISIONS 14).
 * CARD 14-accounting/move-in-from-xero-quickbooks
 * It goes red when: an on-account receipt of the same contact and exact amount does not cancel its reversal (or the reversal stays in `unpaired`) · a different amount, another contact, a receipt written AFTER the reversal, or a receipt more than 90 days earlier cancels ·
 *   one receipt cancels two reversals · a LINKED receipt is no longer taken first · the twin is still proposed as prepaid · excessOf (the return sentence) still counts a cancelled receipt
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0, seq = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const ev = (kind, party_id, ref, day, amount) => ({ kind, party_id, ref, day, amount, seq: seq++ });
const plan = (list) => Assumed.planAssumed(list, 'AUD');
const settledOf = (p) => p.settled.map((row) => [row.credit_ref, row.against_ref, row.amount_minor, row.rule]);

/* nothing open: the receipt stays on account, then is reversed */
const twin = plan([ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('unpay', 'A', 'U1', '2026-07-02', 5000)]);
eq([settledOf(twin), twin.onAccount, twin.unpaired, twin.reversed, twin.links], [[['P1', 'U1', 5000, 'u']], [], [], 1, []], '(a) the on-account twin and its reversal cancel; no invoice is linked');
eq(plan([ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('unpay', 'A', 'U1', '2026-07-01', 5000)]).settled.length, 1, '(a) the same day, receipt written first');

/* both ways: what must NOT cancel */
const stays = (list, what) => { const p = plan(list); eq([p.settled.length, p.unpaired.length], [0, 1], what); return p; };
eq(stays([ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('unpay', 'A', 'U1', '2026-07-02', 5001)], '(b) one minor unit off').onAccount.length, 1, '(b) the receipt stays on account');
stays([ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('unpay', 'B', 'U1', '2026-07-02', 5000)], '(c) another contact');
stays([ev('unpay', 'A', 'U1', '2026-07-01', 5000), ev('pay', 'A', 'P1', '2026-07-02', 5000)], '(d) a receipt written AFTER the reversal');
stays([ev('unpay', 'A', 'U1', '2026-07-01', 5000), ev('pay', 'A', 'P1', '2026-07-01', 5000)], '(d) the same day but written after');
stays([ev('pay', 'A', 'P1', '2026-01-01', 5000), ev('unpay', 'A', 'U1', '2026-04-02', 5000)], '(e) 91 days earlier: left for the owner');
eq(plan([ev('pay', 'A', 'P1', '2026-01-01', 5000), ev('unpay', 'A', 'U1', '2026-04-01', 5000)]).settled.length, 1, '(e) exactly 90 days still cancels');

/* one receipt cancels one reversal; the latest twin first */
const two = plan([ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('pay', 'A', 'P2', '2026-07-02', 5000), ev('unpay', 'A', 'U1', '2026-07-03', 5000), ev('unpay', 'A', 'U2', '2026-07-04', 5000), ev('unpay', 'A', 'U3', '2026-07-05', 5000)]);
eq([settledOf(two), two.unpaired.map((r) => r.ref), two.onAccount.length], [[['P2', 'U1', 5000, 'u'], ['P1', 'U2', 5000, 'u']], ['U3'], 0], '(f) each receipt once, the latest first; the third reversal has none');

/* a LINKED receipt is taken first, as before; the on-account one stays */
const first = plan([ev('inv', 'A', 'I1', '2026-07-01', 5000), ev('pay', 'A', 'P1', '2026-07-02', 5000), ev('pay', 'A', 'P0', '2026-06-01', 5000), ev('unpay', 'A', 'U1', '2026-07-03', 5000)]);
eq([settledOf(first), first.onAccount.map((r) => r.ref)], [[['P1', 'U1', 5000, 'u']], ['P0']], '(g) the linked receipt P1 (it paid I1) is cancelled first; the earlier on-account P0 stays');

/* the cancelled twin is no longer a prepaid proposal, and the return sentence no longer counts it */
const prep = plan([ev('pay', 'A', 'P1', '2026-07-01', 7000), ev('unpay', 'A', 'U1', '2026-07-02', 7000), ev('inv', 'A', 'I1', '2026-07-05', 7000)]);
eq([prep.prepaidProposals, prep.onAccount], [[], []], '(h) a cancelled receipt is not proposed as prepaid');
const period = { start: '2026-07-01', end: '2026-07-31' }, events = [ev('pay', 'A', 'P1', '2026-07-01', 5000), ev('unpay', 'A', 'U1', '2026-07-02', 5000), ev('pay', 'A', 'P2', '2026-07-03', 900)];
eq(Assumed.excessOf(events, 'AUD', period), { count: 1, minor: 900 }, '(i) excessOf counts only the receipt that still waits (the cancelled one leaves the return sentence)');
eq(Assumed.noteOf(twin), null, '(j) noteOf ignores the cancelled pair');
console.log('movein-assumed-links-twin-1218: ' + n + ' checks ok');
