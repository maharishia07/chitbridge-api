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
const assert = require('assert');
const path = require('path');
const { isOwnNote, railItemOf, OPEN } = require(path.join(__dirname, '..', 'lib', 'home-facts-rail-items.js'));

const SHOP = 'shop-1';
const clock = { now: Date.parse('2026-12-18T00:00:00Z'), overdueDays: 3 };
const ctx = { entity: SHOP };
const row = (over) => Object.assign({ chit_id: 'c1', direction: 'received', current_status: 'pending', created_at: '2026-12-10T00:00:00Z', sender_entity_id: 'other', sender_entity_display_name: 'Chola Auto Care', purpose: 'order', value: '120.50' }, over);

assert.strictEqual(isOwnNote({ sender_entity_id: SHOP, direction: 'received' }, SHOP), true, 'N: a note to self is its own note');
assert.strictEqual(isOwnNote({ sender_entity_id: 'other', direction: 'received' }, SHOP), false, 'N: another sender is not');
assert.strictEqual(isOwnNote({ sender_entity_id: SHOP, direction: 'sent' }, SHOP), false, 'N: a sent copy is not');
assert.ok(Array.isArray(OPEN) && OPEN.includes('pending'), 'OPEN is the open statuses of the one table');

const old = railItemOf(row(), ctx, clock);
assert.strictEqual(old.age_days, 8, 'A: 8 days old');
assert.strictEqual(old.stuck, true, 'A: older than overdue_days and open -> stuck');
assert.strictEqual(old.why, 'They sent it 8 days ago and you have not answered.', 'W: received and unanswered');
assert.strictEqual(old.who, 'Chola Auto Care');
assert.strictEqual(old.tab, 'in');
assert.strictEqual(old.value, 120.5, 'V: the quoted total');
assert.strictEqual(old.own, false, 'O: a chit with another party is not own');
assert.strictEqual(old.kind, 'order');

const fresh = railItemOf(row({ created_at: '2026-12-17T12:00:00Z' }), ctx, clock);
assert.strictEqual(fresh.age_days, 0.5, 'A: half a day, one decimal');
assert.strictEqual(fresh.stuck, false);
assert.strictEqual(fresh.why, null, 'W: a chit that is not stuck says no reason');

const own = railItemOf(row({ sender_entity_id: SHOP }), ctx, clock);
assert.strictEqual(own.stuck, false, 'A: an own note is never stuck, however old');
assert.strictEqual(own.self, true);
assert.strictEqual(own.own, true, 'O: a note to self is own');

const disputed = railItemOf(row({ open_disputes: 1, direction: 'sent', sender_entity_id: SHOP, all_recipients: [{ display_name: 'Sri Ganesh' }] }), ctx, clock);
assert.strictEqual(disputed.why, 'A dispute is open, and the chit is 8 days old.', 'W: a dispute is named first');
assert.strictEqual(disputed.who, 'Sri Ganesh', 'the first recipient of a sent copy is the other side');
assert.strictEqual(disputed.tab, 'out');

assert.strictEqual(railItemOf(row({ value: null, alt_value: 0 }), ctx, clock).value, null, 'V: no value is null, never a made-up 0.00');
assert.strictEqual(railItemOf(row({ value: null, alt_value: '75' }), ctx, clock).value, 75, 'V: the body amount stands in');
assert.strictEqual(railItemOf(row({ purpose: 'expense' }), ctx, clock).own, true, 'O: an expense is own');
assert.strictEqual(railItemOf(row({ doc_kind: 'bill_issued' }), ctx, clock).own, true, 'O: a bill issued is own');
assert.strictEqual(railItemOf(row({ biz_kind: 'payment_advice' }), ctx, clock).kind, 'payment_advice');
assert.strictEqual(railItemOf(row({ manual_subject: 'Brake pads', auto_subject: 'Order' }), ctx, clock).subject, 'Brake pads');
assert.strictEqual(railItemOf(row({ manual_subject: null, auto_subject: null }), ctx, clock).subject, null, 'a missing subject is null, never thrown');

console.log('home-facts-rail-items: ok');
