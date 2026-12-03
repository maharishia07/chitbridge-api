#!/usr/bin/env node
// @guard
// @type: unit
/**
 * bank-log-paging-params-1133.test.cjs — GET /api/books/bank/log reads the register's standard paging words and refuses the ones it cannot honour (REQ-1133a, lanePage 2 Dec 2026)
 * HAND CASES: limit=50 is marks_limit=50 and before=900 is marks_before=900 (the old names still work, unchanged); the same value in both is fine; two different values are refused (400 MARKS_LIMIT_INVALID / MARKS_CURSOR_INVALID),
 *   never one silently winning; page=2 and offset=10 are refused with the cursor sentence (this list pages OLDER by the marks_next cursor), never ignored with a 200; a blank page is no page; limit 5001 and before 0 are still refused.
 * OWNS      the proof that no paging word sent to the bank log is silently ignored (laneProbe finding, 2 Dec: plain limit and before were dropped with a 200).
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW      query ──▶ lib/bank-rec-log.js marksPageOf ──▶ { limit, before } or a refusal
 * CARD      16-finance/README
 *
 *   node tests/bank-log-paging-params-1133.test.cjs
 */
'use strict';
const path = require('path');
const { marksPageOf } = require(path.join(__dirname, '..', 'lib', 'bank-rec-log.js'));
let fail = 0;
const t = (name, ok, extra) => { if (!ok) fail++; console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name + (ok ? '' : ' ' + (extra || ''))); };
const refused = (query, code) => { try { marksPageOf(query); return false; } catch (error) { return error.code === code && error.status === 400; } };

t('limit and before are the standard words for marks_limit and marks_before', JSON.stringify(marksPageOf({ limit: '50', before: '900' })) === '{"limit":50,"before":900}', JSON.stringify(marksPageOf({ limit: '50', before: '900' })));
t('the old names still work', JSON.stringify(marksPageOf({ marks_limit: '7', marks_before: '12' })) === '{"limit":7,"before":12}');
t('the same value in both names is fine', marksPageOf({ limit: '5', marks_limit: '5' }).limit === 5);
t('two different values are refused, none wins', refused({ limit: '5', marks_limit: '6' }, 'MARKS_LIMIT_INVALID') && refused({ before: '5', marks_before: '6' }, 'MARKS_CURSOR_INVALID'));
t('page is refused with the cursor sentence, not ignored', refused({ page: '2' }, 'MARKS_CURSOR_INVALID'));
t('offset is refused too', refused({ offset: '10' }, 'MARKS_CURSOR_INVALID'));
t('a blank page is no page', marksPageOf({ page: '' }).limit === 200);
const route = require('fs').readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8'), pageLimit = require(path.join(__dirname, '..', 'lib', 'page-limit.js'));
t('the standard limit goes through limitOf in the route (1 to 200): 500 is capped to 200, never a 5000-row page', route.includes("pageLimit.limitOf(req.query.limit, 200, 200)") && pageLimit.limitOf('500', 200, 200) === 200 && pageLimit.limitOf('50', 200, 200) === 50);
t('marks_limit keeps its own 0 to 5000 range: 5000 works, 0 reads none, 5001 is refused', marksPageOf({ marks_limit: '5000' }).limit === 5000 && marksPageOf({ marks_limit: '0' }).limit === 0 && refused({ marks_limit: '5001' }, 'MARKS_LIMIT_INVALID'));
t('a cursor of 0 is still refused', refused({ before: '0' }, 'MARKS_CURSOR_INVALID'));
t('nothing asked is ONE default page of the newest 200 marks (REQ-1133a), not the 5000 ceiling', JSON.stringify(marksPageOf({})) === '{"limit":200,"before":null}');
t('the register says the bank log is bounded when nothing is asked (REQ-1133a: the newest 200 marks, never the 5000 ceiling)', JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'docs', 'contracts', 'paged-read-routes.json'), 'utf8')).routes.find((r) => r.key === 'GET /api/books/bank/log').unasked === 'bounded');
console.log(fail ? '\n' + fail + ' FAILED' : '\nall ok');
process.exitCode = fail ? 1 : 0;
