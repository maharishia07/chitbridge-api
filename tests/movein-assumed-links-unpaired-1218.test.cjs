// @guard
'use strict';
/**
 * tests/movein-assumed-links-unpaired-1218.test.cjs — the two WORDS-ONLY outputs of planAssumed (O5 planner; the owner 18 Dec 2026).
 * CARD 14-accounting/move-in-from-xero-quickbooks
 * unpaired: a reversal that cancels no receipt of the contact · prepaidProposals: a receipt on an empty account + a LATER invoice of the same contact for exactly that amount.
 * It goes red when: a lone reversal is dropped silently · a cancelled receipt is also reported unpaired · a proposal crosses contacts, uses an earlier invoice or an unequal amount · one invoice is proposed twice · a proposal names a receipt not on account · either output moves links, settled or onAccount.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0, seq = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const ev = (kind, party_id, ref, day, amount) => ({ kind, party_id, ref, day, amount, seq: seq++ });
const plan = (list) => Assumed.planAssumed(list, 'AUD');

const lone = plan([ev('unpay', 'A', 'U1', '2026-07-06', 5000)]);
eq(lone.unpaired, [{ party_id: 'A', ref: 'U1', day: '2026-07-06', amount: 5000 }], '(a) a lone reversal is said');
eq([lone.links, lone.settled, lone.onAccount, lone.reversed], [[], [], [], 0], '(a) nothing else moves');

const cancel = plan([ev('inv', 'A', 'I1', '2026-07-01', 5000), ev('pay', 'A', 'P1', '2026-07-02', 5000), ev('unpay', 'A', 'U1', '2026-07-03', 5000)]);
eq([cancel.unpaired, cancel.settled.length], [[], 1], '(b) a reversal that cancels a receipt is not unpaired');

const early = plan([ev('pay', 'A', 'P1', '2026-07-01', 7000), ev('inv', 'A', 'I1', '2026-07-05', 7000)]);
eq(early.prepaidProposals, [{ receipt_ref: 'P1', invoice_ref: 'I1' }], '(c) receipt on empty account, later invoice same amount');
eq([early.links, early.settled, early.onAccount.map((r) => r.ref)], [[], [], ['P1']], '(c) still on account, nothing linked');

eq(plan([ev('pay', 'A', 'P1', '2026-07-05', 7000), ev('inv', 'B', 'I1', '2026-07-06', 7000)]).prepaidProposals, [], '(d) other contact');
eq(plan([ev('inv', 'A', 'I0', '2026-07-01', 9000), ev('pay', 'A', 'P1', '2026-07-02', 9000), ev('pay', 'A', 'P2', '2026-07-03', 7000), ev('inv', 'A', 'I1', '2026-07-01', 7000)]).prepaidProposals, [], '(d) earlier invoice');
eq(plan([ev('pay', 'A', 'P1', '2026-07-01', 7000), ev('inv', 'A', 'I1', '2026-07-05', 7001)]).prepaidProposals, [], '(d) unequal amount');

const two = plan([ev('pay', 'A', 'P1', '2026-07-01', 7000), ev('pay', 'A', 'P2', '2026-07-02', 7000), ev('inv', 'A', 'I1', '2026-07-05', 7000)]);
eq(two.prepaidProposals, [{ receipt_ref: 'P1', invoice_ref: 'I1' }], '(e) one invoice proposed once, first receipt wins');

[early, two, plan([ev('inv', 'A', 'I0', '2026-07-01', 100), ev('pay', 'A', 'P9', '2026-07-02', 900), ev('pay', 'A', 'P8', '2026-07-03', 100)])].forEach((p) => p.prepaidProposals.forEach((x) => eq(p.onAccount.some((r) => r.ref === x.receipt_ref), true, '(f) proposal receipt is on account')));
eq(Assumed.noteOf(early), null, 'noteOf ignores both');
console.log('movein-assumed-links-unpaired-1218: ' + n + ' checks ok');
