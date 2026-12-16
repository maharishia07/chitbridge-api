'use strict';
/**
 * lib/books-bad-debt.js — ACC-418: the invoice a bad-debt write-off (or its recovery) is made against, read from the books for the posting engine.
 * OWNER     cb-accounting
 * OWNS      adjusted (the route's one call) · invoiceOf (the GST actually charged on the named invoice and its gross, from its own posted tax lines) · openOn (what is still open on it) · withInvoice (an event gains `invoice` when the pack asks for it) · notAdjusted (the one sentence, in the pack's own tax word)
 * CALLED BY routes/books.js POST /write-off · POST /write-off/recover
 * RISK      money
 * FLOW      against_ref (the bill's chit id) → its unreversed entries' tax-role and debtors lines (books-store.inputTaxOfChits, one read, a wide window) → { gross_minor, tax_minor } → the event
 * CARD      14-accounting/README
 * The engine (posting write_off / write_off_recovery, the pack's tax.badDebt row) does the split; a pack without the row, no ref, or a ref that holds no tax line leaves the event as it was: the whole amount goes to bad debts, never a guess.
 */
const Store = require('./books-store');
const WHOLE_LIFE = ['0001-01-01', '9999-12-31']; /* the window is every date: a bill is read as it stands, not as of a month */
const CHIT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** the pack's tax.badDebt row names the tax head whose output ledger holds the GST of a sale; null when the pack has no such row */
function outputRoleOf(pack) {
  const rule = pack && pack.tax && pack.tax.badDebt,
    head = rule && pack.taxLedgers && pack.taxLedgers[rule.head];
  return (head && head.output) || null;
}

/** → { gross_minor, tax_minor } | null: the debtors and output-tax lines the named bill's own unreversed entries carry (a credit-noted part is already out of both) */
async function invoiceOf(handle, entity, pack, againstRef) {
  const role = outputRoleOf(pack),
    ref = String(againstRef || '');
  if (!role || !CHIT.test(ref)) return null;
  const read = await Store.inputTaxOfChits(handle, entity, [ref], [role, 'debtors'], WHOLE_LIFE[0], WHOLE_LIFE[1]),
    held = read[ref.toLowerCase()] || read[ref] || {},
    tax = -Number(held[role] || 0),
    gross = Number(held.debtors || 0);
  return positive(tax) && positive(gross) ? { gross_minor: gross, tax_minor: tax } : null;
}
/** a whole amount of minor units above nothing */
const positive = (minor) => Number.isSafeInteger(minor) && minor > 0;

/**
 * openOn(handle, entity, party, ref) → what is still open on that sale in the customer's rows (the same read and the same engine figure a debit note is judged by,
 * books-debit-check.openOf), or null when the customer holds no such bill. AU GST Act s.21-5(1)(b): only consideration NOT received carries its GST back, so a paid
 * sale, or one already written off, gives the engine open 0 and no tax line (critic 29 Nov: a second write-off claimed the GST twice).
 */
async function openOn(handle, entity, party, ref) {
  return (await saleOfParty(handle, entity, party, ref)).open;
}
/**
 * saleOfParty(handle, entity, party, typed) → { ref, items, entry_id, open }: the ONE resolution of a sale named by a person (an invoice number, an entry id or number, a chit id) among THIS customer's own rows
 * (books-bill-ref.namedRef): the ref the rows hold it under, the entry that posted it (null when the customer holds none), and what is still open (null when the customer holds no such bill).
 */
async function saleOfParty(handle, entity, party, typed) {
  const books = require('./books');
  const items = await books.partyItems(handle, entity, party, (await books.controlOf(handle, entity, 'customer')).account_id),
    ref = (await require('./books-bill-ref').namedRef(handle, entity, items, typed)) || typed,
    row = items.find((item) => String(item.ref) === String(ref) && require('./books-money-ops').signMinor(item.amount_minor, { blank: 'zero' }) > 0); // a ref with no amount counts as none: it is not the open item the write-off names
  return { ref, items, entry_id: (row && row.entry_id) || null, open: require('./books-debit-check').openOf(items, ref, require('./books-engines').receivables()) };
}
/** THE one sentence when no GST could be carried back (one definition; the route joins it to the answer's note) */
function notAdjusted(pack) {
  const tax = require('./pack-words').wordsFor(pack).taxName; /* the pack's own word for the tax (GST · VAT), never typed here */
  return 'No ' + tax + ' was adjusted: name the sale this debt is from (against_ref), with its ' + tax + ' on file and still unpaid. The whole amount went to bad debts.';
}

const CASH_NOTE = 'No GST was adjusted: this shop reports GST on the cash basis, so the GST on an unpaid sale was never reported and there is nothing to take back. The whole amount went to bad debts.';
/** the event with its `invoice` (and what is still open on it) when the pack asks for it and the sale is found; the answer says in words when no GST could be adjusted → { event, note } */
async function withInvoice(handle, entity, pack, event) {
  if (!outputRoleOf(pack)) return { event, note: null };
  if (await require('./books-return-tax-basis').isCashNow(handle, entity)) return { event: Object.assign({}, event, { basis: 'cash' }), note: CASH_NOTE }; /* s 21-5(2): no bad-debt adjustment on a cash basis; the engine posts none when it is told the basis */
  const invoice = await invoiceOf(handle, entity, pack, event.against_ref);
  if (!invoice) return { event, note: notAdjusted(pack) };
  const open = await module.exports.openOn(handle, entity, event.party, String(event.against_ref));
  const withOpen = Object.assign({}, invoice, { open_minor: Number.isSafeInteger(open) ? open : 0 });
  return { event: Object.assign({}, event, { invoice: withOpen }), note: withOpen.open_minor > 0 ? null : notAdjusted(pack) };
}

/** the route's one call: read the shop's pack and the invoice in the shop's own transaction → { event, note } */
async function adjusted(entity, event) {
  const { withEntity } = require('../db'),
    B = require('./books');
  return withEntity(entity, async (handle) => withInvoice(handle, entity, (await B.ledgerCtx(handle, entity)).pack, event));
}

module.exports = { invoiceOf, withInvoice, outputRoleOf, adjusted, openOn, saleOfParty, notAdjusted };
