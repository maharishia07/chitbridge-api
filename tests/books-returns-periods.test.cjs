/**
 * tests/books-returns-periods.test.cjs — which returns stand side by side, and when a change is refused.
 * OWNER cb-reports
 */
'use strict';
// @guard
const assert = require('assert');
const { spansOf, withChanges } = require('../lib/books-returns-periods');

const quarter = (period, start, end) => ({ period, start, end });
const periods = [quarter('2025-Q1', '2025-07-01', '2025-09-30'), quarter('2025-Q2', '2025-10-01', '2025-12-31'), quarter('2026-Q1', '2026-07-01', '2026-09-30')];
const form = { periods, period: periods[2] };
const names = (spans) => spans.map((span) => span.period);

assert.deepStrictEqual(names(spansOf(form, 2)), ['2025-Q2', '2026-Q1'], 'the last two returns up to the one on the page');
assert.deepStrictEqual(names(spansOf(form, 4, 'year')), ['2025-Q1', '2026-Q1'], 'year on year: only the returns that began on the same day, never more than are held');
assert.deepStrictEqual(names(spansOf({ periods, period: periods[1] }, 4, 'year')), ['2025-Q2'], 'one year held: one column, no year is made up');

const column = (start, end, net, box) => ({ period: start, start, end, net_minor: net, boxes: box === null ? null : [{ code: 'G1', amount_minor: box }] });
const [first, second, running] = withChanges([column('2025-07-01', '2025-09-30', 100, 200), column('2025-10-01', '2025-12-31', 150, 300), column('2026-10-01', '2026-12-31', 10, 20)], '2026-12-28', 'AUD');
assert.strictEqual(first.net_change_minor, undefined, 'the first column is never given a change');
assert.deepStrictEqual([second.net_change_minor, second.net_change_bp, second.box_changes.G1.change_minor], [50, 5000, 100]);
assert.deepStrictEqual([running.net_change_minor, running.box_changes], [null, {}], 'a period still running is refused a change');
assert.ok(running.change_why, 'and says why');

const [, unread] = withChanges([column('2025-07-01', '2025-09-30', null, null), column('2025-10-01', '2025-12-31', 150, 300)], '2026-12-28', 'AUD');
assert.deepStrictEqual([unread.net_change_minor, unread.box_changes], [null, {}], 'no change beside a column that could not be read: it fails closed');

console.log('ok books-returns-periods');
