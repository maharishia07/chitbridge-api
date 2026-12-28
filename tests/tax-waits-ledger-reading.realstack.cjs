'use strict';
/* HAND, written before any run. AU, GST, accrual. Rent 1,100.00 (GST 100.00) paid from the bank on 10 Sep, over the tax-invoice threshold.
 *   No tax invoice recorded: the credit waits. Jul-Sep 1B 0.00; the Ledger page's reading of GST paid for Jul-Sep 0.00 too; the ledger itself holds 100.00.
 *   The same with the invoice recorded: 1B 100.00 and the reading 100.00. */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('wait', 2);

H.run(async () => {
  for (const [tag, invoice, hand] of [['w', 'not_asked', 0], ['h', 'held', 10000]]) {
    const M = await H.shopOf(tag);
    await H.event(M, Object.assign({ kind: 'expense', class: 'rent', date: '2026-09-10', amount_minor: 100000, input_tax_minor: 10000, paid_from: 'bank', narration: 'rent', client_ref: H.ref(tag === 'w' ? 1 : 2) }, { tax_invoice: invoice }));
    const chart = await H.get(M, '/accounts');
    const paid = (chart.accounts || chart.rows || chart).find((a) => !a.is_group && a.role === 'gst_paid').code;
    const bas = await H.get(M, '/returns?frequency=quarterly&on=2026-09-30&simpler=0');
    const box = (bas.boxes || []).find((x) => x.code === '1B') || {};
    const page = await H.get(M, '/ledger/' + paid + '?from=2026-07-01&to=2026-09-30&reading=return');
    const reading = page.return_reading || {};
    console.log('  SEE  ' + tag + ' waiting ' + JSON.stringify(bas.credit_waiting || null).slice(0, 200) + ' reading ' + JSON.stringify([reading.ledger_minor, reading.return_minor, reading.tie]));
    H.is((invoice === 'held' ? 'invoice recorded' : 'no invoice yet') + ': 1B and the Ledger reading say the same', [box.tax_minor || box.amount_minor || 0, reading.return_minor], [hand, hand]);
  }
});
