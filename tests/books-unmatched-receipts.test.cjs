// @guard
/**
 * books-unmatched-receipts.test.cjs — REQ-CASH-UNLINKED-RECEIPTS slice S1: the ONE reader of receipts no invoice claims, its kinds, its sentences, and the guard that no second reader appears.
 * UNIT      lib/books-unmatched-receipts.js (kindOf, summaryOf, todoWords, unmatchedReceiptsIn over a stand-in handle) · lib/books-return-tax-basis.js unmatchedNotes · lib/books-todo.js KINDS
 * CARD      14-accounting/README
 * Hand figures: receipts 110.00 + 300.00 + 50.00 = 460.00 in 3; kinds unapplied 110.00, over_open 300.00, no_payer 50.00.
 */
// @guard
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Un = require('../lib/books-unmatched-receipts');
let n = 0;
const eq = (a, b, why) => { assert.deepStrictEqual(a, b, why); n++; };

/* kinds: ONE per receivable row, from the row and the planner's word */
const planned = new Map([['R2', 'more than the contact has open']]);
eq(Un.kindOf({ ref: 'R1', party_id: 'p1', open_minor: '11000', amount_minor: '11000' }, planned), 'unapplied', 'nothing claims it');
eq(Un.kindOf({ ref: 'R2', party_id: 'p1', open_minor: '30000', amount_minor: '30000' }, planned), 'over_open', 'the planner said: more than the contact had open');
eq(Un.kindOf({ ref: 'R3', party_id: null, open_minor: '5000', amount_minor: '5000' }, planned), 'no_payer', 'no contact on the receipt');
eq(Un.kindOf({ ref: 'R4', party_id: 'p1', open_minor: '4000', amount_minor: '10000' }, planned), 'overpaid', 'an invoice took 60.00 of it, 40.00 is left');
eq(Un.kindOf({ ref: 'R2', party_id: 'p1', open_minor: '30000', amount_minor: '30000' }, null), 'unapplied', 'no planner (a live book, or a sentence that needs no kind): never over_open');

/* the summary: count and sum in the shop's currency by kind; another currency is counted, never added */
const rows = [
  { ref: 'R1', currency: 'AUD', open_minor: 11000, kind: 'unapplied', side: 'receivable' },
  { ref: 'R2', currency: 'AUD', open_minor: 30000, kind: 'over_open', side: 'receivable' },
  { ref: 'R3', currency: 'AUD', open_minor: 5000, kind: 'no_payer', side: 'receivable' },
  { ref: 'P1', currency: 'AUD', open_minor: 99900, kind: null, side: 'payable' },
  { ref: 'R9', currency: 'NZD', open_minor: 700, kind: 'unapplied', side: 'receivable' }
];
const words0 = (minor) => 'A
eq([sum.count, sum.minor, sum.other], [3, 46000, 1], 'three AUD receipts 460.00; a payment made is not an exception; one NZD receipt is counted aside');
eq(sum.by_kind, { unapplied: { count: 1, minor: 11000 }, over_open: { count: 1, minor: 30000 }, no_payer: { count: 1, minor: 5000 } }, 'by kind');
eq(sum.currency, 'AUD', 'the summary carries its currency (the To do words read it)');
/* the return's sentences, one per kind present, each true of what it counts (Athi's rule, 18 Dec): the planner's receipts only; a live-entered one the planner never saw is not in them */
const R = (ref, minor, kind, planned) => ({ ref, currency: 'AUD', open_minor: minor, kind, planned });
const both = Un.kindNotes([R('R1', 11000, 'unapplied', true), R('R1b', 5000, 'unapplied', true), R('R2', 30000, 'over_open', true), R('R3', 7700, 'unapplied', false)], 'AUD', words0);
eq(both, ['A$160.00 in 2 receipts with nothing open to match. They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.', 'A$300.00 in 1 receipt more than the customer had open. They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.'], 'both kinds: 110.00 + 50.00 nothing open; 300.00 more than open; the unplanned 77.00 is in neither');
eq(Un.kindNotes([R('R2', 30000, 'over_open', true)], 'AUD', words0).length, 1, 'only the kind present is shown (over_open alone)');
eq(Un.kindNotes([R('R1', 11000, 'unapplied', true)], 'AUD', words0)[0].startsWith('A$110.00 in 1 receipt with nothing open to match.'), true, 'unapplied alone, singular');
eq(Un.kindNotes([R('R3', 5000, 'unapplied', false)], 'AUD', words0), [], 'none planned, no sentence');
eq(Un.summaryOf([{ ref: 'P1', currency: 'AUD', open_minor: 1, kind: null, side: 'payable' }], 'AUD'), null, 'nothing owed to us unmatched: no summary, so no To do row');

/* the To do sentence, singular and plural, money with its currency */
const words = (minor) => 'A$' + (minor / 100).toFixed(2);
eq(Un.todoWords({ count: 3, minor: 46000 }, words), 'A$460.00 in 3 receipts is not matched to an invoice, so the cash basis does not count them in your return yet. Open the list to see each one.', 'plural');
eq(Un.todoWords({ count: 1, minor: 11000 }, words).startsWith('A$110.00 in 1 receipt is not matched'), true, 'singular');

