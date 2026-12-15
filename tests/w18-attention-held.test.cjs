// @guard
'use strict';
/**
 * tests/w18-attention-held.test.cjs - W-18 (walk 5 Dec 2026): the owner said "Yes, I hold it" on a bank line and the entry posted, yet To do and the BAS "Needs attention" still counted it as "no tax invoice". The mark (W-42) was read by the Day book's attach() only;
 * flaggedBy() (the count behind To do and BAS attention) never read it. Now both ask the ONE helper (heldTaxInvoiceAmong, which asks review-mark.heldAmong).
 * OWNS      both directions: an entry with the held word is NOT in flaggedAmong; the same entry without it still is; marks off: still flagged.
 * CALLED BY scripts/guards.cjs, CI. Offline: a fake handle that answers the journal read and the review_mark read.
 * TRACE     docs/one-figure/bas-input-claim.json
 * CARD      14-accounting/README
 */
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => ({ rows: [{ n: 0 }], rowCount: 1 }), withEntity: async (entity, fn) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } };
const Evidence = require(path.join(API, 'lib', 'books-evidence')), Schema = require(path.join(API, 'lib', 'schema'));
const pack = require(path.join(API, 'lib', 'country')).packFor('AU');
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };
const ctx = { pack, cur: 'AUD' };
const base = (id, role, dr) => ({ entry_id: id, event_type: 'expense', doc_date: '2026-12-05', posting_date: '2026-12-05', source_chit_id: null, reversed_by_id: null, reverses_entry_id: null, account_role: role, dr_minor: dr });
const rows = (id) => [base(id, 'gst_paid', 3000), base(id, 'electricity', 30000)]; /* A$330.00 incl GST: above the pack's tax-invoice rule */
const handleWith = (heldIds) => ({ query: async (sql, params) => {
  if (/FROM review_mark/.test(sql)) return { rows: params[1].filter((id) => heldIds.includes(id)).map((id) => ({ subject_id: id })) };
  if (/FROM journal_entry je JOIN journal_line/.test(sql)) return { rows: [].concat(rows('e1'), rows('e2')) };
  return { rows: [] };
} });
(async () => {
  Schema.hasTable = async () => true;
  const none = await Evidence.flaggedAmong(handleWith([]), 'ent', ctx, ['e1', 'e2']);
  ok('with no word both claimed purchases above the threshold are flagged (the starting point)', none.length === 2);
  const one = await Evidence.flaggedAmong(handleWith(['e1']), 'ent', ctx, ['e1', 'e2']);
  ok('the entry the owner said "I hold it" on leaves the flag; the other stays', one.length === 1 && one[0] === 'e2');
  Schema.hasTable = async () => false;
  ok('marks not switched on: nobody is exempt', (await Evidence.flaggedAmong(handleWith(['e1']), 'ent', ctx, ['e1', 'e2'])).length === 2);
  /* the batch door: the word is matched to its posted line by index; only a posted, non-duplicate line carries it (a seat that is not the owner is told it stays flagged) */
  const Held = require(path.join(API, 'lib', 'books-tax-invoice-mark'));
  const seat = { identity: { identity_id: 'i1', parent_entity_id: 'p1' }, body: { events: [{ tax_invoice: 'held' }, { tax_invoice: 'held' }, { tax_invoice: 'held' }, {}] } };
  const posted = (index, extra) => Object.assign({ index, ok: true, duplicate: false, entry_id: 'e' + index }, extra);
  const said = await Held.recordHeldBatch(seat, { results: [posted(0), posted(1, { ok: false }), posted(2, { duplicate: true }), posted(3)] });
  ok('batch door: a posted line with the word is seen (a seat that is not the owner is told it stays flagged)', said.recorded === false && /still shows as having no tax invoice/.test(said.said));
  const quiet = await Held.recordHeldBatch(seat, { results: [posted(1, { ok: false }), posted(2, { duplicate: true }), posted(3)] });
  ok('batch door: a refused line, a replay and a line with no word write nothing and say nothing', quiet.recorded === false && quiet.said === null);
  ok('batch door: a batch that was not taken records nothing', (await Held.recordHeldBatch(seat, { refusal: { status: 400 } })).said === null);
  console.log(fail ? 'W-18 attention: FAILED ' + fail : 'W-18 attention: all ok');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('FAIL ' + err.stack); process.exitCode = 1; });
