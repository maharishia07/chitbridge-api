// @guard
/**
 * unpaid-bills-one-reader.test.cjs — FABLE-1130-6 / C-06 (REQ-UNPAID-BILLS, docs #181): a bill is on "Unpaid bills" and in the folder's door count when the BOOKS owe it, never because its chit step is open.
 * Red first, on the finding's own data (cb-business fixture toolset/sitfull/bizunpaid-fixture.json, block A, sit-au 30 Nov 2026, hand figures written before any run):
 *   P1 bill 8 Jul 748.00, goods returned 5 Sep 330.00 (journal MJ3, NO chit link), payment 25 Sep 200.00  ->  owed 748.00 - 330.00 - 200.00 = 218.00
 *   P2 bill 14 Oct 330.00, paid in full 28 Oct                                                             ->  owed 0.00
 *   The screen showed 748.00 + 330.00 = 1,078.00 against the books' 218.00 (gap 860.00), the door said 2 bills, the right count is 1.
 * Cases: U1 (list = P1 only, 218.00 of 748.00, dated 8 Jul), U3 (paid, goods unchecked: off), U9 (as at 27 Oct: P2 330.00 + P1 218.00 = 548.00), U11a/U11b (accepted + goods in, still OWED: on),
 *   U4 (disputed and owed: on), U6 (unaccepted received bill: off, waiting to post), Issued (S9 220.00 on, S3 paid off), no books (the step decides as before), door count = 1.
 * Run: node tests/unpaid-bills-one-reader.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PartyBills = require('../lib/books-party-bills');
const owedMap = (items, day) => new Map(PartyBills.owedRowsOfItems(items, day).map((r) => [String(r.against_ref), { owed_minor: r.owed_minor, amount_minor: r.amount_minor, date: r.date, party_id: 'A', party_uncovered_minor: 0 }]));
const { lifecycle } = require('../lib/bill-steps');
let fail = 0;
const ok = (name, cond, why) => { console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : ' ' + (why || ''))); if (!cond) fail++; };

/* ── the books: the finding's party items for Supplier A (payable side). A payment = an on-account document + the allocation pair; MJ3 is a credit on account with no chit link ── */
const it = (o) => Object.assign({ party: 'A', side: 'payable', currency: 'AUD' }, o);
const pay = (ref, bill, minor, date) => [
  it({ ref_kind: 'on_account', ref, against_ref: ref, amount_minor: -minor, date }),
  it({ ref_kind: 'allocation', ref, against_ref: bill, amount_minor: -minor, date }),
  it({ ref_kind: 'allocation', ref, against_ref: ref, amount_minor: minor, date })
];
const ITEMS = [
  it({ ref_kind: 'bill', ref: 'P1', against_ref: 'P1', amount_minor: 74800, date: '2026-07-08' }),
  it({ ref_kind: 'on_account', ref: 'MJ3', against_ref: 'MJ3', amount_minor: -33000, date: '2026-09-05' }),
  ...pay('PY3', 'P1', 20000, '2026-09-25'),
  it({ ref_kind: 'bill', ref: 'P2', against_ref: 'P2', amount_minor: 33000, date: '2026-10-14' }),
  ...pay('PY5', 'P2', 33000, '2026-10-28')
];
const owed30 = owedMap(ITEMS, '2026-11-30');
ok('U1 books: P1 owes 218.00 of 748.00, dated 8 Jul (the 330.00 return with no chit link is netted)', owed30.get('P1') && owed30.get('P1').owed_minor === 21800 && owed30.get('P1').amount_minor === 74800 && owed30.get('P1').date === '2026-07-08', JSON.stringify([...owed30]));
ok('U1 books: P2 owes 0.00', owed30.get('P2') && owed30.get('P2').owed_minor === 0, JSON.stringify([...owed30]));
const total = [...owed30.values()].reduce((a, b) => a + b.owed_minor, 0);
ok('U1 line above = sum of the rows = the books 218.00 (trial balance 2100), not the screen 1,078.00', total === 21800, String(total));
const owed27 = owedMap(ITEMS, '2026-10-27');
ok('U9 as at 27 Oct: P2 330.00 and P1 218.00 = 548.00 (the 28 Oct payment is not yet in)', owed27.get('P2').owed_minor === 33000 && owed27.get('P1').owed_minor === 21800, JSON.stringify([...owed27]));
const owed31 = owedMap(ITEMS, '2026-10-31');
ok('U1 as at 31 Oct: P1 218.00 only', owed31.get('P1').owed_minor === 21800 && owed31.get('P2').owed_minor === 0);

