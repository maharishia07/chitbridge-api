// @guard
/**
 * tests/narration-no-ids.test.cjs — cold walk 29 Nov, row 6 (FABLE-1130C-17): an id never reaches a narration. The ONE enforcer is books-input.noIds.
 * OWNS      the rule once: "bill <uuid>" reads "the bill", any other id "a document", text without an id is untouched, a non-string passes through;.
 * CALLED BY scripts/guards.cjs (discovered by the marker above) · CI. No DB, no network.
 * FLOW      a narration text ──▶ noIds ──▶ the same text with no uuid in it
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * NOT YET   the two call sites (books-store insertEntry on write, books-daybook entryOf on read of an OLD narration) wait for api #1581 (they sit in files bank holds); api #1537 carried them.
 */
'use strict';
const assert = require('assert');
const input = require('../lib/books-input');
const ID = '24db6514-5def-45ba-ae53-a520b74f9a31';
const SHAPE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('   ok   ' + name); } catch (e) { fail++; console.log('   FAIL ' + name + ' — ' + e.message); } };
t('a bill id reads "the bill"; another id "a document"; plain text untouched', () => {
  assert.strictEqual(input.noIds('Goods returned against bill ' + ID), 'Goods returned against the bill');
  assert.strictEqual(input.noIds('Reversal of ' + ID), 'Reversal of a document');
  assert.strictEqual(input.noIds('Goods returned against bill PV/2026-27/000001'), 'Goods returned against bill PV/2026-27/000001');
  assert.strictEqual(input.noIds(null), null);
});
t('the result never carries a uuid, whatever the text around it', () => {
  for (const text of ['invoice ' + ID + ' paid', ID, 'x ' + ID + ' y ' + ID.toUpperCase()]) assert.ok(!SHAPE.test(input.noIds(text)), text);
});
console.log(fail ? fail + ' failed' : 'all passed');
process.exitCode = fail ? 1 : 0;
