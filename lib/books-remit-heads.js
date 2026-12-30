/**
 * lib/books-remit-heads.js — the liabilities an ATO payment clears BESIDE the tax heads (AU pack 1.0.8: PAYG withholding, W-32), and the ONE reader of what a BAS owes
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      remitHeadsOf · remitOwedMinor · withRemitOwed · paidRemitOf · basDue(form, paid) · dueOfNamed(pack, form, named) · totalDueOfNamed · periodDue(…, periodId) · lodgedCandidates · matchLodged · bankPayment (judgeBankPayment · storedSplit · settledWhy · closeFirstWhy · unclosedFor · splitOf) · refuseRemitOverpay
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
  const taxPaid = require('./books-closed-state').totalOfKeys(pack.payHeads, [named.output, named.rcm], shopCurrency); /* ACC-626: every tax head the pack pays, and its reverse charge */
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

const owes = (minor) => MoneyOps.signMinor(minor) > 0;
/** what is still to pay as a closed period says it: a BAS (a return that answers its own total) in its parts, the withholding first and the rest tax; any other return as one figure */
function stillParts(form, stillPayg, total, currency) {
  if (!form || typeof form.total_payable_minor !== 'number') return { still_to_pay_minor: total };
  const payg = owes(MoneyOps.diffMinor(stillPayg, total, currency)) ? total : stillPayg;
  return { still_to_pay_minor: MoneyOps.diffMinor(total, payg, currency), still_payg_minor: payg, still_total_minor: total };
}
/** the same bank payment sent again answers what was stored (the writer compares the lines), never a fresh judgement; null = nothing stored under this reference, or it was reversed */
async function storedSplit(handle, x, pack, ref, words) {
  const seen = await require('./books-store').entryBySource(handle, x.entity, ref);
  if (!seen || seen.reversal_entry_no) return null;
  const rows = await require('./books-store').entryDebitsByRole(handle, x.entity, seen.entry_id),
    taxHead = { head: pack.payHeads[0], output: ((pack.taxLedgers || {})[pack.payHeads[0]] || {}).output },
    heads = {};
  [taxHead].concat(remitHeadsOf(pack)).forEach((item) => {
    const row = rows.find((debit) => debit.role === item.output);
    if (row) heads[item.head] = words(Number(row.dr_minor));
  });
  return { heads };
}
/** a closed BAS already paid with exactly this amount → the sentence naming the day it was paid; null when none was */
async function settledWhy(handle, x, pack, closed, minor, words) {
  for (const periodId of closed) {
    const owing = await periodDue(handle, x.entity, x.s, periodId);
    if (!owing.ok || owes(owing.still_total_minor)) continue;
    const paid = MoneyOps.addMinor(owing.paid_gst_minor, owing.paid_payg_minor, x.cur);
    if (!MoneyOps.isZeroMinor(MoneyOps.diffMinor(paid, minor, x.cur))) continue;
    const named = await require('./books-period').namedPayments(handle, x.entity, x.s, pack, { key: owing.key, end: owing.key }, { legacy: false }),
      paidOn = named.ok && named.lastDate ? ' on ' + require('./books').dateWords(named.lastDate) : '';
    return 'The ' + owing.label + ' ' + pack.returns.short + ' was already paid' + paidOn + ' with ' + words(minor) + ', so nothing was posted. If this is another payment, use the tax payment door and name its period.';
  }
  return null;
}
/** the periods a payment dated `date` could be for that are not closed, oldest first; [] when the date is inside the books' first period (a time before them: posted as before) or no period table can be read */
async function unclosedFor(handle, x, pack, closed, date) {
  const cashReturn = require('./books-cashflow-return'),
    table = cashReturn.returnPeriodsAround(pack, date, await cashReturn.heldQuery(handle, x.entity, pack)),
    booksFrom = (await require('./books-start').owedFromOf(handle, x.entity, x.s)).day;
  if (!table.ok || !booksFrom) return [];
  if (table.periods.some((item) => item.start <= booksFrom && booksFrom <= item.end && date <= item.end)) return [];
  return table.periods.filter((item) => item.start <= date && item.end >= booksFrom && !closed.has(item.period)).sort((first, second) => (first.end < second.end ? -1 : 1));
}
/**
 * a payment that no closed BAS asks for, made while a BAS is still to be closed → "Close it first". A finished period that owes does that; the period that holds the day does it when it holds withholding or the
 * amount is its whole figure.
 */
async function closeFirstWhy(handle, x, pack, closed, minor, date) {
  for (const item of await unclosedFor(handle, x, pack, closed, date)) {
    const due = await periodDue(handle, x.entity, x.s, item.period);
    if (!due.ok) return due.why;
    const running = item.end >= date,
      whole = MoneyOps.isZeroMinor(MoneyOps.diffMinor(due.still_total_minor, minor, x.cur));
    if (owes(due.still_total_minor) && (!running || whole || owes(due.still_payg_minor))) return 'Close the ' + due.label + ' ' + pack.returns.short + ' first, then enter this payment. To pay part of it before that, use the tax payment door and name the period.';
  }
  return null;
}
/** the split of the ONE closed BAS the amount pays in full */
function splitOf(pack, match, words) {
  const heads = {};
  if (match.still_gst_minor) heads[pack.payHeads[0]] = words(match.still_gst_minor);
  if (match.still_payg_minor) heads[remitHeadsOf(pack)[0].head] = words(match.still_payg_minor);
  return { heads, tax_period: match.key };
}
/** the bank door's judgement inside one handle → the split, a refusal thrown in words, or null (the one-head path) */
async function judgeBankPayment(handle, x, pack, minor, deps) {
  const words = (value) => deps.toRupees(value, x.cur),
    held = await storedSplit(handle, x, pack, deps.ref, words);
  if (held) return held;
  const closed = await require('./books-cashflow-return').closedReturnsOf(handle, x.entity, x.s);
  if (!closed) throw deps.refuse('The closed periods could not be read, so nothing was posted. Try again in a minute.');
  const candidates = await lodgedCandidates(handle, x.entity, x.s),
    found = matchLodged(candidates, minor, words, { form: (pack.returns && pack.returns.short) || 'return', tax: String(pack.payHeads[0]).toUpperCase() }, x.cur); /* the pack's own words for the form and the tax head, none written here */
  if (found.match) return splitOf(pack, found.match, words);
  const settled = await settledWhy(handle, x, pack, closed, minor, words);
  if (settled) throw deps.refuse(settled);
  if (candidates.some((item) => owes(item.still_payg_minor))) throw deps.refuse(found.why);
  const closeFirst = candidates.length ? null : await closeFirstWhy(handle, x, pack, closed, minor, deps.date);
  if (closeFirst) throw deps.refuse(closeFirst);
  return null;
}
/**
 * a bank-line payment to the tax office in a pack with remit heads (AU 1.0.8): { heads (major, per head), tax_period } from the ONE lodged BAS it pays in full; refused in words when it was already paid or a BAS is
 * still to be closed (ACC-591); null where the pack has none, or for a part of a tax-only BAS (the one-head path). deps = { refuse, toRupees, date, ref }
 */
async function bankPayment(x, pack, minor, deps) {
  if (!remitHeadsOf(pack).length) return null;
  return require('../db').withEntity(x.entity, (handle) => judgeBankPayment(handle, x, pack, minor, deps));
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

module.exports = { stillParts, dueOfNamed, totalDueOfNamed, basNetOf, taxLedgersOf, remitHeadsOf, remitOwedMinor, withRemitOwed, paidRemitOf, basDue, basGstOf, periodDue, lodgedCandidates, matchLodged, bankPayment, refuseRemitOverpay };
