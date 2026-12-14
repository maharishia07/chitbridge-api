#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/acc497-ledger-line-source.test.cjs — ACC-497: every line of GET /ledger/:account carries the entry (entry_id, entry_no) AND its source, so the web can open the entry or the document behind it, never only the account.
 * HAND CASES: the route's line map carries entry_id, entry_no, source (sourceOf), source_chit_id (undo one key in routes/books.js and the text check fails); a manual journal has no chit behind it -> source null while entry_id still names the entry (the web opens the entry).
 * MIN fail-closed: the route text is read at test time, so a dropped key fails.
 * MIN refusal-path: a line with no chit and no walk-in cover answers source null, never an empty object.
 * OWNS    the proof the ledger line is drillable (entry or source).
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    store.entryLines row ──▶ routes/books.js GET /ledger/:account lines.map ──▶ { entry_id, entry_no, source, source_chit_id }
 * CARD    14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { sourceOf } = require('../lib/books-daybook');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
const ledger = route.slice(route.indexOf("router.get('/ledger/:account'"), route.indexOf("router.get('/evidence/:id'"));
const lineMap = ledger.slice(ledger.indexOf('const lines = rows.map'), ledger.indexOf('const base = {'));

check('the ledger line map names entry_id, entry_no, source and source_chit_id (the drill opens the entry or its source)', () => {
  assert.ok(lineMap.length > 100, 'the line map was not found');
  for (const key of ['entry_id: item.entry_id', 'entry_no: item.entry_no', 'source: sourceOf(item)', 'source_chit_id: item.source_chit_id'])
    assert.ok(lineMap.includes(key), 'ledger line no longer carries ' + key);
});
check('a manual journal (no chit behind it): source is null, the entry id is what the web opens', () => {
  assert.strictEqual(sourceOf({ source_chit_id: null, covers: 0 }), null);
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
