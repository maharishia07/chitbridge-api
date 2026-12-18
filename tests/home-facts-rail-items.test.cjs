// @guard
/**
 * tests/home-facts-rail-items.test.cjs — the Home rail's per-chit rules (lib/home-facts-rail-items.js), no database.
 *
 * Rules proved, each with a hand-made chit row:
 *   N  a chit the shop sent to itself and received is its own note (never stuck); a chit from anyone else is not
 *   A  age in days is rounded to one decimal; stuck = open and at least overdue_days old; an own note is never stuck
 *   W  the stuck reason says who is waiting (a dispute first, then received/sent, answered or not) in the shopkeeper's words
 *   V  the value is the quoted total, else the body's own amount; none is null, never 0.00
 *   O  a counter sale, an expense or a note to self is "own"; a bill issued is own; a chit with another party is not
 * Offline, no database: fail closed — a missing field falls back to null and never throws; the rail never guesses.
 * CARD 28-platform-and-operations/home-facts
 */
'use strict';
const assert = require("assert");
let n = 0;
const eq = (actual, expected, why) => { assert.strictEqual(actual, expected, why); n++; };
const yes = (value, why) => { assert.ok(value, why); n++; };
const path = require('path');
const { isOwnNote, railItemOf, OPEN } = require(path.join(__dirname, '..', 'lib', 'home-facts-rail-items.js'));

const SHOP = 'shop-1';
const clock = { now: Date.parse('2026-12-18T00:00:00Z'), overdueDays: 3 };
const ctx = { entity: SHOP };
const row = (over) => Object.assign({ chit_id: 'c1', direction: 'received', current_status: 'pending', created_at: '2026-12-10T00:00:00Z', sender_entity_id: 'other', sender_entity_display_name: 'Chola Auto Care', purpose: 'order', value: '120.50' }, over);

eq(isOwnNote({ sender_entity_id: SHOP, direction: 'received' }, SHOP), true, 'N: a note to self is its own note');
eq(isOwnNote({ sender_entity_id: 'other', direction: 'received' }, SHOP), false, 'N: another sender is not');
eq(isOwnNote({ sender_entity_id: SHOP, direction: 'sent' }, SHOP), false, 'N: a sent copy is not');
yes(Array.isArray(OPEN) && OPEN.includes('pending'), 'OPEN is the open statuses of the one table');

const old = railItemOf(row(), ctx, clock);
eq(old.age_days, 8, 'A: 8 days old');
eq(old.stuck, true, 'A: older than overdue_days and open -> stuck');
eq(old.why, 'They sent it 8 days ago and you have not answered.', 'W: received and unanswered');
eq(old.who, 'Chola Auto Care');
eq(old.tab, 'in');
eq(old.value, 120.5, 'V: the quoted total');
eq(old.own, false, 'O: a chit with another party is not own');
eq(old.kind, 'order');

const fresh = railItemOf(row({ created_at: '2026-12-17T12:00:00Z' }), ctx, clock);
eq(fresh.age_days, 0.5, 'A: half a day, one decimal');
eq(fresh.stuck, false);
eq(fresh.why, null, 'W: a chit that is not stuck says no reason');

const own = railItemOf(row({ sender_entity_id: SHOP }), ctx, clock);
eq(own.stuck, false, 'A: an own note is never stuck, however old');
eq(own.self, true);
eq(own.own, true, 'O: a note to self is own');

const disputed = railItemOf(row({ open_disputes: 1, direction: 'sent', sender_entity_id: SHOP, all_recipients: [{ display_name: 'Sri Ganesh' }] }), ctx, clock);
eq(disputed.why, 'A dispute is open, and the chit is 8 days old.', 'W: a dispute is named first');
eq(disputed.who, 'Sri Ganesh', 'the first recipient of a sent copy is the other side');
eq(disputed.tab, 'out');

eq(railItemOf(row({ value: null, alt_value: 0 }), ctx, clock).value, null, 'V: no value is null, never a made-up 0.00');
eq(railItemOf(row({ value: null, alt_value: '75' }), ctx, clock).value, 75, 'V: the body amount stands in');
eq(railItemOf(row({ purpose: 'expense' }), ctx, clock).own, true, 'O: an expense is own');
eq(railItemOf(row({ doc_kind: 'bill_issued' }), ctx, clock).own, true, 'O: a bill issued is own');
eq(railItemOf(row({ biz_kind: 'payment_advice' }), ctx, clock).kind, 'payment_advice');
eq(railItemOf(row({ manual_subject: 'Brake pads', auto_subject: 'Order' }), ctx, clock).subject, 'Brake pads');
eq(railItemOf(row({ manual_subject: null, auto_subject: null }), ctx, clock).subject, null, 'a missing subject is null, never thrown');

console.log('\n' + n + ' checks');
