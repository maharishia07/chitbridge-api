'use strict';
// @guard
// @type: unit
/* Owner's rule, 1 Jan 2027: signed belongs to the statement that was signed, never to a span of days. 30 Dec - 1 Jan was signed at 10:00; a statement of 1 Jan kept at 11:00 holds one new line: it is open. */
const assert = require('assert');
const { covered, openOf } = require('../lib/books-todo-bank-lines');
const spans = [{ account_id: 'a', from: '2026-12-30', to: '2027-01-01', signed_at: '2027-01-01T10:00:00.100000+00:00' }];
const file = (added_at, open_lines, sha256) => ({ account_id: 'a', from: '2027-01-01', to: '2027-01-01', added_at, open_lines, sha256 });
const counts = openOf([file('2027-01-01T09:00:00+00:00', 0), file('2027-01-01T11:00:00+00:00', 1)], spans);
assert.strictEqual(counts.open, 1, 'the line of the statement kept after the sign-off is still to answer');
assert.strictEqual(covered(spans, '2027-01-01', '2027-01-01', file('2027-01-01T11:00:00+00:00')), false, 'kept after: not signed');
assert.strictEqual(covered(spans, '2027-01-01', '2027-01-01', file('2027-01-01T09:00:00+00:00')), true, 'kept before: signed');
assert.strictEqual(covered(spans, '2027-01-01', '2027-01-01'), true, 'asked by days alone (a month, no statement): as before');
const own = spans.map((span) => Object.assign({ file_hash: 'ab12ab12ab12ab12' }, span));
assert.strictEqual(covered(own, '2027-01-01', '2027-01-01', file('2027-01-01T11:00:00+00:00', 0, 'ab12ab12ab12ab12' + '0'.repeat(48))), true, 'the sign-off holds this file\'s own fingerprint: it reaches it, kept when it may');
assert.strictEqual(covered(own, '2027-01-01', '2027-01-01', file('2027-01-01T11:00:00+00:00', 0, 'cd'.repeat(32))), false, 'another file\'s fingerprint does not');
console.log('ok bank-signed-statement: 6 checks');
