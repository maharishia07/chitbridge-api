#!/usr/bin/env node
// @guard
// @type: unit
/**
 * send-adds-up-count.test.cjs — ITEM 10 stage 1: the read-only count names the right bills, by door and by size, and its query only reads.
 *
 * OWNS      the proof that tools/send-adds-up-count.cjs judges a bill the way the books do (no lines, a line with no AssAmt, a gap above the cap), sorts it by door, and
 *           that its SQL holds no write. No database: rows are fed in.
 * CALLED BY .github/workflows/ci.yml (offline tests loop).
 * FLOW      fed rows → verdictOf / doorOf / countOf → the counts and the examples → the SQL text read for any write word
 * CARD      accounting/send-adds-up
 * UNIT      accounting/Send adds-up count
 * MUTATION  checked once: in the tool change `Math.abs(gap) > cap` to `>=` → "a gap of exactly the cap adds up" fails.
 */
'use strict';
const assert = require('assert');
const T = require('../tools/send-adds-up-count.cjs');

const minorOf = (amount) => Math.round(Number(amount) * 100);
const base = { chit_id: 'c1', purpose: 'invoice', sent_at: '2026-12-01T10:00:00Z', counter_bill: false, billed_at: null, repeat_run: false, currency: 'AUD', stated: '100.00', lines: 1, lines_no_amount: 0, lines_total: '100.00' };
const row = (patch) => Object.assign({}, base, patch);
let checks = 0;
const eq = (what, got, want) => { assert.deepStrictEqual(got, want, what); checks += 1; };

eq('a bill that adds up is not counted', T.verdictOf(row({}), minorOf, 5), null);
eq('a gap of exactly the cap adds up (1 line, AU 5c step: cap 3)', T.verdictOf(row({ stated: '100.03' }), minorOf, 5), null);
eq('one minor unit more than the cap is a gap', T.verdictOf(row({ stated: '100.04' }), minorOf, 5), { kind: 'gap', gap_minor: 4, cap_minor: 3 });
eq('no step: the cap is one line, 2 minor units on a 2-line bill', [T.verdictOf(row({ lines: 2, stated: '100.02' }), minorOf, 0), T.verdictOf(row({ lines: 2, stated: '100.03' }), minorOf, 0)], [null, { kind: 'gap', gap_minor: 3, cap_minor: 2 }]);
eq('no lines', T.verdictOf(row({ lines: 0, lines_total: '0' }), minorOf, 0), { kind: 'no_lines' });
eq('a line with no AssAmt', T.verdictOf(row({ lines_no_amount: 1 }), minorOf, 0), { kind: 'line_no_amount' });
eq('a stated total too low is also a gap (sign kept)', T.verdictOf(row({ stated: '90.00' }), minorOf, 0), { kind: 'gap', gap_minor: -1000, cap_minor: 1 });
eq('doors', [T.doorOf(row({})), T.doorOf(row({ purpose: 'credit_note' })), T.doorOf(row({ repeat_run: true })), T.doorOf(row({ counter_bill: true, billed_at: '2026-12-01T09:59:00Z' })), T.doorOf(row({ counter_bill: true, billed_at: '2026-12-01T07:00:00Z' }))], ['rail_send', 'note', 'repeat_supply', 'counter_live', 'counter_offline_replay']);
eq('sizes', [T.sizeOf(5), T.sizeOf(-50), T.sizeOf(500), T.sizeOf(5000)], ['1-10 minor units', '11-100', '101-1000', 'over 1000']);
const report = T.countOf([row({}), row({ stated: '180.00' }), row({ lines: 0, lines_total: '0' }), row({ counter_bill: true, billed_at: '2026-12-01T07:00:00Z', stated: '100.50' })], { days: 90, country: 'AU' }, minorOf, 5);
eq('the count: 4 checked, 3 refused, by door and size, examples carry ids and figures', [report.checked, report.would_refuse, report.by_door, report.by_gap, report.no_lines, report.examples.length], [4, 3, { rail_send: 2, counter_offline_replay: 1 }, { 'over 1000': 1, '11-100': 1 }, 1, 3]);
eq('an example holds no name field', Object.keys(report.examples[0]).sort(), ['chit_id', 'currency', 'door', 'gap_minor', 'cap_minor', 'kind', 'lines', 'lines_minor', 'stated_minor'].sort());
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE)\b/i.test(T.SQL), 'the query holds no write word'); checks += 1;
console.log('send-adds-up-count: ' + checks + ' checks');
process.exitCode = 0;
