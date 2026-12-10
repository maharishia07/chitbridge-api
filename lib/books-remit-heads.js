/**
 * lib/books-remit-heads.js — the liabilities an ATO payment clears BESIDE the tax heads (AU pack 1.0.8: PAYG withholding, W-32), and the ONE reader of what a BAS owes
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      remitHeadsOf · remitOwedMinor · withRemitOwed · paidRemitOf · basDue(form, paid) · periodDue(…, periodId) · lodgedCandidates · matchLodged · bankPayment · refuseRemitOverpay
 * CALLED BY books-period.js (gstPay · namedPayments · storedPayment · gstPayableAt), books-cashflow-return.js (the BAS line), books-manual.js (the bank-line tax payment)
 * FLOW      pack.remitHeads + taxLedgers[head].output ──▶ the head's ledger role ; a period ──▶ its BAS form (the engine's payable_minor, payg_payable_minor, total_payable_minor) + the payments NAMING it (books-period.namedPayments) ──▶ basDue ──▶ still to pay per head ; a bank amount ──▶ the ONE lodged (closed) BAS whose still-to-pay total it equals, else a plain question listing the candidates
 * CARD      16-finance/month-and-year-end
 * NOTE      a closed period's months are locked by its close, so its W2 read from the form cannot move after the close (a pay run cannot be back-dated into it, and a reversal is dated in a later period); no ledger balance is ever used to split a payment
 */
'use strict';

/** the pack's tax-head ledgers { head: { output, input, rcm } } WITHOUT its remit heads (PAYG withholding is paid with the tax but is not a tax: no GST figure, G1 or tax role reads it); a pack without remitHeads answers its taxLedgers unchanged. The ONE place a lib file enumerates taxLedgers */
function taxLedgersOf(pack) {
  const ledgers = (pack && pack.taxLedgers) || {}, remit = pack && Array.isArray(pack.remitHeads) ? pack.remitHeads : [];
  if (!remit.length) return ledgers;
  return Object.fromEntries(Object.entries(ledgers).filter(([head]) => !remit.includes(head)));
}
/** the pack's remit heads as [{ head, output }] (output = the ledger role the payment debits); a pack without remitHeads (every country but AU 1.0.8) answers [] */
function remitHeadsOf(pack) {
  const heads = pack && Array.isArray(pack.remitHeads) ? pack.remitHeads : [];
  return heads.map((head) => ({ head, output: ((pack.taxLedgers || {})[head] || {}).output })).filter((item) => item.output);
}

/** what the ledger owes on each remit head as at the balances read: { head: minor } — the cash position's "owed in all" (never used to split a payment) */
function remitOwedMinor(pack, balances) {
  const out = {};
  remitHeadsOf(pack).forEach((item) => {
    const net = balances.byRole[item.output] ? Number(balances.byRole[item.output].net_minor) : 0;
    out[item.head] = net < 0 ? -net : 0;
  });
  return out;
}

/** gstPayableAt's answer with what the ledger owes on the remit heads added to payable_minor and named in remit_minor; the answer unchanged where the pack has none (or none is owed) */
function withRemitOwed(answer, pack, balances) {
  const owed = remitOwedMinor(pack, balances),
    total = Object.keys(owed).reduce((sum, head) => sum + owed[head], 0);
  return total ? Object.assign(answer, { payable_minor: answer.payable_minor + total, remit_minor: owed }) : answer;
}

/** the remit heads' paid minor read from the debit rows of a stored payment entry → { head: minor } */
function paidRemitOf(pack, rows) {
  const out = {};
  remitHeadsOf(pack).forEach((item) => {
    const row = rows.find((debit) => debit.role === item.output);
    if (row) out[item.head] = row.dr_minor;
  });
  return out;
}

/**
 * what one BAS form owes by liability and what is still to pay after the payments NAMING its period (paid = { gst_minor, payg_minor }): payable_minor stays GST only (1A − 1B), the PAYG share is the
 * form's own payg_payable_minor; a form without them (an older pack, another country) owes its payable_minor and no PAYG
 */
function basDue(form, paid) {
  const gstMinor = Number((form && form.payable_minor) || 0),
    hasTotal = !!form && typeof form.total_payable_minor === 'number',
    paygMinor = hasTotal ? Number(form.payg_payable_minor || 0) : 0,
    given = paid || {},
    paidGst = Number(given.gst_minor || 0),
    paidPayg = Number(given.payg_minor || 0),
    stillGst = Math.max(0, gstMinor - paidGst),
    stillPayg = Math.max(0, paygMinor - paidPayg);
  return {
    gst_minor: gstMinor,
    payg_minor: paygMinor,
    total_minor: hasTotal ? form.total_payable_minor : gstMinor,
    paid_gst_minor: paidGst,
    paid_payg_minor: paidPayg,
    still_gst_minor: stillGst,
    still_payg_minor: stillPayg,
    still_total_minor: stillGst + stillPayg
  };
}

