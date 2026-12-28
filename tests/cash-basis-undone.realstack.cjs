'use strict';
/* HAND, written before any run. AU, GST, quarterly. A document of 1,100.00 (1,000.00 + GST 100.00) dated 10 Sep; money on 20 Sep. Figures are [Jul-Sep, Oct-Dec] of 1B less 1A in cents,
 * written for a PURCHASE; a SALE is the same with the sign turned. "Same quarter" undoes on 25 Sep, "later" on 1 Oct.
 *   CASH:    payment only, or the paid document, undone in the same quarter ......... 0 , 0
 *            payment only undone later · paid document undone later · both later ..... 100.00 , -100.00
 *            UNPAID document undone later ........................................... 0 , 0
 *            HALF paid document undone later ........................................ 50.00 , -50.00
 *   ACCRUAL: payment only undone later ....... 100.00 , 0      paid document undone later ....... 100.00 , -100.00
 *   F:       cash, paid bill, Jul-Sep closed, payment undone later: Jul-Sep read again stays 100.00, Oct-Dec -100.00.
 * SEE lines print what is read; the checks hold the hand figures. */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('cashu', 49);
const path = require('path');

const SAME = '2026-09-25', LATER = '2026-10-01';
/* name, what is paid, what is undone, on which day, hand for a purchase */
const CASH_ROWS = [
  ['same quarter, payment', 110000, ['pay'], SAME, [0, 0]],
  ['same quarter, paid document', 110000, ['doc'], SAME, [0, 0]],
  ['later, payment', 110000, ['pay'], LATER, [10000, -10000]],
  ['later, paid document', 110000, ['doc'], LATER, [10000, -10000]],
  ['later, payment then document', 110000, ['pay', 'doc'], LATER, [10000, -10000]],
  ['later, unpaid document', 0, ['doc'], LATER, [0, 0]],
  ['later, half paid document', 55000, ['doc'], LATER, [5000, -5000]]
];
const ACCRUAL_ROWS = [
  ['accrual, later, payment', 110000, ['pay'], LATER, [10000, 0]],
  ['accrual, later, paid document', 110000, ['doc'], LATER, [10000, -10000]]
];
/* what each quarter shows before anything is undone */
const beforeOf = (basis, paid) => [basis === 'accrual' ? 10000 : Math.round(paid / 11), 0];

