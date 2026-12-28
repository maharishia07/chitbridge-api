'use strict';
/* HAND, written before any run. AU, GST, accrual. Rent 1,100.00 (GST 100.00) paid from the bank on 10 Sep, over the tax-invoice threshold.
 *   No tax invoice recorded: the credit waits. Jul-Sep 1B 0.00; the Ledger page's reading of GST paid for Jul-Sep 0.00 too; the ledger itself holds 100.00.
 *   The same with the invoice recorded: 1B 100.00 and the reading 100.00.
 *   No tax invoice, then undone on 1 Oct: 1B and the reading are 0.00 in Jul-Sep and 0.00 in Oct-Dec (never claimed, so nothing is given back). */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('wait', 4);

H.run(async () => {
  const QUARTERS = [['2026-07-01', '2026-09-30', '2026-09-30'], ['2026-10-01', '2026-12-31', '2026-12-28']];
  let refs = 0;
  async function shop(tag, invoice, undone) {
    const M = await H.shopOf(tag);
    const posted = await H.event(M, { kind: 'expense', class: 'rent', date: '2026-09-10', amount_minor: 100000, input_tax_minor: 10000, paid_from: 'bank', narration: 'rent', client_ref: H.ref((refs += 1)), tax_invoice: invoice });
    if (undone) await H.post(M, 'undo', '/entries/' + posted.entry_id + '/reverse', { reason: 'honeycomb case', date: '2026-10-01', client_ref: 'undo-' + tag + '-' + H.RUN });
    const chart = await H.get(M, '/accounts');
    return { M, paid: (chart.accounts || chart.rows || chart).find((a) => !a.is_group && a.role === 'gst_paid').code };
  }
  async function quarter(one, [from, to, on]) {
    const bas = await H.get(one.M, '/returns?frequency=quarterly&on=' + on + '&simpler=0');
    const box = (bas.boxes || []).find((x) => x.code === '1B') || {};
    const reading = (await H.get(one.M, '/ledger/' + one.paid + '?from=' + from + '&to=' + to + '&reading=return')).return_reading || {};
    console.log('  SEE  ' + from + ' waiting ' + JSON.stringify((bas.credit_waiting || {}).count) + ' reading ' + JSON.stringify([reading.ledger_minor, reading.return_minor, reading.tie]));
    return [box.tax_minor || box.amount_minor || 0, reading.return_minor];
  }
  H.is('no invoice yet: 1B and the Ledger reading say the same', await quarter(await shop('w', 'not_asked'), QUARTERS[0]), [0, 0]);
  H.is('invoice recorded: 1B and the Ledger reading say the same', await quarter(await shop('h', 'held'), QUARTERS[0]), [10000, 10000]);
  const gone = await shop('g', 'not_asked', true);
  H.is('no invoice, undone on 1 Oct: Jul-Sep, both say nothing', await quarter(gone, QUARTERS[0]), [0, 0]);
  H.is('no invoice, undone on 1 Oct: Oct-Dec, both say nothing', await quarter(gone, QUARTERS[1]), [0, 0]);
});
