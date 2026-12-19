// @guard
/**
 * cash-docs-built-once-1218.test.cjs — the parts of a cash document that do not depend on the period asked are built once per request (xero3, 43,000 documents: building the documents was the top node cost left after #1940).
 * WHAT IT HOLDS (no database; a stand-in answers the four statements, as tests/returns-speed-1218.test.cjs does):
 *   1. while a read-only caller keeps its reads, the three asks of one return (the period, the two pending readings) share each bill's lines (the same list, built once), and the documents they answer are the same as a read of their own, ask by ask;
 *   2. the per-ask parts are NOT shared: `posted` follows the period asked, `held` and `reversed` follow the rows of that ask;
 *   3. outside the keeping nothing is shared (a read after a write builds again);
 *   4. a read with another chart or another pack version builds its own (a kept list is never read under a chart it was not built from).
 *   5. the held flag asks the payments on account once per party (the smallest of each), and answers as asking every payment does.
 * Mutation: with builtOf building every time, check 1 fails; with the signature left out, check 4 fails. With the smallest taken as the largest, check 5 fails.
 * OWNER cb-speed · CALLS lib/books-cash-docs.cashInputs · lib/books-credit-waits.withKeptReads
 */
'use strict';
process.env.DATABASE_URL = '';
const Docs = require('../lib/books-cash-docs.js');
const Waits = require('../lib/books-credit-waits.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const E = '11111111-1111-4111-8111-111111111111';
const days = (n) => new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10);
const BILLS = [], LINES = [];
for (let i = 0; i < 30; i++) {
  const day = days(i);
  BILLS.push({ ref: 'INV-' + i, side: 'receivable', party_id: 'p1', entry_id: 'e' + i, currency: 'AUD', amount_minor: 1100, kind: 'invoice', doc_day: day, posting_day: day, reversed: i === 3 });
  LINES.push({ entry_id: 'e' + i, code: '1100', dr_minor: 1100, cr_minor: 0, tax_rate: null }, { entry_id: 'e' + i, code: '4000', dr_minor: 0, cr_minor: 1000, tax_rate: 10 }, { entry_id: 'e' + i, code: '2100', dr_minor: 0, cr_minor: 100, tax_rate: 10 });
}
BILLS.push({ ref: 'BILL-0', side: 'payable', party_id: 'p1', entry_id: 'ep', currency: 'AUD', amount_minor: -1100, kind: 'bill', doc_day: days(5), posting_day: days(5), reversed: false });
LINES.push({ entry_id: 'ep', code: '2100', dr_minor: 100, cr_minor: 0, tax_rate: 10 }, { entry_id: 'ep', code: '1100', dr_minor: 0, cr_minor: 1100, tax_rate: null });
const db = {
  query: async (text, params) => {
    if (/ref_kind = 'bill'/.test(text)) return { rows: BILLS.filter((b) => b.doc_day <= params[1]) };
    if (/a\.ref_kind = 'allocation'/.test(text)) return { rows: [] };
    if (/FROM journal_line l JOIN ledger_account/.test(text)) return { rows: LINES.filter((l) => params[1].includes(l.entry_id)) };
    return { rows: [] };
  }
};
const chartOf = (salesRole) => [{ code: '1100', role: 'debtors', nature: 'asset' }, { code: '4000', role: salesRole, nature: 'income' }, { code: '2100', role: 'gst_collected', nature: 'liability' }];
const ctxOf = (chart, version, input) => ({ pack: { id: 'AU', version: version || '1.0.15', returns: {}, taxLedgers: { gst: { output: 'gst_collected', input: input || 'gst_paid' } } }, chart });
const read = (ctx, start, end) => Docs.cashInputs(db, E, ctx, start, end);

