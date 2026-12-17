/**
 * books-hooks-receipt.js — the questions a counter receipt of their bill asks before it posts (a part of books-hooks.js, split out to keep its size row)
 * OWNER     cb-accounting (the posting) with cb-operations (the receipt)
 * RISK      money (a receipt that passes posts a purchase bill)
 * OWNS      receiptSupplierName · receiptSupplierOf · receiptLinesWait · receiptUnreadableWait: who the supplier is, and the waits for no lines, an unknown state, an unreadable total (each a verdict, or null)
 * CALLED BY lib/books-hooks.js (receiptBill, the one that compares their total with the lines and posts)
 * FLOW      a receipt's input · entry · invoice ──▶ the name · the supplier · the first wait that applies ──▶ receiptBill goes on to the comparison
 * CARD      16-finance/books-posting
 */
'use strict';

/** the supplier a receipt names: the input's party, else the seller on the rail; null when neither */
function receiptSupplierOf(input, entry) {
  return input.party || (entry.seller && entry.seller.entity_id) || null;
}
/** the supplier's name as the receipt says it: the seller's legal name, else the party's, else "the supplier" */
function receiptSupplierName(entry, business) {
  const seller = entry.seller && entry.seller.LglNm;
  const party = business.party && business.party.name;
  return String(seller || party || '').trim() || 'the supplier';
}
/** a receipt with no lines to post waits and says so — else null */
function receiptLinesWait(invoice, no, name) {
  if (!invoice || !(invoice.ItemList || []).length) return { kind: 'queue', why: 'Bill ' + no + ' from ' + name + ' has no lines to post.' };
  return null;
}
/** a receipt that waits because the supplier's state or the bill's total cannot be read — else null */
function receiptUnreadableWait(invoice, theirBill, name, no) {
  const taxed = (invoice.ItemList || []).some((item) => Number(item.GstRt) > 0);
  if (taxed && invoice._cb && invoice._cb.supply === 'unknown')
    return {
      kind: 'queue',
      wait: 'state',
      why:
        'Bill ' +
        no +
        ' from ' +
        name +
        ' carries ' +
        String(invoice._cb.scheme || 'tax').toUpperCase() +
        ' but their state is not known — add their tax number to the supplier, then this posts.'
    };
  if (theirBill.total == null || theirBill.total === '' || !isFinite(Number(theirBill.total)))
    return { kind: 'queue', why: 'Bill ' + no + ' from ' + name + ' has no readable total.' };
  return null;
}

module.exports = { receiptSupplierName, receiptSupplierOf, receiptLinesWait, receiptUnreadableWait };
