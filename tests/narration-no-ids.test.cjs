// @guard
/**
 * tests/narration-no-ids.test.cjs — cold walk 29 Nov, row 6 (FABLE-1130C-17): an id never reaches a narration. The ONE enforcer is books-input.noIds.
 * OWNS      the rule once: "bill <uuid>" reads "the bill", any other id "a document", text without an id is untouched, a non-string passes through;
 *           and its two call sites: W books-store insertEntry stores no id (write) · R books-daybook entryOf masks an id in an OLD stored narration (read).
 * CALLED BY scripts/guards.cjs (discovered by the marker above) · CI. No DB, no network.
 * FLOW      a narration text ──▶ noIds ──▶ the same text with no uuid in it
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const input = require('../lib/books-input');
const ID = '24db6514-5def-45ba-ae53-a520b74f9a31';
const SHAPE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('   ok   ' + name); } catch (e) { fail++; console.log('   FAIL ' + name + ' — ' + e.message); } };
(async () => {
  await t('a bill id reads "the bill"; another id "a document"; plain text untouched', () => {
    assert.strictEqual(input.noIds('Goods returned against bill ' + ID), 'Goods returned against the bill');
    assert.strictEqual(input.noIds('Reversal of ' + ID), 'Reversal of a document');
    assert.strictEqual(input.noIds('Goods returned against bill PV/2026-27/000001'), 'Goods returned against bill PV/2026-27/000001');
    assert.strictEqual(input.noIds(null), null);
  });
  await t('the result never carries a uuid, whatever the text around it', () => {
    for (const text of ['invoice ' + ID + ' paid', ID, 'x ' + ID + ' y ' + ID.toUpperCase()]) assert.ok(!SHAPE.test(input.noIds(text)), text);
  });
  await t('W · insertEntry stores no id in the narration', async () => {
    const store = require('../lib/books-store');
    let seen = null;
    const db = { query: async (sql, values) => { seen = values; return { rows: [{ entry_id: 'x', created_at: new Date() }] }; } };
    await store.insertEntry(db, '11111111-1111-4111-8111-111111111111', { entry_no: 'MJ/1', posting_date: '2026-11-01', doc_date: '2026-11-01', fiscal_year: 2026, period: '2026-11', event_type: 'purchase_return', narration: 'Goods returned against bill ' + ID, currency: 'AUD', total_minor: 100, created_by: null, source_chit_ids: [] });
    const narration = seen.find((v) => typeof v === 'string' && /Goods returned/.test(v));
    assert.ok(narration, 'the narration reached the insert');
    assert.ok(!SHAPE.test(narration), 'a uuid was stored: ' + narration);
  });
  await t('R · the Day book masks an id in an old stored narration', () => {
    const day = require('../lib/books-daybook');
    const rows = day.entriesOf([{ entry_id: 'e1', entry_no: 'MJ/2026-27/000003', posting_date: '2026-11-01', doc_date: '2026-11-01', event_type: 'purchase_return', narration: 'Goods returned against bill ' + ID, dr_minor: 100, cr_minor: 0, account_id: 'a' }], {}, null);
    const head = JSON.stringify(rows);
    assert.ok(!SHAPE.test(head.replace(/"entry_id":"[^"]*"/g, '')), 'a uuid is on the Day book: ' + head);
  });
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exitCode = fail ? 1 : 0;
})();
