/**
 * tests/nopr9-basis-note-hostile.test.cjs — cb-critic (NOPR9 plan B): the per-period basis note under hostile packs. Hand figures: a row 2026-10-01 inclusive after one exclusive;
 * period 2026-10 (exactly on the change) reads inclusive; 2026-09 reads exclusive; a row with no status says nothing about checking; a pack whose bas() throws, or a third dated row, never throws.
 * CARD      14-accounting/README
 */
'use strict';
const assert = require('assert');
const basis = require('../lib/books-return-basis');
const word = (day) => (day >= '2026-10-01' ? 'GST-inclusive' : 'GST-exclusive');
const start = (p) => (/^\d{4}-Q[1-4]$/.test(p) ? p.slice(0, 4) + '-' + String((Number(p[6]) - 1) * 3 + 7 > 12 ? 1 : (Number(p[6]) - 1) * 3 + 7).padStart(2, '0') + '-01' : p + '-01');
const pack = (rows, bas) => ({ returns: { g10_g11: rows, bas: bas || ((q) => ({ g10_g11_basis: word(start(q.period)) + ' (x)' })) } });
const rows = (status, cite) => [{ from: '2000-07-01', to: '2026-09-30', basis: 'exclusive', cite: 'old', status }, { from: '2026-10-01', to: null, basis: 'inclusive', cite, status }];
const noted = [{ code: 'G10', amount_minor: 1, note: 'GST-exclusive (x)' }, { code: 'G11', amount_minor: 2, note: 'GST-exclusive (x)' }];
const note = (p, period) => basis.markBasis(p, period, noted).notes[0];
const checked = rows('unconfirmed', 'ATO BAS Step 3 (GST included) NOT re-fetched: 403');
assert.ok(/are read GST-exclusive in this period, as in every period before 1 Oct 2026/.test(note(pack(checked), '2026-09')), 'the month before the change reads the old basis');
assert.ok(/are read GST-inclusive in this period\. The basis changed on 1 Oct 2026/.test(note(pack(checked), '2026-10')), 'a period exactly on 1 Oct reads the new basis');
assert.ok(/\(source not re-checked\)/.test(note(pack(checked), '2026-09')) && !/NOT re-fetched/.test(note(pack(checked), '2026-09')), 'unconfirmed row says so in words, the raw caveat is stripped');
assert.ok(!/source not re-checked/.test(note(pack(rows(undefined, 'ATO BAS Step 3')), '2026-09')), 'a row with no status claims nothing about checking');
assert.ok(/Why: ATO BAS Step 3\./.test(note(pack(rows(undefined, 'ATO BAS Step 3')), '2026-10')), 'a cite with no NOT re-fetched stays whole');
const three = rows('unconfirmed', 'c').concat([{ from: '2028-01-01', to: null, basis: 'exclusive', cite: 'again', status: 'unconfirmed' }]);
assert.doesNotThrow(() => basis.markBasis(pack(three), '2026-09', noted), 'three dated rows never throw');
const boom = pack(checked, () => { throw new Error('refused'); });
assert.deepStrictEqual(basis.markBasis(boom, '2026-09', noted), { boxes: noted, notes: [] }, 'bas() throws: no note, boxes untouched');
console.log('nopr9-basis-note-hostile: ok');
console.log('7 checks'); /* the guards runner reads the last "<n> checks" line; 7 = the assert statements above */
