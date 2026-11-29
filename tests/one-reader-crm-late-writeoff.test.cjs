/**
 * one-reader-crm-late-writeoff.test.cjs — cold walk 2026-11-29 rows 3 and 4 (sit-au): the CRM Parties list contradicted the books.
 * Q3 P-00004 "late since 08 July" while /dues says supplier overdue 0, terms not_set: party-fields duesOf took oldest_due = due_date || BILL date, so a bill with no terms looked late.
 *    ROOT CAUSE: a second ageing. FIX: duesOf asks books-bill-bands (lateByParty over billBands, the /dues reader) for the oldest REAL due date and no_terms; crm.markLate only compares that date.
 * Q4 Delta "Settled" after a A$594 write-off (manual journal, kind credit_note): lib/books-written-off reads the bad_debts ROLE (Dr > 0), not the document kind.
 * HAND-COMPUTED (today 2026-11-29, AU): (a) bill 100.00 dated 2026-07-08, NO terms anywhere → not overdue, oldest_due null, no_terms; (b) same bill, shop terms 30 days → due 2026-08-07, overdue, 114 days;
 *   (c) supplier bill with its own due date 2026-08-01 → due 2026-08-01, overdue; (d) write-off 594.00 → 59400 minor, reversed → 0, part write-off nets only the write-off entry.
 * Run: node tests/one-reader-crm-late-writeoff.test.cjs   (no database)
 */
'use strict';
const fs = require('fs'), path = require('path');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Engines = lib('books-engines.js'), Bands = lib('books-bill-bands.js'), Crm = lib('crm.js'), WO = lib('books-written-off.js'), View = lib('dues-view.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const TODAY = '2026-11-29';
const item = (party, ref, extra) => Engines.itemOf(Object.assign({ item_id: ref, party_id: party, side: 'debit', ref_kind: 'bill', ref, against_ref: ref, kind: 'bill', amount_minor: 10000, pending_minor: 0, currency: 'AUD', doc_date: '2026-07-08', due_date: null, status: 'open' }, extra));
const docsOf = (items) => Object.values(Engines.receivables().outstanding(items).by_ref).filter((d) => d.outstanding_minor > 0);
const late = (docs, creditDays, side) => { const b = Bands.billBands(docs, TODAY, () => creditDays, side || 'receivable'); return { bands: b, byParty: Bands.lateByParty(docs, b) }; };

/* Q3 (a): no terms → never late, said as no_terms; the books' own flag agrees */
const a = docsOf([item('P1', 'b1')]), ra = late(a, null);
ok('(a) no terms: oldest_due null, no_terms true', ra.byParty.get('P1').oldest_due === null && ra.byParty.get('P1').no_terms === true, JSON.stringify([...ra.byParty]));
ok('(a) the books band says not overdue (the CRM and /dues are one reader)', Object.values(ra.bands).every((band) => band.overdue === false));
/* (b) shop terms 30 days: the due date is bill date + 30, NOT the bill date */
const rb = late(docsOf([item('P1', 'b1')]), 30);
ok('(b) 30-day terms: oldest_due 2026-08-07 (never the bill date 2026-07-08)', rb.byParty.get('P1').oldest_due === '2026-08-07' && !rb.byParty.get('P1').no_terms, JSON.stringify([...rb.byParty]));
ok('(b) CRM oldest_due equals the books band due date for the same bill', rb.byParty.get('P1').oldest_due === Object.values(rb.bands)[0].due_date && Object.values(rb.bands)[0].overdue === true);
/* (c) own due date wins; a mixed party is late by its real bill only */
const rc = late(docsOf([item('P1', 'b1', { due_date: '2026-08-01' }), item('P1', 'b2', { doc_date: '2026-09-01' })]), null);
ok('(c) own due date kept (2026-08-01); a no-terms bill beside it is flagged, not dated', rc.byParty.get('P1').oldest_due === '2026-08-01' && rc.byParty.get('P1').no_terms === true, JSON.stringify([...rc.byParty]));
/* markLate: the CRM mark follows the date only */
const real = Date;
global.Date = class extends real { constructor(...x) { super(...(x.length ? x : [TODAY + 'T08:00:00Z'])); } static now() { return real.parse(TODAY + 'T08:00:00Z'); } };
const none = { dues: { balance_minor: 10000, oldest_due: ra.byParty.get('P1').oldest_due, no_terms: true } }, dated = { dues: { balance_minor: 10000, oldest_due: '2026-08-07' } };
Crm.markLate([none, dated], 'AU');
global.Date = real;
ok('markLate: no-terms party NOT overdue, dated party overdue', none.dues.overdue === false && dated.dues.overdue === true);
const pf = fs.readFileSync(path.join(__dirname, '..', 'lib', 'party-fields.js'), 'utf8');
ok('duesOf asks lateByParty and no longer dates a bill by d.due_date || d.date', /lateByParty\(/.test(pf) && !/d\.due_date \|\| d\.date/.test(pf));
const net = Crm.net ? Crm.net({ balance_minor: 100, oldest_due: null, no_terms: true }, null) : null;
ok('net carries no_terms and written_off_minor on the party dues', !Crm.net || (net.no_terms === true && net.written_off_minor === 0), JSON.stringify(net));

/* Q4: the reader keys on the bad_debts ROLE with a debit, drops reversed entries, and sums the party's debtors lines */
(async () => {
  let sql = '';
  const db = { query: async (text, args) => { sql = text; return { rows: [{ party_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', written_off: '59400' }, { party_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', written_off: '-5' }] }; } };
  const got = await WO.byParty(db, 'e1', ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb']);
  ok('write-off A$594.00 → 59400 minor for the party (shop currency)', got.get('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') === 59400);
  ok('a net below nothing is 0, never a negative "written off"', got.get('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb') === 0);
  ok('keyed on the bad_debts ROLE with Dr > 0, never the kind or the code', /ba\.role = 'bad_debts' AND b\.dr_minor > 0/.test(sql) && !/credit_note|6850/.test(sql));
  ok('a reversed entry and a reversal are left out (same predicate as books-store REVERSALS)', /h\.reverses_entry_id IS NULL/.test(sql) && /NOT EXISTS \(SELECT 1 FROM journal_entry r WHERE r\.entity_id = h\.entity_id AND r\.reverses_entry_id = h\.entry_id\)/.test(sql));
  ok('no ids → no query, empty map', (await WO.byParty({ query: () => { throw new Error('queried'); } }, 'e1', [])).size === 0);
  /* a seat that may not read money gets no written-off figure (balance's own gate) */
  const hidden = { dues: { balance_minor: 0, written_off_minor: 59400, side: 'customer', oldest_due: null } };
  View.hideParties([hidden], { no_money: true });
  ok('no_money seat: written_off_minor null + cost_hidden', hidden.dues.written_off_minor === null && hidden.dues.cost_hidden === true);
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
