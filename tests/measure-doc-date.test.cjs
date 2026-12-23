// @guard
'use strict';
// tests/measure-doc-date.test.cjs - REPORT-AGE-DOCDATE-1 (Fable walk 4): an age counts from the document's OWN date, read through the ONE reader (tax-lines.documentDayOf -> withDocDtls).
// Hand-computed: 1 Oct -> 22 Dec 2026 = 31 (Oct) + 30 (Nov) + 21 (1 Dec to 22 Dec) = 82 days; the row is created 22 Dec 05:00 and now is 22 Dec 06:00.
// Both directions: an October invoice made in December ages from October (82); a document with no date ages from the day it was filed and is counted in clock.aged_from_filed.
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { measure } = require('../lib/measure');
const select = require('../lib/select');
const taxLines = require('../lib/tax-lines');

const now = '2026-12-22T06:00:00Z';
const row = (id, over) => Object.assign({ chit_id: id, current_status: 'pending', direction: 'out', role: 'Issuer', read_at: null, created_at: '2026-12-22T05:00:00Z', doc_dtls: null, billed_at: null }, over);
/* the way a chit reaches measure: lib/select.rows makes doc_day from the two stored paths through the one reader (select.withDocDay) */
const age = (over) => measure([select.withDocDay(row('a', over))], { now, overdue_days: 7 });

const stored = age({ doc_dtls: { Dt: '01/10/2026' } });
assert.strictEqual(Math.round(stored.clock.oldest_age_days), 82, 'a stored DocDtls.Dt of 1 Oct (engine DD/MM/YYYY), filed 22 Dec, is 82 days old');
assert.strictEqual(Math.round(stored.clock.median_age_days), 82, 'the typical age reads the same origin');
assert.strictEqual(stored.overdue, 1, 'and it is overdue against a 7 day rule');
assert.strictEqual(stored.clock.aged_from_filed, 0, 'nothing here fell back');

assert.strictEqual(Math.round(age({ doc_dtls: { Dt: '2026-10-01' } }).clock.oldest_age_days), 82, 'an ISO stored day reads the same');
assert.strictEqual(Math.round(age({ billed_at: '2026-10-01T09:30:00Z' }).clock.oldest_age_days), 82, 'a carried bill with no DocDtls ages from its billed_at (the withDocDtls fall-back)');

const undated = age({});
assert.ok(undated.clock.oldest_age_days < 1, 'no document date: aged from the day it was filed (0.x days)');
assert.strictEqual(undated.clock.aged_from_filed, 1, 'and the fall-back is flagged');
const junk = age({ doc_dtls: { Dt: 'not a day' }, billed_at: 'sometime' });
assert.ok(junk.clock.oldest_age_days < 1 && junk.clock.aged_from_filed === 1, 'an unreadable date falls back, flagged');
assert.ok(age({ doc_dtls: { Dt: '2027-01-15' } }).clock.oldest_age_days < 1, 'a document dated ahead of today ages from the day it was filed, never negative');

assert.strictEqual(taxLines.documentDayOf({ doc_dtls: { Dt: '05/11/2026' } }), '2026-11-05', 'the reader turns the engine day into a day');
assert.strictEqual(taxLines.documentDayOf({}), null, 'no path, no day');

const made = select.withDocDay(row('z', { doc_dtls: { Dt: '01/10/2026' }, billed_at: 'x' }));
assert.ok(made.doc_day === '2026-10-01' && !('doc_dtls' in made) && !('billed_at' in made), 'select hands on the day only, never the stored paths');
assert.ok(select.COUNT_FIELDS.includes('doc_day'), "Home's narrow read carries the day, so Home and Reports age one way");
const sel = fs.readFileSync(path.join(__dirname, '..', 'lib', 'select.js'), 'utf8');
assert.strictEqual((sel.match(/\$\{DOC_DATE_SQL\}/g) || []).length, 2, 'COLS and COUNT_COLS both take the ONE fragment');
const measureSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'measure.js'), 'utf8');
assert.ok(!/DocDtls|tax-lines/.test(measureSrc.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')), 'measure never reads DocDtls itself');
console.log('measure-doc-date: ok');
console.log('16 checks');
