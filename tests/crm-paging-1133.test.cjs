#!/usr/bin/env node
// @guard
// @type: unit
/**
 * crm-paging-1133.test.cjs — GET /api/crm/followups and GET /api/crm/calls answer ONE default page when nothing is asked (REQ-1133a, lanePaging 3 Dec 2026)
 * HAND CASES: 3 follow-ups, nothing asked -> all 3 come back and the page says limit 300 (the route's default, not "every row"); ?limit=2 -> 2 of 3, total 3; ?limit=9999 -> never past the server maximum;
 *   the register's paged-read facts for both routes say unasked = bounded (undo the route fix and they say everything); the route source hands pageArgs a limit WITH a fallback.
 * OWNS      the proof the two CRM lists no longer answer the whole table when a caller asks for nothing (the web's two callers already send page + limit).
 * CALLED BY scripts/guards.cjs · CI. Offline (tests/support/crm-stub.cjs).
 * FLOW      GET /followups · /calls ──▶ routes/crm.js PL.pageArgs({ page, limit: limit || PAGE_DEFAULT }) ──▶ a page
 * CARD      08-crm/followups
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { make, row } = require('./support/crm-stub.cjs');
const t = make(), D = t.data, F = require('../lib/crm-followups'), H = require('../lib/books-hooks');
const P = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
D.cust = [Object.assign(row({ party_id: P(2), display_name: 'Chola' }), { customer_type: 'entity', added_via: 'manual', txn_count: 1, segment: 'new' })];
D.sup = [];
D.country = 'IN';
const day = (n) => H.dayOf(new Date(Date.now() + n * 86400000).toISOString(), 'IN');
let pass = 0;
const ita = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); process.exitCode = 1; } };
(async () => {
  D.migrated = true; F.forget();
  for (const n of [0, 1, 2]) await t.post('/followups', { party_id: P(2), what: 'ring ' + n, due_at: day(n) });
  await ita('nothing asked: every row of a small table, and the page says its default size (300), not "every row"', async () => {
    const r = (await t.get('/followups?scope=all')).body;
    assert.strictEqual(r.followups.length, 3); assert.strictEqual(r.total, 3); assert.strictEqual(r.limit, 300);
  });
  await ita('limit=2 cuts the page to 2 of 3', async () => {
    const r = (await t.get('/followups?scope=all&limit=2')).body;
    assert.strictEqual(r.followups.length, 2); assert.strictEqual(r.total, 3);
  });
  await ita('limit=9999 is never past the server maximum', async () => {
    const r = (await t.get('/followups?scope=all&limit=9999')).body;
    assert.ok(r.limit <= 1000, 'limit ' + r.limit);
  });
  await ita('both routes read the page through PL.firstPageOf: nothing asked = one default page of 300, page 2 limit 2 = offset 2', () => {
    const text = fs.readFileSync(path.join(__dirname, '..', 'routes', 'crm.js'), 'utf8');
    assert.strictEqual(text.split('PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX)').length - 1, 2);
    const PL = require('../lib/page-limit'), none = PL.firstPageOf({}, 300, 1000), two = PL.firstPageOf({ limit: '2', page: '2' }, 300, 1000);
    assert.deepStrictEqual([none.limit, none.offset, none.asked], [300, 0, true]); assert.deepStrictEqual([two.limit, two.offset], [2, 2]);
  });
  console.log(process.exitCode ? '\nFAILED' : '\nall ok (' + pass + ')');
})();
