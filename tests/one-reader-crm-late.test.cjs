/**
 * one-reader-crm-late.test.cjs — cold walk 2026-11-29 row 3 (sit-au): the CRM Parties list contradicted the books.
 * Q3 P-00004 "late since 08 July" while /dues says supplier overdue 0, terms not_set: party-fields duesOf took oldest_due = due_date || BILL date, so a bill with no terms looked late.
 *    ROOT CAUSE: a second ageing. FIX: duesOf asks books-bill-bands (lateByParty over billBands, the /dues reader) for the oldest REAL due date and no_terms; crm.markLate only compares that date.
 * HAND-COMPUTED (today 2026-11-29, AU): (a) bill 100.00 dated 2026-07-08, NO terms anywhere → not overdue, oldest_due null, no_terms; (b) same bill, shop terms 30 days → due 2026-08-07, overdue, 114 days;
 *   (c) supplier bill with its own due date 2026-08-01 → due 2026-08-01, overdue; 
 * Run: node tests/one-reader-crm-late.test.cjs   (no database)
 */
'use strict';
const fs = require('fs'), path = require('path');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Engines = lib('books-engines.js'), Bands = lib('books-bill-bands.js'), Crm = lib('crm.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const TODAY = '2026-11-29';
const item = (party, ref, extra) => Engines.itemOf(Object.assign({ item_id: ref, party_id: party, side: 'debit', ref_kind: 'bill', ref, against_ref: ref, kind: 'bill', amount_minor: 10000, pending_minor: 0, currency: 'AUD', doc_date: '2026-07-08', due_date: null, status: 'open' }, extra));
const docsOf = (items) => Object.values(Engines.receivables().outstanding(items).by_ref).filter((d) => d.outstanding_minor > 0);
const late = (docs, creditDays, side) => { const b = Bands.billBands(docs, TODAY, () => creditDays, side || 'receivable'); return { bands: b, byParty: Bands.lateByParty(docs, b) }; };

/* Q3 (a), REVERSED ON PURPOSE by ACC-412 (30 Nov): no terms = due on the bill date (late since 8 Jul) AND flagged no_terms; the books' own flag agrees */
const a = docsOf([item('P1', 'b1')]), ra = late(a, null);
ok('(a) no terms: oldest_due = the bill date, no_terms true', ra.byParty.get('P1').oldest_due === '2026-07-08' && ra.byParty.get('P1').no_terms === true, JSON.stringify([...ra.byParty]));
ok('(a) the books band says overdue + no_terms (the CRM and /dues are one reader)', Object.values(ra.bands).every((band) => band.overdue === true && band.no_terms === true));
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
const none = { dues: { owes_us_minor: 10000, customer_oldest_due: ra.byParty.get('P1').oldest_due, customer_no_terms: true } }, dated = { dues: { owes_us_minor: 10000, customer_oldest_due: '2026-08-07' } };
Crm.markLate([none, dated], 'AU');
global.Date = real;
ok('markLate (ACC-412): a no-terms party is overdue from its bill date (and carries no_terms), as the dated party', none.dues.overdue === true && none.dues.customer_no_terms === true && dated.dues.overdue === true);
const pf = fs.readFileSync(path.join(__dirname, '..', 'lib', 'party-fields.js'), 'utf8');
const bd = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-dues.js'), 'utf8');
ok('the books reader (books-dues) asks lateByParty; party-fields has no ageing of its own and no longer dates a bill by d.due_date || d.date', /lateByParty\(/.test(bd) && !/lateByParty|d\.due_date \|\| d\.date/.test(pf));
const carried = Crm.crmDues({ rows: new Map([['p', { owes_us_minor: 100, we_owe_minor: 0, net_minor: 100, customer_oldest_due: null, customer_no_terms: true }]]) }, 'p', { customer: true });
ok('the party dues carry customer_no_terms from the reader', carried.customer_no_terms === true, JSON.stringify(carried));

console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