H.run(async () => {
  const ROOT = path.join(__dirname, '..');
  let made = 0;
  async function shop(side, paid, basis) {
    const tag = 'c' + (made += 1), M = await H.business(tag), OTHER = await H.business('o' + tag);
    await H.withEntity(M.id, (h) => require(path.join(ROOT, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    await H.post(M, 'books on', '/enable', { start_date: '2026-07-01' });
    const got = await H.get(M, '/accounts'), chart = got.accounts || got.rows || got;
    const role = (name) => chart.find((a) => !a.is_group && a.role === name).code;
    const sale = side === 'sale';
    if (sale) await H.withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', 'Customer C', 'manual')", [M.id, OTHER.id]));
    else await H.withEntity(M.id, (h) => h.query("INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, 'Supplier S')", [M.id, OTHER.id]));
    await H.post(M, 'opening', '/entries', { narration: 'opening', date: '2026-07-01', client_ref: 'op-' + tag + H.RUN, lines: [{ code: role('bank'), dr_minor: 1000000 }, { code: role('capital'), cr_minor: 1000000 }] });
    const lines = sale
      ? [{ code: role('debtors'), dr_minor: 110000, party_id: OTHER.id }, { code: role('sales'), cr_minor: 100000, tax_rate: '10' }, { code: role('gst_collected'), cr_minor: 10000 }]
      : [{ code: role('electricity'), dr_minor: 100000, tax_rate: '10' }, { code: role('gst_paid'), dr_minor: 10000 }, { code: role('creditors'), cr_minor: 110000, party_id: OTHER.id }];
    const doc = await H.post(M, 'document', '/entries', { narration: 'Document 1,100.00', date: '2026-09-10', client_ref: 'doc-' + tag + H.RUN, lines });
    const ids = { doc: doc.entry_id };
    if (paid) {
      const items = (await H.withEntity(M.id, (h) => h.query('SELECT ref, ref_kind FROM party_item WHERE entity_id = $1 AND party_id = $2 ORDER BY item_id', [M.id, OTHER.id]))).rows;
      const bill = items.find((b) => b.ref_kind !== 'allocation').ref;
      await H.post(M, 'money', '/payments', { party_id: OTHER.id, direction: sale ? 'in' : 'out', amount_minor: paid, mode: 'bank', received_at: '2026-09-20', client_ref: 'pay-' + tag + H.RUN, allocations: [{ against_ref: bill, amount_minor: paid }] });
      ids.pay = (await H.withEntity(M.id, (h) => h.query("SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE 'pay:%' AND reverses_entry_id IS NULL", [M.id]))).rows[0].entry_id;
    }
    return { M, ids };
  }
  const read = async (M, on) => {
    const bas = await H.get(M, '/returns?frequency=quarterly&on=' + on + '&simpler=0');
    const of = (label) => { const b = (bas.boxes || []).find((x) => x.code === label) || {}; return b.tax_minor || b.amount_minor || 0; };
    return { credit: of('1B') - of('1A'), bas };
  };
  const both = async (M) => [(await read(M, '2026-09-30')).credit, (await read(M, '2026-12-28')).credit];
  const turned = (figures, sign) => figures.map((figure) => (figure ? figure * sign : 0));
  const undo = async (M, id, date, tag) => {
    const done = await H.call(M.own, 'POST', '/api/books/entries/' + id + '/reverse', { reason: 'cash case', date, client_ref: tag + H.RUN });
    console.log('  SEE  undo ' + tag + ' ' + done.status + (done.status < 300 ? '' : ' ' + JSON.stringify(done.body).slice(0, 200)));
  };

  for (const side of ['purchase', 'sale']) {
    const sign = side === 'sale' ? -1 : 1;
    const rows = CASH_ROWS.map((row) => ['cash'].concat(row)).concat(side === 'purchase' ? ACCRUAL_ROWS.map((row) => ['accrual'].concat(row)) : []);
    for (const [basis, name, paid, what, date, hand] of rows) {
      const one = await shop(side, paid, basis);
      H.is(side + ' ' + name + ': before', await both(one.M), turned(beforeOf(basis, paid), sign));
      for (const step of what) await undo(one.M, one.ids[step], date, step + made);
      const after = await both(one.M);
      H.is(side + ' ' + name + ': after', after, turned(hand, sign));
      /* THE GUARD: all quarters together = the ledger, less (on cash) the GST of what stands unpaid. Two carried totals: the books' trial balance and the two returns. */
      const chart = await H.get(one.M, '/accounts'), trial = await H.trial(one.M, '2026-12-28');
      const code = (chart.accounts || chart.rows || chart).find((a) => !a.is_group && a.role === (side === 'sale' ? 'gst_collected' : 'gst_paid')).code;
      const stillPaid = what.includes('pay') ? 0 : paid, unpaidGst = basis === 'accrual' || what.includes('doc') ? 0 : Math.round((110000 - stillPaid) / 11);
      H.is(side + ' ' + name + ': the quarters together = the ledger less the unpaid GST', after[0] + after[1], H.netOf(trial, code) - sign * unpaidGst);
    }
  }

  const f = await shop('purchase', 110000, 'cash');
  const closed = await H.call(f.M.own, 'POST', '/api/books/gst/close', { fy: '2026-27', period: '2026-Q1' });
  console.log('  SEE  close ' + closed.status + ' ' + JSON.stringify([closed.body.still_to_pay_total_minor, closed.body.owed_before_payments_total_minor, closed.body.carried_minor, closed.body.error]).slice(0, 300));
  console.log('  SEE  filed, before anything is undone ' + JSON.stringify(await both(f.M)));
  await undo(f.M, f.ids.pay, LATER, 'un-f');
  const sep = await read(f.M, '2026-09-30'), dec = await read(f.M, '2026-12-28');
  console.log('  SEE  filed Jul-Sep read again: credit ' + sep.credit + ' notes ' + JSON.stringify(sep.bas.notes || []).slice(0, 500));
  console.log('  SEE  filed Jul-Sep closed_state ' + JSON.stringify(sep.bas.closed_state || null).slice(0, 300) + ' cash_waiting ' + JSON.stringify(sep.bas.cash_waiting || null));
  console.log('  SEE  Oct-Dec notes ' + JSON.stringify(dec.bas.notes || []).slice(0, 500) + ' cash_waiting ' + JSON.stringify(dec.bas.cash_waiting || null));
  H.is('F filed: Jul-Sep read again, then Oct-Dec', [sep.credit, dec.credit], [10000, -10000]);
});