/* ── the chit facts the box served (block A): both received chits accepted, goods not in; the chit knows only its own payments ── */
const received = (over) => Object.assign({ side: 'received', status: 'accepted', created: { at: '2026-11-28T13:04:00Z' }, accepted: { at: '2026-11-28T13:05:00Z' }, goods: { lines: 1, complete: 0, started: 0 }, disputes: [], settled: [] }, over);
const books = (ref, on) => ({ on: on !== false, in_books: owed30.get(ref) || null });
const p1 = lifecycle(received({ money: null, books: books('P1') }));
const p2 = lifecycle(received({ money: { settled: true, at: { at: '2026-10-28' } }, books: books('P2') }));
ok('U1: P1 is open, owes 218.00 of 748.00, bill date 8 Jul (not the filing day, not the 748.00 face)', p1.open === true && p1.owed_minor === 21800 && p1.of_minor === 74800 && p1.bill_date === '2026-07-08', JSON.stringify(p1));
ok('U3: P2 (paid in full, goods unchecked, step accepted) is NOT open', p2.open === false && p2.owed_minor === 0, JSON.stringify({ open: p2.open, step: p2.step }));
ok('door count: 1 open bill of the 2 (the finding served 2)', [p1, p2].filter((b) => b.open).length === 1);

/* ── U11 (the worse direction): accepted, goods in, still OWED: the step closes it, the books say it is owed ── */
const owedBill = { on: true, in_books: { owed_minor: 120000, amount_minor: 165000, date: '2026-09-01' } };
const u11a = lifecycle(received({ goods: null, books: owedBill })); /* an amount-only bill: no goods lines to count */
ok('U11a: accepted amount-only bill still owed is ON the list although its step is closed', u11a.step === 'closed' && u11a.open === true && u11a.owed_minor === 120000, JSON.stringify(u11a));
const u11b = lifecycle(received({ goods: { lines: 2, complete: 2, started: 2 }, books: owedBill }));
ok('U11b: accepted, goods all in, still owed is ON the list', u11b.step === 'closed' && u11b.open === true, JSON.stringify(u11b));

/* ── U4: a disputed bill that is owed stays on (REQ-DISPUTED rule 2); the step says Disputed, the owed amount is the same ── */
const u4 = lifecycle(received({ disputes: [{ by: 'x', at: '2026-11-29T00:00:00Z' }], books: { on: true, in_books: { owed_minor: 22000, amount_minor: 22000, date: '2026-10-12' } } }));
ok('U4: a disputed, owed bill is ON the list, step Disputed, owed counts', u4.open === true && u4.step === 'disputed' && u4.owed_minor === 22000, JSON.stringify(u4));

/* ── U6: an unaccepted received bill (the books hold nothing) is off the list, waiting to post; with no books at all the step decides as before ── */
const u6 = lifecycle({ side: 'received', status: 'received', created: { at: '2026-11-28T13:04:00Z' }, books: { on: true, in_books: null } });
ok('U6: an unaccepted received bill is off the list and waiting to post', u6.open === false && u6.waiting_to_post === true, JSON.stringify(u6));
const nob = lifecycle({ side: 'received', status: 'received', created: { at: '2026-11-28T13:04:00Z' }, books: { on: false, in_books: null } });
ok('no books: the step decides as before (open)', nob.open === true && nob.waiting_to_post === false && nob.owed_minor === null);
const legacy = lifecycle({ side: 'received', status: 'received', created: { at: '2026-11-28T13:04:00Z' } });
ok('facts not read (a failed read): the step decides as before', legacy.open === true);

/* ── the Issued side reads the books too: S9 220.00 owed on, S3 paid off ── */
const issued = (owed) => lifecycle({ side: 'issued', status: 'sent', created: { at: '2026-10-12T00:00:00Z' }, waiting: true, owed: owed > 0, books: { on: true, in_books: { owed_minor: owed, amount_minor: 22000, date: '2026-10-12' } } });
ok('Issued: S9 owes 220.00 -> on; S3 paid 0.00 -> off', issued(22000).open === true && issued(0).open === false);

