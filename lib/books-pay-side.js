'use strict';
/**
 * lib/books-pay-side.js — B6-12: which control account a payment touches is decided by the PARTY's role in the document, not by the direction alone.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      sideOf(on, direction) → 'customer' | 'supplier' · partySide(S, handle, entity, party, direction, probe, opts) · paySideOf(deps, ...) · recordSide(deps, h, entity, p) · sideOfAccount(controlOf, h, e, account) · usualSide(direction) · isRefund(side, direction) · refundRows(side, direction, rows) · journalOf(paymentEvent, side, payment, row, pack, opts) · refundEvent(payment, row, modeRole, options) (money paid BACK to a customer, or refunded by a supplier)
 * CALLED BY lib/books.js proposeFor · settleBills (allocation side) · writeChequeStep · askDuplicateRule · postPaymentEntry (the ONE reader of that choice)
 * CARD      14-accounting/README
 * FLOW      direction in  ──▶ the customer's Debtors (a supplier-only party refunding us: Creditors)
 *           direction out ──▶ the supplier's Creditors (a customer-only party we refund: Debtors). The two refunds (out to a customer, in from a supplier) post as the engine's `manual` event, since no engine event does
 * A party on BOTH lists keeps the direction's usual side (in → customer, out → supplier). FIN-146: a party whose role gives the OTHER side still pays the usual side when a bill is open there (and holds no credit to refund); later calls read the payment's own rows. Nothing is calculated here; the amount is the payment's own minor figure.
 * ⚠️ Law is not a switch: this picks a ledger the document already names, it changes no rule.
 */
/** the side from the party's list flags `on` = { customer, supplier } and the direction */
function sideOf(on, direction) {
  const flags = on || {};
  if (direction === 'in') return flags.customer || !flags.supplier ? 'customer' : 'supplier';
  return flags.supplier || !flags.customer ? 'supplier' : 'customer';
}
/** the side a payment's direction usually settles: in → customer (Debtors), out → supplier (Creditors) */
const usualSide = (direction) => (direction === 'in' ? 'customer' : 'supplier');
/**
 * the side of ONE payment — the only decider (FIN-146). Order: (1) opts.side, already decided for this payment · (2) opts.payment_id: the side whose control account holds the payment's own
 * pay:<id> rows (stable once the bill it paid is at 0) · (3) record time: the party's list flags + direction (sideOf); when that is the UNUSUAL side (out → customer, in → supplier) an OPEN BILL
 * on the direction's usual control wins, unless the flag side holds a credit to refund (a customer's advance is refunded first, B6-12). `probe` = { paymentSide(id), openBill(side), hasCredit(side) } from books.js.
 */
async function partySide(store, handle, entity, party, direction, probe, opts) {
  const given = opts || {};
  if (given.side) return given.side;
  const ownSide = given.payment_id && probe ? await probe.paymentSide(given.payment_id) : null;
  if (ownSide) return ownSide;
  const flagSide = sideOf(party ? await store.partyOn(handle, entity, party) : null, direction);
  return recordTimeSide(flagSide, usualSide(direction), probe);
}
/** step (3) of partySide: the flag side stands, unless it is the unusual side and an open bill sits on the usual one with no credit on the flag side to refund first */
async function recordTimeSide(flagSide, usual, probe) {
  if (flagSide === usual || !probe) return flagSide;
  return (await probe.openBill(usual)) && !(await probe.hasCredit(flagSide)) ? usual : flagSide;
}
/**
 * paySideOf(deps, handle, entity, party, direction, opts) — books.js's paySide: builds the probe partySide reads (the control account's open rows, through the one reader of the engine's outstanding).
 * deps = { S, E, controlOf, partyItems } from books.js. probe = { paymentSide(id), openBill(side), hasCredit(side) }.
 */
