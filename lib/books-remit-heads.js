/**
 * lib/books-remit-heads.js — the liabilities an ATO payment clears BESIDE the tax heads (AU pack 1.0.8: PAYG withholding, W-32), and the ONE reader of what a BAS owes
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      remitHeadsOf(pack) · remitOwedMinor(pack, balances) · basDue(form) · splitBankPayment: the pack's remitHeads with their ledger role, what the ledger owes on each, and what one BAS form owes by liability (GST, PAYG, total)
 * CALLED BY books-period.js (gstPay · refuseOverpay · gstPayableAt · namedPayments · storedPayment), books-cashflow-return.js (the BAS line), books-manual.js (the bank-line tax payment)
 * FLOW      pack.remitHeads + pack.taxLedgers[head].output ──▶ the head's ledger role ──▶ credit balance (what is owed) ; a BAS form ──▶ { gst_minor, payg_minor, total_minor } read from the form's own payable_minor, payg_payable_minor and total_payable_minor (the pack adds them up, never this file)
 * CARD      16-finance/month-and-year-end
 */
'use strict';

/** the pack's remit heads as [{ head, output }] (output = the ledger role the payment debits); a pack without remitHeads (every country but AU 1.0.8) answers [] */
function remitHeadsOf(pack) {
  const heads = pack && Array.isArray(pack.remitHeads) ? pack.remitHeads : [];
  return heads.map((head) => ({ head, output: ((pack.taxLedgers || {})[head] || {}).output })).filter((item) => item.output);
}

/** what the ledger owes on each remit head as at the balances read: { head: minor } — a credit balance is owed, a debit one is nothing (never negative) */
function remitOwedMinor(pack, balances) {
  const out = {};
  remitHeadsOf(pack).forEach((item) => {
    const net = balances.byRole[item.output] ? Number(balances.byRole[item.output].net_minor) : 0;
    out[item.head] = net < 0 ? -net : 0;
  });
  return out;
}

/** what a BAS form owes by liability → { gst_minor, payg_minor, total_minor }: the figures the pack's BAS answer carries (payable_minor stays GST only); a form without them (an older pack, another country) owes its payable_minor and no PAYG */
function basDue(form) {
  const gst = Number((form && form.payable_minor) || 0),
    hasTotal = form && typeof form.total_payable_minor === 'number',
    payg = hasTotal ? Number(form.payg_payable_minor || 0) : 0;
  return { gst_minor: gst, payg_minor: payg, total_minor: hasTotal ? form.total_payable_minor : gst };
}

/**
 * one bank amount paid to the tax office, split across the heads by what the books owe (the BAS's own figures): { heads: { head: minor } } when it is the whole owed (GST and each remit head), { heads: null } when the pack
 * has no remit head or no remit liability stands (the caller's one-head path), else { why } — a partial payment is never split silently. owedGst = the pack's one tax head's owed minor; owedRemit = remitOwedMinor
 */
function splitBankPayment(pack, owedGst, owedRemit, minor, words) {
  if (!remitHeadsOf(pack).length) return { heads: null };
  const remitTotal = Object.keys(owedRemit).reduce((sum, head) => sum + owedRemit[head], 0);
  if (!remitTotal) return { heads: null };
  if (minor !== owedGst + remitTotal) return { why: 'This payment is not the whole of what the ATO is owed (' + words(owedGst) + ' GST and ' + words(remitTotal) + ' PAYG withholding, ' + words(owedGst + remitTotal) + ' together). Pay it in full, or say how it splits through the tax payment door (POST /gst/pay).' };
  const heads = {};
  if (owedGst) heads[pack.payHeads[0]] = owedGst;
  Object.keys(owedRemit).forEach((head) => { if (owedRemit[head]) heads[head] = owedRemit[head]; });
  return { heads };
}

module.exports = { remitHeadsOf, remitOwedMinor, basDue, splitBankPayment };