/* ── part_paid: the api decides "part-paid" once, from the one per-bill owed; the page compares nothing (STEERING §3 r14) ── */
ok('part_paid: P1 owes 218.00 of 748.00 -> true', p1.part_paid === true, JSON.stringify(p1));
ok('part_paid: fully unpaid (owed = face) -> false', lifecycle(received({ books: { on: true, in_books: { owed_minor: 165000, amount_minor: 165000, date: '2026-09-01' } } })).part_paid === false);
ok('part_paid: paid in full (owed 0) -> false', p2.part_paid === false);
ok('part_paid: no books fact -> false, never undefined', nob.part_paid === false && legacy.part_paid === false && u6.part_paid === false);

/* ── the guard: nothing but the one lifecycle decides "open" from the step; every reader of a bill's openness reads bill.open ── */
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const viewSrc = src('lib/folder-views.js');
ok('guard: folder-views (the list AND the door count) read bill.open and nothing else for openness', (viewSrc.match(/bill\.open/g) || []).length >= 2 && !/step\s*!==\s*'closed'/.test(viewSrc));
const stepsSrc = src('lib/bill-steps.js');
ok('guard: lib/bill-steps takes open from the one verdict, and the verdict decides from the books (held.owed_minor) first', /BillOwed\.verdict\(/.test(stepsSrc) && /if \(held\) return held\.owed_minor > 0/.test(src('lib/bill-owed.js')));
const strays = [];
(function walk(dir) { fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => { const p = path.join(dir, d.name); if (d.isDirectory()) { if (!/node_modules|tests/.test(d.name)) walk(p); } else if (/\.js$/.test(d.name) && !/bill-(steps|owed)\.js$/.test(d.name) && /\.step\s*!==\s*'closed'|step\s*!==\s*'closed'/.test(fs.readFileSync(p, 'utf8'))) strays.push(p); }); })(path.join(__dirname, '..', 'lib'));
ok('guard: no other lib file tests a step for "open" (sibling sweep, 30 Nov: none today)', strays.length === 0, strays.join(', '));

/* ── ONE READER of a bill's owed (30 Nov 2026, coordinator): lib/books-party-bills.owedRows; the chit join and the step only CALL it. A file that reads the netted open bills (open.by_ref, openDocs, netOpen) is on the ratchet list below (may only shrink; nothing adds one) ── */
const NETTERS_TODAY = ['lib/books-cashflow.js', 'lib/books-dues-rows.js', 'lib/books-dues.js', 'lib/books-engines.js', 'lib/books-party-bills.js', 'lib/books.js'];
const netters = [];
['lib', 'routes'].forEach((d) => (function walk(dir) { fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!/node_modules/.test(e.name)) walk(p); } else if (/\.js$/.test(e.name) && /open\.by_ref|openDocs|netOpen\(/.test(fs.readFileSync(p, 'utf8'))) netters.push(path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/')); }); })(path.join(__dirname, '..', d)));
ok('guard: no new file reads the netted open bills (a second reader of what is owed): only ' + NETTERS_TODAY.length + ' today', netters.every((f) => NETTERS_TODAY.includes(f)), netters.filter((f) => !NETTERS_TODAY.includes(f)).join(', '));
const owedSrc = src('lib/bill-owed.js');
ok('guard: lib/bill-owed is a join: it calls books-party-bills.owedRowsOfItems and never nets itself', /PartyBills\.owedRowsOfItems\(/.test(owedSrc) && !/netOpen|openDocs|\.outstanding\(|Engines\.dues/.test(owedSrc));
ok('guard: the bill step reads the join, not the engine', /require\('\.\/bill-owed'\)/.test(stepsSrc) && !/netOpen|openDocs|Engines/.test(stepsSrc));
ok('guard: the as-at is the SHOP day (zoned), never a bare clock read', /CLOCK\.today\(\{ country/.test(owedSrc) && !/CLOCK\.today\(\)/.test(owedSrc) && !/require\('\.\/shop-clock'\)\.today\(\)/.test(stepsSrc));
console.log(fail ? fail + ' FAILED' : 'all ok');
process.exitCode = fail ? 1 : 0;
