/**
 * lib/books-remit-heads.js — the liabilities an ATO payment clears BESIDE the tax heads (AU pack 1.0.8: PAYG withholding, W-32), and the ONE reader of what a BAS owes
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      remitHeadsOf · remitOwedMinor · withRemitOwed · paidRemitOf · basDue(form, paid) · dueOfNamed(pack, form, named) · totalDueOfNamed · periodDue(…, periodId) · lodgedCandidates · matchLodged · bankPayment · refuseRemitOverpay
 * CALLED BY books-period.js (gstPay · namedPayments · storedPayment · gstPayableAt), books-cashflow-return.js (the BAS line), books-manual.js (the bank-line tax payment)
 * FLOW      pack.remitHeads + taxLedgers[head].output ──▶ the head's ledger role ; a period ──▶ its BAS form (the engine's payable_minor, payg_payable_minor, total_payable_minor) + the payments NAMING it (books-period.namedPayments) ──▶ basDue ──▶ still to pay per head ; a bank amount ──▶ the ONE lodged (closed) BAS whose still-to-pay total it equals, else a plain question listing the candidates
 * CARD      16-finance/month-and-year-end
 * NOTE      a closed period's months are locked by its close, so its W2 read from the form cannot move after the close (a pay run cannot be back-dated into it, and a reversal is dated in a later period); no ledger balance is ever used to split a payment
 */
'use strict';
const MoneyOps = require('./books-money-ops'); /* the engine's value-type operators */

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
function withRemitOwed(answer, pack, balances, currency) {
  const owed = remitOwedMinor(pack, balances),
    total = MoneyOps.sumMinor(Object.keys(owed), currency, (head) => owed[head]);
  return total ? Object.assign(answer, { payable_minor: MoneyOps.addMinor(answer.payable_minor, total, currency), remit_minor: owed }) : answer;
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

/** the GST a form owes (the engine's payable_minor); a form with none owes 0 */
const gstOf = (form) => Number((form && form.payable_minor) || 0);
/**
 * what one BAS form owes by liability and what is still to pay after the payments NAMING its period (paid = { gst_minor, payg_minor }): payable_minor stays GST only (1A − 1B), the PAYG share is the
 * form's own payg_payable_minor; a form without them (an older pack, another country) owes its payable_minor and no PAYG
 */
function basDue(form, paid, currency) {
  const gstMinor = gstOf(form),
    hasTotal = !!form && typeof form.total_payable_minor === 'number',
    paygMinor = hasTotal ? Number(form.payg_payable_minor || 0) : 0,
    given = paid || {},
    paidGst = Number(given.gst_minor || 0),
    paidPayg = Number(given.payg_minor || 0),
    stillGst = Math.max(0, MoneyOps.diffMinor(gstMinor, paidGst, currency)),
    stillPayg = Math.max(0, MoneyOps.diffMinor(paygMinor, paidPayg, currency));
  return {
    gst_minor: gstMinor,
    payg_minor: paygMinor,
    total_minor: hasTotal ? form.total_payable_minor : gstMinor,
    paid_gst_minor: paidGst,
    paid_payg_minor: paidPayg,
    still_gst_minor: stillGst,
    still_payg_minor: stillPayg,
    still_total_minor: MoneyOps.addMinor(stillGst, stillPayg, currency)
  };
}

/** a BAS's GST 1A − 1B beside its total (the Dashboard's tax tile reads it from the return, never works it out); undefined for a form with no total (NZ, AE: one figure) */
function basGstOf(form) {
  return form && typeof form.total_payable_minor === 'number' ? gstOf(form) : undefined;
}
/** a BAS's SIGNED GST (1A − 1B, the return's own net_minor: negative = a refund) beside its total; undefined for a form with no total (NZ, AE). Carried from the form, never worked out; PAYG is NOT netted against it (the total stays max(0,GST) + PAYG) */
function basNetOf(form) {
  return form && typeof form.total_payable_minor === 'number' && typeof form.net_minor === 'number' ? form.net_minor : undefined;
}
/** a return read refused because the period named is not one of the shop's (422 RETURN_PERIOD_UNKNOWN) → { refused, why }; any other failure is thrown on */
function notAPeriod(failure) {
  if (!failure || failure.code !== 'RETURN_PERIOD_UNKNOWN') throw failure;
  return { refused: true, why: failure.message };
}
/** one period's due: its form (the engine's figures) and what was paid naming it, through basDue → { ok, period, key, label, …basDue } or { ok: false, why } when the payments cannot be read */
async function periodDue(handle, entity, shop, periodId) {
  const periods = require('./books-period'),
    pack = require('./books').packOf(shop),
    asked = Object.assign({}, await require('./books-cashflow-return').heldQuery(handle, entity, pack), { period: periodId }), /* the shop's held return frequency (monthly BAS), through the ONE reader: else the quarterly table is offered */
    span = periods.closeSpan(shop, asked, pack),
    form = await periods.taxReturn(entity, shop, Object.assign({ [require('./books-closed-state').FIGURE_ONLY]: true }, asked), handle).catch(notAPeriod); /* booksfix2-1224: a stored id the shop's table no longer lists is one period with no due, never the end of the whole list */
  if (form.refused) return { ok: false, why: form.why };
  const named = await periods.namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!named.ok) return { ok: false, why: named.note };
  return Object.assign({ ok: true, period: periodId, key: span.key, label: span.label }, dueOfNamed(pack, form, named));
}
/** a period's form against the payments NAMING it (named = books-period.namedPayments' answer, read ok) → basDue: the ONE pairing of the two (periodDue here, the return page's closed state) */
function dueOfNamed(pack, form, named) {
  const shopCurrency = pack.currency, /* the shop's pack currency, the same one books.curOf answers */
    paidPayg = MoneyOps.sumMinor(remitHeadsOf(pack), shopCurrency, (item) => named.output[item.head] || 0);
  const taxPaid = MoneyOps.sumMinor(pack.payHeads, shopCurrency, (head) => MoneyOps.addMinor(named.output[head] || 0, (named.rcm || {})[head] || 0, shopCurrency)); /* ACC-626: every tax head the pack pays, and its reverse charge */
  return basDue(form, { gst_minor: taxPaid, payg_minor: paidPayg }, shopCurrency);
}
/** the same, only for a form that carries a total to pay (a BAS); null for a form with one figure (the closed card then says its tax alone) */
function totalDueOfNamed(pack, form, named) {
  return form && typeof form.total_payable_minor === 'number' ? dueOfNamed(pack, form, named) : null;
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
function matchLodged(candidates, minor, words, names, currency) {
  const hits = candidates.filter((item) => MoneyOps.isZeroMinor(MoneyOps.diffMinor(item.still_total_minor, minor, currency))),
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
  const found = matchLodged(candidates, minor, words, { form: (pack.returns && pack.returns.short) || 'return', tax: String(pack.payHeads[0]).toUpperCase() }, x.cur); /* the pack's own words for the form and the tax head, none written here */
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
    if (MoneyOps.signMinor(MoneyOps.diffMinor(paidMinor[item.head], owing.still_payg_minor, require('./books').curOf(shop))) > 0) throw refuse('That is more than ' + owing.label + ' still owes of the tax withheld from wages: ' + words(owing.still_payg_minor) + ' to pay, ' + words(paidMinor[item.head]) + ' entered.');
  });
}

module.exports = { dueOfNamed, totalDueOfNamed, basNetOf, taxLedgersOf, remitHeadsOf, remitOwedMinor, withRemitOwed, paidRemitOf, basDue, basGstOf, periodDue, lodgedCandidates, matchLodged, bankPayment, refuseRemitOverpay };