function paySideOf(deps, handle, entity, party, direction, opts) {
  const sideItems = async (side) => deps.partyItems(handle, entity, party, (await deps.controlOf(handle, entity, side)).account_id);
  const standing = async (side) => { const items = await sideItems(side); return items.length ? Object.values(deps.E.receivables().outstanding(items).by_ref) : []; };
  const probe = {
    paymentSide: async (id) => { for (const side of ['supplier', 'customer']) if ((await sideItems(side)).some((item) => item.ref === 'pay:' + id)) return side; return null; },
    openBill: async (side) => (await standing(side)).some((x) => x.kind === 'bill' && x.outstanding_minor > 0),
    hasCredit: async (side) => (await standing(side)).some((x) => x.outstanding_minor < 0)
  };
  return partySide(deps.S, handle, entity, party, direction, probe, opts);
}
/**
 * recordSide(deps, h, entity, p) — FIN-146: the side of a payment being recorded, decided once. When the party's role gives the unusual side the answer depends on what is open, so both controls are
 * locked first (debtors, then creditors: one fixed order) and read under the lock — a second payment waiting here sees the first one's rows. deps = { S, controlOf, paySide } from books.js.
 */
async function recordSide(deps, h, entity, p) {
  const flags = p.party_id ? await deps.S.partyOn(h, entity, p.party_id) : null;
  const roleSide = sideOf(flags, p.direction);
  if (roleSide === usualSide(p.direction)) return roleSide; /* the usual side: nothing to read, nothing changed from before */
  for (const side of ['customer', 'supplier']) await deps.S.lockParty(h, entity, p.party_id, (await deps.controlOf(h, entity, side)).account_id);
  return deps.paySide(h, entity, p.party_id, p.direction);
}
/** a refund, not the usual payment: money paid OUT to a customer, or money IN from a supplier (the engine's payment events post only the usual two) */
const isRefund = (side, direction) => (direction === 'out') === (side === 'customer');
/** FIN-146b: a held cheque's rows come from the engine's itemsOfPayment, which shapes them as a RECEIPT (pending −amount). A cheque that is a refund (out to a customer, in from a supplier) holds +amount, so its cleared money row takes the refund's sign (the same rule as refundEvent's row) */
function refundRows(side, direction, rows) {
  return isRefund(side, direction) ? rows.map((row) => (row.pending_minor == null ? row : Object.assign({}, row, { pending_minor: -row.pending_minor }))) : rows;
}
/** money paid back to a customer (Dr Debtors · Cr the mode) or refunded by a supplier (Dr the mode · Cr Creditors), as the manual journal, in the payment's own refs so the party rows and allocation read it as the payment */
function refundEvent(payment, row, modeRole, options) {
  const Money = require('./books-cashflow');
  const amount = Money.fromMinor(payment.amount_minor, payment.currency);
  return Object.assign({
    type: 'manual',
    owner: true,
    narration: payment.direction === 'out' ? 'Refund to customer' : 'Refund from supplier',
    party: payment.party_id,
    currency: payment.currency,
    date: options.date,
    lines: payment.direction === 'out' ? [{ account: 'debtors', dr: amount, cr: 0, party: payment.party_id }, { account: modeRole, dr: 0, cr: amount }] : [{ account: modeRole, dr: amount, cr: 0 }, { account: 'creditors', dr: 0, cr: amount, party: payment.party_id }],
    ref: 'pay:' + row.payment_id,
    source_ref: 'pay:' + row.payment_id,
    doc_ref: 'pay:' + row.payment_id,
    payment_id: row.payment_id,
    by: options.by
  });
}
/** the ONE composition of a payment's journal event (FIN-146b): a refund (out to a customer, in from a supplier) is refundEvent, every other payment is books.js paymentEvent (passed in); used at record time and when a cheque clears */
function journalOf(paymentEvent, side, payment, row, pack, opts) {
  if (!isRefund(side, payment.direction)) return paymentEvent(row, opts);
  return refundEvent(payment, row, payment.account_code || pack.chart.paymentModes[opts.mode || payment.mode], { date: opts.date, by: opts.by });
}
/** the side whose control IS this account (the advice read already holds the account of the payment's own rows, so it asks no second items read); null when neither */
async function sideOfAccount(controlOf, handle, entity, account_id) {
  for (const side of ['customer', 'supplier']) if (account_id && (await controlOf(handle, entity, side)).account_id === account_id) return side;
  return null;
}
module.exports = { sideOfAccount, journalOf, refundRows, sideOf, partySide, paySideOf, recordSide, usualSide, isRefund, refundEvent };