/* the one read, over a stand-in handle: the rows come back typed, a payable row has no kind, nothing needs the planner when classify is false */
(async () => {
  const seen = [];
  const handle = { query: async (text, args) => { seen.push([text, args]); return { rows: [
    { ref: 'R1', entry_id: 'e1', party_id: 'p1', side: 'receivable', currency: 'AUD', day: '2026-07-03', amount_minor: '11000', open_minor: '11000' },
    { ref: 'P1', entry_id: 'e2', party_id: 'p2', side: 'payable', currency: 'AUD', day: '2026-07-04', amount_minor: '500', open_minor: '500' }
  ] }; } };
  const got = await Un.unmatchedReceiptsIn(handle, 'shop', { start: '2026-07-01', end: '2026-07-31' }, 'AUD', { classify: false });
  eq(got.map((row) => [row.ref, row.kind, row.open_minor]), [['R1', 'unapplied', 11000], ['P1', null, 500]], 'typed rows');
  eq(seen.length, 1, 'one query only: the planner is not read for a sentence that needs no kind');
  eq(seen[0][1], ['shop', '2026-07-01', '2026-07-31'], 'the period is the only filter');
  /* unmatchedNotes is a sentence maker over that read: one sentence per row, the payable side said as "paid to" */
  const Parties = require('../lib/books-store-parties'), real = Parties.partyNames;
  Parties.partyNames = async () => ({ p1: 'Contact C1', p2: 'Contact C2' });
  try {
    const notes = await require('../lib/books-return-tax-basis').unmatchedNotes(handle, 'shop', { start: '2026-07-01', end: '2026-07-31' }, 'AUD');
    eq(notes.length, 2, 'one sentence per row');
    assert.ok(/received from Contact C1 is not matched/.test(notes[0]) && /paid to Contact C2 is not matched/.test(notes[1])); n++;
  } finally { Parties.partyNames = real; }

  /* listFor is fail-closed: a read that throws, a shop not on cash, or another kind of list gives an empty answer, never a wrong count */
  const broken = { query: async () => { throw new Error('db down'); } };
  eq(await Un.listFor(broken, 'shop', 'AUD', '2026-07-01', '2026-07-31', 'unlinked'), { keys: {}, ids: [] }, 'fail-closed on a failed read');
  eq(await Un.listFor(handle, 'shop', 'AUD', '2026-07-01', '2026-07-31', 'flag'), { keys: {}, ids: [] }, 'not asked: nothing read');

  /* the kind sits on the To do's list of kinds, once */
  const kinds = require('../lib/books-todo').KINDS;
  eq(kinds.filter((kind) => kind === 'receipts_unlinked').length, 1, 'receipts_unlinked is one To do kind');

  /* GUARD: no second reader. The unmatched-receipt SQL (a receipt, or an on-account credit that is not a credit note, net of what was applied) lives in ONE lib file, and the two sentence makers call it */
  const lib = path.join(__dirname, '..', 'lib');
  const holders = fs.readdirSync(lib).filter((file) => file.endsWith('.js') && /ref_kind = 'on_account' AND p\.kind IS DISTINCT FROM 'credit_note'/.test(fs.readFileSync(path.join(lib, file), 'utf8')));
  eq(holders, ['books-unmatched-receipts.js'], 'a second unmatched-receipt reader would be a second definition of "not matched" (REQ-CASH-UNLINKED-RECEIPTS section 4)');
  const basis = fs.readFileSync(path.join(lib, 'books-return-tax-basis.js'), 'utf8');
  assert.ok(/unmatchedNotes[\s\S]{0,900}unmatchedReceiptsIn/.test(basis) && /async function excessNote[\s\S]{0,500}unmatchedReceiptsIn/.test(basis), 'both sentence makers read the one helper'); n++;
  console.log('ok: ' + n + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
 + (minor / 100).toFixed(2);
const sum = Un.summaryOf(rows, 'AUD');
eq([sum.count, sum.minor, sum.other], [3, 46000, 1], 'three AUD receipts 460.00; a payment made is not an exception; one NZD receipt is counted aside');
eq(sum.by_kind, { unapplied: { count: 1, minor: 11000 }, over_open: { count: 1, minor: 30000 }, no_payer: { count: 1, minor: 5000 } }, 'by kind');
eq(sum.currency, 'AUD', 'the summary carries its currency (the To do words read it)');
/* the return's sentences, one per kind present, each true of what it counts (Athi's rule, 18 Dec): the planner's receipts only; a live-entered one the planner never saw is not in them */
const R = (ref, minor, kind, planned) => ({ ref, currency: 'AUD', open_minor: minor, kind, planned });
const both = Un.kindNotes([R('R1', 11000, 'unapplied', true), R('R1b', 5000, 'unapplied', true), R('R2', 30000, 'over_open', true), R('R3', 7700, 'unapplied', false)], 'AUD', words0);
eq(both, ['A$160.00 in 2 receipts with nothing open to match. They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.', 'A$300.00 in 1 receipt more than the customer had open. They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.'], 'both kinds: 110.00 + 50.00 nothing open; 300.00 more than open; the unplanned 77.00 is in neither');
eq(Un.kindNotes([R('R2', 30000, 'over_open', true)], 'AUD', words0).length, 1, 'only the kind present is shown (over_open alone)');
eq(Un.kindNotes([R('R1', 11000, 'unapplied', true)], 'AUD', words0)[0].startsWith('A$110.00 in 1 receipt with nothing open to match.'), true, 'unapplied alone, singular');
eq(Un.kindNotes([R('R3', 5000, 'unapplied', false)], 'AUD', words0), [], 'none planned, no sentence');
eq(Un.summaryOf([{ ref: 'P1', currency: 'AUD', open_minor: 1, kind: null, side: 'payable' }], 'AUD'), null, 'nothing owed to us unmatched: no summary, so no To do row');

/* the To do sentence, singular and plural, money with its currency */
const words = (minor) => 'A$' + (minor / 100).toFixed(2);
eq(Un.todoWords({ count: 3, minor: 46000 }, words), 'A$460.00 in 3 receipts is not matched to an invoice, so the cash basis does not count them in your return yet. Open the list to see each one.', 'plural');
eq(Un.todoWords({ count: 1, minor: 11000 }, words).startsWith('A$110.00 in 1 receipt is not matched'), true, 'singular');

/* the one read, over a stand-in handle: the rows come back typed, a payable row has no kind, nothing needs the planner when classify is false */
(async () => {
  const seen = [];
  const handle = { query: async (text, args) => { seen.push([text, args]); return { rows: [
    { ref: 'R1', entry_id: 'e1', party_id: 'p1', side: 'receivable', currency: 'AUD', day: '2026-07-03', amount_minor: '11000', open_minor: '11000' },
    { ref: 'P1', entry_id: 'e2', party_id: 'p2', side: 'payable', currency: 'AUD', day: '2026-07-04', amount_minor: '500', open_minor: '500' }
  ] }; } };
  const got = await Un.unmatchedReceiptsIn(handle, 'shop', { start: '2026-07-01', end: '2026-07-31' }, 'AUD', { classify: false });
  eq(got.map((row) => [row.ref, row.kind, row.open_minor]), [['R1', 'unapplied', 11000], ['P1', null, 500]], 'typed rows');
  eq(seen.length, 1, 'one query only: the planner is not read for a sentence that needs no kind');
  eq(seen[0][1], ['shop', '2026-07-01', '2026-07-31'], 'the period is the only filter');
  /* unmatchedNotes is a sentence maker over that read: one sentence per row, the payable side said as "paid to" */
  const Parties = require('../lib/books-store-parties'), real = Parties.partyNames;
  Parties.partyNames = async () => ({ p1: 'Contact C1', p2: 'Contact C2' });
  try {
    const notes = await require('../lib/books-return-tax-basis').unmatchedNotes(handle, 'shop', { start: '2026-07-01', end: '2026-07-31' }, 'AUD');
    eq(notes.length, 2, 'one sentence per row');
    assert.ok(/received from Contact C1 is not matched/.test(notes[0]) && /paid to Contact C2 is not matched/.test(notes[1])); n++;
  } finally { Parties.partyNames = real; }

  /* listFor is fail-closed: a read that throws, a shop not on cash, or another kind of list gives an empty answer, never a wrong count */
  const broken = { query: async () => { throw new Error('db down'); } };
  eq(await Un.listFor(broken, 'shop', 'AUD', '2026-07-01', '2026-07-31', 'unlinked'), { keys: {}, ids: [] }, 'fail-closed on a failed read');
  eq(await Un.listFor(handle, 'shop', 'AUD', '2026-07-01', '2026-07-31', 'flag'), { keys: {}, ids: [] }, 'not asked: nothing read');

  /* the kind sits on the To do's list of kinds, once */
  const kinds = require('../lib/books-todo').KINDS;
  eq(kinds.filter((kind) => kind === 'receipts_unlinked').length, 1, 'receipts_unlinked is one To do kind');

  /* GUARD: no second reader. The unmatched-receipt SQL (a receipt, or an on-account credit that is not a credit note, net of what was applied) lives in ONE lib file, and the two sentence makers call it */
  const lib = path.join(__dirname, '..', 'lib');
  const holders = fs.readdirSync(lib).filter((file) => file.endsWith('.js') && /ref_kind = 'on_account' AND p\.kind IS DISTINCT FROM 'credit_note'/.test(fs.readFileSync(path.join(lib, file), 'utf8')));
  eq(holders, ['books-unmatched-receipts.js'], 'a second unmatched-receipt reader would be a second definition of "not matched" (REQ-CASH-UNLINKED-RECEIPTS section 4)');
  const basis = fs.readFileSync(path.join(lib, 'books-return-tax-basis.js'), 'utf8');
  assert.ok(/unmatchedNotes[\s\S]{0,900}unmatchedReceiptsIn/.test(basis) && /async function excessNote[\s\S]{0,500}unmatchedReceiptsIn/.test(basis), 'both sentence makers read the one helper'); n++;
  console.log('ok: ' + n + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