(async () => {
  const chart = chartOf('sales');
  let kept;
  await Waits.withKeptReads(db, async () => {
    kept = [await read(ctxOf(chart), days(10), days(20)), await read(ctxOf(chartOf('sales')), '1900-01-01', days(20)), await read(ctxOf(chart), '1900-01-01', days(9))];
  });
  const alone = [await read(ctxOf(chart), days(10), days(20)), await read(ctxOf(chart), '1900-01-01', days(20)), await read(ctxOf(chart), '1900-01-01', days(9))];
  ok('kept: the three asks of a return answer the same documents as a read of their own, ask by ask', JSON.stringify(kept) === JSON.stringify(alone));
  ok('kept: a bill\'s lines are built once for the asks of one return (the same list, though each ask came with its own chart object)', kept[0].documents[5].lines === kept[1].documents[5].lines && kept[1].documents[5].lines === kept[2].documents[5].lines);
  ok('per ask: `posted` follows the period asked (inside the window posted, outside none)', kept[0].documents[15].posted.length === 2 && kept[0].documents[5].posted.length === 0 && kept[1].documents[5].posted.length === 2, JSON.stringify(kept[0].documents[5].posted));
  ok('per ask: `reversed` follows the bill, `held` the rows of the ask', kept[0].documents[3].reversed === true && kept[0].documents[4].reversed === undefined);
  ok('outside the keeping nothing is shared (a read after a write builds again)', alone[0].documents[5].lines !== alone[1].documents[5].lines);

  let other;
  await Waits.withKeptReads(db, async () => {
    await read(ctxOf(chart), '1900-01-01', days(20));
    other = await read(ctxOf(chartOf('sales_gst_free')), '1900-01-01', days(20));
  });
  const own = await read(ctxOf(chartOf('sales_gst_free')), '1900-01-01', days(20));
  ok('another chart builds its own lines (the kept list was built from another)', JSON.stringify(other) === JSON.stringify(own) && other.documents[5].lines.some((line) => line.role === 'sales_gst_free'), JSON.stringify(other.documents[5].lines.map((line) => line.role)));
  let versions;
  await Waits.withKeptReads(db, async () => {
    const first = await read(ctxOf(chart, '1.0.14'), '1900-01-01', days(20));
    const second = await read(ctxOf(chart, '1.0.15'), '1900-01-01', days(20));
    versions = first.documents[5].lines !== second.documents[5].lines;
  });
  ok('another pack version builds its own lines', versions);

  /* 5 · the payments on account asked once for all the bills of a party: the same answer as asking every payment */
  const shapes = [];
  for (const party of ['p1', 'p2', null]) for (const side of ['receivable', 'payable']) for (const currency of ['AUD', 'USD']) for (const amount of ['50', '1100', '2000', 'x']) shapes.push({ party_id: party, side, currency, amount_minor: amount });
  const pays = [shapes[2], shapes[0], shapes[3], shapes[5], shapes[9], shapes[14], shapes[20], shapes[27], shapes[33], shapes[40], shapes[47]];
  const smallest = Docs.smallestPayments(pays);
  const same = shapes.every((shape) => ['invoice', 'opening_balance'].every((kind) => [[], [{ payer_kind: 'payment' }]].every((allocs) => {
    const bill = { kind, party_id: shape.party_id, side: shape.side, currency: shape.currency, amount_minor: '-1100' };
    return Docs.heldOf(bill, allocs, smallest) === Docs.heldOf(bill, allocs, pays);
  })));
  ok('the smallest payment of a party answers for every bill of it, as asking every payment does (96 shapes)', same);
  ok('a payment bigger than the bill, or of another party, side or currency, leaves the bill unpaid (closed)', Docs.heldOf({ kind: 'invoice', party_id: 'p1', side: 'receivable', currency: 'AUD', amount_minor: '1000' }, [], Docs.smallestPayments([{ party_id: 'p1', side: 'receivable', currency: 'AUD', amount_minor: '1001' }, { party_id: 'p2', side: 'receivable', currency: 'AUD', amount_minor: '5' }])) === null);

  /* 6 · a pack edited without a new version, versions going A,B,A, and the shared lines left as built */
  const payableOf = (doc) => doc.documents.find((item) => item.ref === 'BILL-0');
  let edited;
  await Waits.withKeptReads(db, async () => {
    const first = await read(ctxOf(chart, '1.0.15', 'gst_paid'), '1900-01-01', days(20));
    const second = await read(ctxOf(chart, '1.0.15', 'gst_other'), '1900-01-01', days(20));
    edited = { first, second };
  });
  const ownEdited = await read(ctxOf(chart, '1.0.15', 'gst_other'), '1900-01-01', days(20));
  ok('a same-version pack with other tax head ledgers builds its own lines', JSON.stringify(edited.second) === JSON.stringify(ownEdited) && payableOf(edited.first).lines.some((line) => line.role === 'gst_paid') && payableOf(edited.second).lines.some((line) => line.role === 'gst_other'), JSON.stringify(payableOf(edited.second).lines.map((line) => line.role)));
  let aba;
  await Waits.withKeptReads(db, async () => {
    aba = [await read(ctxOf(chart, '1.0.14'), '1900-01-01', days(20)), await read(ctxOf(chart, '1.0.15'), '1900-01-01', days(20)), await read(ctxOf(chart, '1.0.14'), '1900-01-01', days(20))];
  });
  const ownA = await read(ctxOf(chart, '1.0.14'), '1900-01-01', days(20));
  ok('versions A, B, A in one kept scope: the third answers as A\'s own read', JSON.stringify(aba[2]) === JSON.stringify(ownA) && JSON.stringify(aba[0]) === JSON.stringify(ownA));
  let shared;
  await Waits.withKeptReads(db, async () => {
    const one = await read(ctxOf(chart), days(10), days(20));
    const before = JSON.stringify(one.documents.map((item) => [item.lines, item.posted]));
    await read(ctxOf(chart), '1900-01-01', days(20));
    await read(ctxOf(chart), '1900-01-01', days(9));
    shared = JSON.stringify(one.documents.map((item) => [item.lines, item.posted])) === before;
  });
  ok('the lines shared across asks are left as built (a later ask does not change an earlier answer)', shared);
  const gross = { kind: 'invoice', party_id: 'p1', side: 'receivable', currency: 'AUD', amount_minor: '1100' };
  const payOf = (amount) => ({ party_id: 'p1', side: 'receivable', currency: 'AUD', amount_minor: amount });
  ok('a payment equal to the bill is matched, one cent bigger is not (boundary, both forms)', [['1100', 'unallocated'], ['1101', null]].every(([amount, want]) => Docs.heldOf(gross, [], Docs.smallestPayments([payOf(amount)])) === want && Docs.heldOf(gross, [], [payOf(amount)]) === want));
  ok('a null amount is read as the scan reads it (both forms agree)', Docs.heldOf(gross, [], Docs.smallestPayments([payOf(null)])) === Docs.heldOf(gross, [], [payOf(null)]));

  /* CUR-1 D0: the compare is in the BILL's own currency; no currency or a figure that is not whole is not comparable (plainly unpaid), through the live Map form and the array form */
  const noCur = Object.assign({}, gross, { currency: null }), noCurPay = Object.assign(payOf('1100'), { currency: null });
  ok('D0: a bill with no currency is never matched, in either form', Docs.heldOf(noCur, [], Docs.smallestPayments([noCurPay])) === null && Docs.heldOf(noCur, [], [noCurPay]) === null);
  ok('D0: a payment with no currency matches no bill, in either form', Docs.heldOf(gross, [], Docs.smallestPayments([noCurPay])) === null && Docs.heldOf(gross, [], [noCurPay]) === null);
  ok('D0: a non-whole payment figure does not hide a whole one below it (Map form)', Docs.heldOf(gross, [], Docs.smallestPayments([payOf('1100.5'), payOf('1100')])) === 'unallocated' && Docs.heldOf(gross, [], Docs.smallestPayments([payOf('1100.5')])) === null);
  ok('D0: a payment in another currency than the bill is not matched by size', Docs.heldOf(gross, [], Docs.smallestPayments([Object.assign(payOf('100'), { currency: 'NZD' })])) === null);

  console.log('\ncash-docs-built-once-1218: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
