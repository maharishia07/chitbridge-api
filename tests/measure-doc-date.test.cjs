'use strict';
// @guard
// tests/measure-doc-date.test.cjs - FW4-09 (Fable walk 22 Dec 2026, round 4): an age counts from the document's OWN date.
// A document dated 1 Oct 2026 and filed on 22 Dec is 82 days old, not 0.1 (it was filed today). Hand-computed: 1 Oct -> 22 Dec 2026 = 30 + 30 + 22 - 0 = 82 days (Oct has 31: 1 Oct to 1 Nov 31, to 1 Dec 30, to 22 Dec 21 = 82).
// A row with no document date ages from the day it was filed, as before; the select reads the date at the one path (select COLS and COUNT_COLS).
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { measure } = require('../lib/measure');
const select = require('../lib/select');

const now = '2026-12-22T06:00:00Z';
const row = (id, over) => Object.assign({ chit_id: id, current_status: 'sent', direction: 'out', role: 'Issuer', read_at: null, created_at: '2026-12-22T05:00:00Z' }, over);

const dated = measure([row('a', { doc_dt: '01/10/2026' })], { now, overdue_days: 7 });
assert.strictEqual(Math.round(dated.clock.oldest_age_days), 82, 'a document dated 1 Oct (engine DD/MM/YYYY) is 82 days old on 22 Dec');
assert.strictEqual(Math.round(dated.clock.median_age_days), 82, 'the typical age reads the same origin');
assert.strictEqual(dated.overdue, 1, 'and it is overdue against a 7 day rule');

const iso = measure([row('b', { doc_dt: '2026-10-01' })], { now });
assert.strictEqual(Math.round(iso.clock.oldest_age_days), 82, 'an ISO day reads the same');

const undated = measure([row('c', {})], { now });
assert.ok(undated.clock.oldest_age_days < 1, 'no document date: aged from the day it was filed (0.x days)');
const junk = measure([row('d', { doc_dt: 'not a day' })], { now });
assert.ok(junk.clock.oldest_age_days < 1, 'an unreadable date falls back to the day it was filed');

assert.ok(select.COUNT_FIELDS.includes('doc_dt'), 'Home\'s narrow read carries the date, so Home and Reports age one way');
const sel = fs.readFileSync(path.join(__dirname, '..', 'lib', 'select.js'), 'utf8');
assert.strictEqual((sel.match(/AS doc_dt/g) || []).length, 2, 'both column lists select it');
console.log('measure-doc-date: ok');