/** one form's figure for a period: the total the return owes (basDue: GST and PAYG), its start, and for a BAS (a form that carries the total) the GST 1A − 1B beside it (the Dashboard's tax tile reads both from the return, never works them out) */
function periodFigureOf(form) {
  const due = basDue(form);
  return Object.assign({ payable_minor: due.total_minor, start: form.period.start }, typeof form.total_payable_minor === 'number' ? { gst_minor: due.gst_minor } : {});
}
/** one period's due: its form (the engine's figures) and what was paid naming it, through basDue → { ok, period, key, label, …basDue } or { ok: false, why } when the payments cannot be read */
async function periodDue(handle, entity, shop, periodId) {
  const periods = require('./books-period'),
    pack = require('./books').packOf(shop),
    asked = Object.assign({}, await require('./books-cashflow-return').heldQuery(handle, entity, pack), { period: periodId }), /* the shop's held return frequency (monthly BAS), through the ONE reader: else the quarterly table is offered */
    span = periods.closeSpan(shop, asked, pack),
    form = await periods.taxReturn(entity, shop, asked, handle),
    named = await periods.namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!named.ok) return { ok: false, why: named.note };
  const paidPayg = remitHeadsOf(pack).reduce((sum, item) => sum + (named.output[item.head] || 0), 0);
  return Object.assign({ ok: true, period: periodId, key: span.key, label: span.label }, basDue(form, { gst_minor: named.output[pack.payHeads[0]] || 0, payg_minor: paidPayg }));
}

/** the lodged (closed) BAS periods that still have something to pay, each with its due → [periodDue]; [] when the closed returns cannot be read */
async function lodgedCandidates(handle, entity, shop) {
  const closed = await require('./books-cashflow-return').closedReturnsOf(handle, entity, shop),
    out = [];
  for (const periodId of closed || []) {
    const owing = await periodDue(handle, entity, shop, periodId);
    if (owing.ok && owing.still_total_minor > 0) out.push(owing);
  }
  return out;
}

/** the ONE candidate whose still-to-pay total equals the amount → { match }, else { why } naming the candidates (none or several match, or the amount is only part of one); never split by a ledger balance */
function matchLodged(candidates, minor, words, names) {
  const hits = candidates.filter((item) => item.still_total_minor === minor),
    list = candidates.map((item) => item.label + ': ' + words(item.still_gst_minor) + ' ' + names.tax + ' + ' + words(item.still_payg_minor) + ' PAYG withheld = ' + words(item.still_total_minor)).join('; ');
  if (hits.length === 1) return { match: hits[0] };
  const lead = hits.length ? 'More than one lodged ' + names.form + ' comes to ' + words(minor) + ', so say which period through the tax payment door (POST /gst/pay). ' : 'No lodged ' + names.form + ' comes to exactly ' + words(minor) + '. ';
  return { why: lead + (list ? 'Still to pay: ' + list + '. Pay one period in full, or use the tax payment door (POST /gst/pay) for a part.' : 'No lodged ' + names.form + ' has anything still to pay.') };
}

/**
 * a bank-line payment to the tax office in a pack with remit heads (AU 1.0.8): { heads (major, per head), tax_period } from the ONE lodged BAS it pays in full, a plain question otherwise; null
 * where the pack has none, or no lodged BAS owes PAYG (the one-head path, as before). deps = { refuse, toRupees }
 */
async function bankPayment(x, pack, minor, deps) {
  if (!remitHeadsOf(pack).length) return null;
  const candidates = await require('../db').withEntity(x.entity, (handle) => lodgedCandidates(handle, x.entity, x.s)),
    words = (value) => deps.toRupees(value, x.cur);
  if (!candidates.some((item) => item.still_payg_minor > 0)) return null;
  const found = matchLodged(candidates, minor, words, { form: (pack.returns && pack.returns.short) || 'return', tax: String(pack.payHeads[0]).toUpperCase() }); /* the pack's own words for the form and the tax head, none written here */
  if (found.why) throw deps.refuse(found.why);
  const heads = {};
  if (found.match.still_gst_minor) heads[pack.payHeads[0]] = words(found.match.still_gst_minor);
  if (found.match.still_payg_minor) heads[remitHeadsOf(pack)[0].head] = words(found.match.still_payg_minor);
  return { heads, tax_period: found.match.key };
}

/** POST /gst/pay: each remit head's amount against THIS period's still-to-pay (its W2 less what was paid naming it), never the ledger balance; refuse builds the refusal */
async function refuseRemitOverpay(handle, entity, shop, span, paidMinor, refuse) {
  const pack = require('./books').packOf(shop),
    asked = remitHeadsOf(pack).filter((item) => paidMinor[item.head] > 0);
  if (!asked.length || !span.period) return;
  const owing = await periodDue(handle, entity, shop, span.period.period),
    words = (value) => require('./books-period').toRupees(value, require('./books').curOf(shop));
  if (!owing.ok) throw refuse(owing.why);
  asked.forEach((item) => {
    if (paidMinor[item.head] > owing.still_payg_minor) throw refuse('That is more than ' + owing.label + ' still owes of the tax withheld from wages: ' + words(owing.still_payg_minor) + ' to pay, ' + words(paidMinor[item.head]) + ' entered.');
  });
}

module.exports = { taxLedgersOf, remitHeadsOf, remitOwedMinor, withRemitOwed, paidRemitOf, basDue, periodFigureOf, periodDue, lodgedCandidates, matchLodged, bankPayment, refuseRemitOverpay };
