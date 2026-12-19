// @guard
/**
 * books-due-one-reader.test.cjs — ACC-412 (the owner 30 Nov): ONE due-date reader (books-engines.dueOf). A bill with no terms is due on its bill date, flagged no_terms, never "not yet due".
 * Hostile fixture first: ONE payable (218.00, no terms, bill date 8 Jul, no due_date key at all) drives datedSide, bandMap, followUp, billBands and the Payables view; all must agree.
 * Hand figures (A$ minor, asOf 2026-11-25): payable 21,800 due 2026-07-08 (140 days late: Jul 8->Nov 25 = 23+31+30+31+25 = 140) = overdue, counted TODAY;
 * earlier BAS overdue 24,650 counted TODAY (its own series item); opening 50,000 -> today's close 50,000 - 21,800 - 24,650 = 3,550 = the lowest. Run: node tests/books-due-one-reader.test.cjs
 */
'use strict';
const CF = require('../lib/books-cashflow');
const Engines = require('../lib/books-engines');
const Payables = require('../lib/books-payables');
const { billBands, lateByParty } = require('../lib/books-bill-bands');
let fail = 0;
const ok = (name, cond, why) => { console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : ' ' + why)); if (!cond) fail++; };
const ASOF = '2026-11-25';
const item = { party: 'S1', side: 'payable', ref_kind: 'bill', ref: 'B218', against_ref: 'B218', amount_minor: 21800, currency: 'AUD', date: '2026-07-08' }; /* no due_date key, no terms */
const docs = (() => { const by = Engines.receivables().outstanding([item]).by_ref; return Object.keys(by).map((r) => by[r]); })();
const NONE = () => null;

const side = CF.datedSide('out', [item], [], [], { currency: 'AUD', asOf: ASOF, creditDaysOf: NONE });
const d = side.dated[0];
ok('datedSide: due on the bill date, overdue, flagged, counted today', d && d.due_date === '2026-07-08' && d.overdue === true && d.no_terms === true && d.date === ASOF, JSON.stringify(d));
const band = billBands(docs, ASOF, NONE, 'payable').B218;
ok('billBands (payable): same due date, overdue, 140 days, flagged', band.due_date === '2026-07-08' && band.overdue === true && band.days_late === 140 && band.no_terms === true, JSON.stringify(band));
const fu = Engines.dues([item], ASOF, 'payable', { creditDaysOf: NONE, pack: require('../lib/books').packOf({ country: 'AU' }) }).follow;
ok('followUp: aged 140 days (90+) and counted in no_terms_by_party', fu.ageing.buckets.undisputed.d90_plus === 21800 && fu.no_terms_by_party.S1 === 21800, JSON.stringify(fu));
const bm = Payables.bandMap(side.dated, ASOF, 'followup');
ok('bandMap: the same band as billBands', bm.B218 === band.band && band.band === 'd90_plus', JSON.stringify([bm, band]));
const rec = billBands(docs.map((x) => Object.assign({}, x, { side: 'receivable' })), ASOF, NONE, 'receivable').B218;
ok('receivable no-terms: the SAME rule (coordinator 30 Nov): due on the bill date, overdue 140, flagged', rec.overdue === true && rec.days_late === 140 && rec.no_terms === true && rec.due_date === '2026-07-08', JSON.stringify(rec));
const rec30 = billBands(docs.map((x) => Object.assign({}, x, { side: 'receivable' })), ASOF, () => 30, 'receivable').B218;
ok('receivable with 30 days of terms (own or shop): due 7 Aug, 110 late, NOT flagged', rec30.due_date === '2026-08-07' && rec30.days_late === 110 && rec30.no_terms === false, JSON.stringify(rec30));
const inSide = CF.datedSide('in', [Object.assign({}, item, { side: 'receivable' })], [], [], { currency: 'AUD', asOf: ASOF, creditDaysOf: NONE });
ok('cash view: an unpromised no-terms receivable stays UNCOUNTED (critic rule)', inSide.dated.length === 0 && inSide.uncounted.overdue_minor === 21800, JSON.stringify(inSide.uncounted));
ok('oldestDueOf (books-dues-rows) reads the one reader: the bill date', require('../lib/books-dues-rows').oldestDueOf(docs, NONE) === '2026-07-08');
ok('lateByParty: the payable party has its bill-date due', lateByParty(docs, { B218: band }).get('S1').oldest_due === '2026-07-08');
const pv = Payables.view({ asOf: ASOF, currency: 'AUD', country: 'AU', payable_items: [item], creditDaysOf: NONE, cheques: [], names: new Map([['S1', 'Supplier One']]) });
const bill = pv.by_party.S1.bills[0];
ok('Payables: overdue group, pay_by = bill date, no_terms flag on bill and supplier', pv.by_party.S1.group === 'overdue' && pv.by_party.S1.pay_by === '2026-07-08' && bill.no_terms === true && pv.by_party.S1.no_terms === true && bill.overdue === true, JSON.stringify(pv.by_party.S1));

const gst = { payable_minor: 25902, period_minor: 1252, period_start: '2026-10-01', due_date: '2027-01-28', form: 'BAS', short: 'BAS', why: null,
  earlier_returns: [{ period: '2026-Q1', label: 'FY27 Q1', due_date: '2026-10-28', payable_minor: 24650, overdue: true }] };
const p = CF.project({ customerDaysOf: () => null, supplierDaysOf: () => null, asOf: ASOF, days: 30, currency: 'AUD', opening: [{ role: 'bank', code: 'bank', name: 'Bank', balance_minor: 50000 }], receivable_items: [], payable_items: [item], cheques: [], promises: [], gst });
const today = p.series[0];
ok('cash: today closes 50,000 - 21,800 - 24,650 = 3,550', today.balance_minor === 3550, JSON.stringify(today));
ok('cash: lowest = 3,550 (with the BAS counted)', p.lowest.balance_minor === 3550, JSON.stringify(p.lowest));
ok('cash: gst.earlier says what it counted', p.gst.earlier.counted_minor === 24650 && p.gst.earlier.other_minor === 0, JSON.stringify(p.gst.earlier));
const p0 = CF.project({ customerDaysOf: () => null, supplierDaysOf: () => null, asOf: ASOF, days: 30, currency: 'AUD', opening: [{ role: 'bank', code: 'bank', name: 'Bank', balance_minor: 50000 }], receivable_items: [], payable_items: [item], cheques: [], promises: [], gst: Object.assign({}, gst, { earlier_returns: [] }) });
ok('cash: no overdue return -> the BAS stays out (unchanged)', p0.lowest.balance_minor === 28200, JSON.stringify(p0.lowest));
console.log(fail ? fail + ' FAILED' : 'all ok');
process.exitCode = fail ? 1 : 0;
