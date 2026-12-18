#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/acc497-ledger-line-source.test.cjs — ACC-497: every line of GET /ledger/:account carries the entry (entry_id, entry_no) AND its source, so the web can open the entry or the document behind it, never only the account.
 * HAND CASES: the real line builder (lib/books-ledger-lines.linesOf) is called with a sale made from a chit and a manual journal. The sale's line names its entry, its chit and a source with that chit;
 * the manual journal has no chit behind it -> source null while entry_id still names the entry (the web opens the entry). Drop any one of the four keys in linesOf and a check fails.
 * MIN fail-closed: the answer itself is checked, so a dropped or renamed key fails; a key that is missing is told apart from a key that is null.
 * MIN refusal-path: a line with no chit and no walk-in cover answers source null, never an empty object.
 * OWNS    the proof the ledger line is drillable (entry or source).
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    store.entryLines row ──▶ lib/books-ledger-lines.linesOf ──▶ { entry_id, entry_no, source, source_chit_id } ──▶ routes/books.js GET /ledger/:account
 * CARD    14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { linesOf } = require('../lib/books-ledger-lines');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };

const CHIT = '55555555-5555-4555-8555-555555555555';
const rowOf = (more) => Object.assign({ event_type: 'sale_bill', posting_date: '2026-11-10', doc_date: '2026-11-10', dr_minor: 118000, cr_minor: 0, party_id: null, covers: 0, entry_lines: [] }, more);
const saleRow = rowOf({ entry_id: 'entry-sale', entry_no: 'SV/1', source_chit_id: CHIT, src_chit_id: CHIT, src_ref: 'B-1' });
const journalRow = rowOf({ entry_id: 'entry-journal', entry_no: 'JV/2', event_type: 'journal', source_chit_id: null });
const [saleLine, journalLine] = linesOf([saleRow, journalRow], 0, { pg: null, taxRoles: [] }).lines;

check('every ledger line has the four keys the drill reads: entry_id, entry_no, source, source_chit_id', () => {
  for (const line of [saleLine, journalLine]) for (const key of ['entry_id', 'entry_no', 'source', 'source_chit_id']) assert.ok(key in line && line[key] !== undefined, 'a ledger line no longer carries ' + key);
});
check('a sale made from a chit: the line names its entry and its chit, and the source is that chit', () => {
  assert.strictEqual(saleLine.entry_id, 'entry-sale');
  assert.strictEqual(saleLine.entry_no, 'SV/1');
  assert.strictEqual(saleLine.source_chit_id, CHIT);
  assert.ok(saleLine.source, 'the sale line has no source');
  assert.strictEqual(saleLine.source.chit_id, CHIT);
  assert.strictEqual(saleLine.source.ref, 'B-1');
});
check('a manual journal (no chit behind it): source is null, the entry id is what the web opens', () => {
  assert.strictEqual(journalLine.source, null);
  assert.strictEqual(journalLine.source_chit_id, null);
  assert.strictEqual(journalLine.entry_id, 'entry-journal');
  assert.strictEqual(journalLine.entry_no, 'JV/2');
});
check('GET /ledger/:account answers the lines of linesOf and builds no line map of its own', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
  assert.ok(route.indexOf("router.get('/ledger/:account'") > 0, 'the ledger route was not found');
  const ledger = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-ledger-read.js'), 'utf8'); /* the ledger's steps live in lib/books-ledger-read.js since the readability split */
  assert.ok(/const \{ lines, run: running \} = LedgerLines\.linesOf\(shown\.rows,/.test(ledger), 'the route no longer asks linesOf for its lines');
  assert.ok(!/rows\.map\(/.test(ledger), 'the route builds a second line map');
});
console.log(pass + ' passed, ' + fail + ' failed · ' + (pass + fail) + ' checks');
if (fail) process.exitCode = 1;
