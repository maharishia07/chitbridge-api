'use strict';
/**
 * tests/support/api-problem-books-paper.cjs - ACC-598: the paper of a keyed sale invoice, said by the preview and the save, and read back by entry id (routes/books-paper.js).
 * OWNER     cb-accounting
 * OWNS      the four scenario rows of the books problem sweep for the paper; no check of its own
 * CALLED BY tests/api-problem-books.test.cjs (its rows go last: the golden replay digests the idempotency keys)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
/** the rows, built with the sweep's own helpers: X(id, route, status, setup) and the day, preview and journal it already answers with */
function rows(X, { DAY, MANUAL_PREVIEW, JOURNAL }) {
  const seller = { Gstin: '', LglNm: 'Ponni Stores', Addr1: '1 Market Road', Loc: 'Chennai', Pin: 600001, Stcd: '33' };
  const buyer = { Gstin: '', LglNm: 'Ravi', Pos: '33', Addr1: '2 Temple Street', Loc: 'Chennai', Pin: 600002, Stcd: '33' };
  const invoice = { DocDtls: { Typ: 'INV', No: 'SI/1', Dt: DAY }, currency: 'INR', SellerDtls: seller, BuyerDtls: buyer, ItemList: [{ SlNo: '1', PrdDesc: 'Rice', GstRt: 5, AssAmt: 100, TaxAmt: 5, TotItemVal: 105 }], ValDtls: { AssVal: 100, TaxVal: 5, TotInvVal: 105 } };
  const lacking = ['Your GSTIN is not set.'];
  const kept = { kept: true, reversed_on: null, title: 'Tax invoice', missing: lacking, invoice };
  const older = { kept: false, reversed_on: DAY, number: null, customer: 'Ravi', entry_no: 'SI/1', date: DAY, total_minor: 1000, currency: 'INR' };
  const said = (missing) => ({ kind: 'sale_invoice', paper: { title: 'Tax invoice', missing, kept: true } });
  return [
    X('preview-sale-paper', 'POST /api/books/preview', 200, { body: { event: { kind: 'sale_invoice', amount: 10 } }, patch: { manual: { preview: async () => Object.assign({}, MANUAL_PREVIEW, said(lacking)) } } }),
    X('event-posted-paper', 'POST /api/books/events', 200, { body: { event: 'sale_invoice', amount: 10 }, patch: { manual: { post: async () => Object.assign(said([]), JOURNAL) } } }),
    X('paper-kept', 'GET /api/books/entries/:id/paper', 200, { noKey: true, patch: { paper: { read: async () => kept } } }),
    X('paper-older', 'GET /api/books/entries/:id/paper', 200, { noKey: true, patch: { paper: { read: async () => older } } })
  ];
}
module.exports = { rows };
