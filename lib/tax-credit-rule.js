/**
 * tax-credit-rule.js — THE ONE DECISION on what a purchase needs before its tax may be claimed as a credit (R7-05)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      taxInvoiceOn(pack, grossMinor, ymd) · creditRule(pack, grossMinor, ymd) · splitBySupplier(pack)
 * CALLED BY lib/books-bank-tax.js (the bank line's door) · lib/books-manual-bill-tax.js (the typed bill and the Pay-expense form) · lib/books-evidence.js (the Day book's "No tax invoice" flag)
 * FLOW      the pack's own taxInvoice rule (dated row, the official "more than" wording from tax-invoice-overrides.json) → { invoice_required, supplier_id_needed }
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ A door never decides this on its own (scripts guard tests/tax-credit-one-rule.test.cjs): the same A$55 expense was asked for the supplier's ABN by one door and let through by the other (Fable walk AU R7-05).
 */
'use strict';

/** the country's official wording says "more than" the threshold, not "or more" (lib/tax-invoice-overrides.json, for a pack version that still reads it as >=: AU 1.0.4 carries the exclusive row itself, `row.exclusive`, so the override is skipped for it; shops pinned at AU 1.0.0 to 1.0.3 keep reading it): the gross sits exactly ON the pack's threshold row */
const onExclusiveThreshold = (pack, row, grossMinor) => !!row && !row.exclusive && !!require('./tax-invoice-overrides.json')[String(pack.country || '').toUpperCase()] && grossMinor === row.from_minor;

/**
 * the pack's tax-invoice answer for a gross in minor units, ON a day (the row in force that day, ACC-7: tax-packs.rowAsOf) or undated (the open row); null when the pack has no rule.
 * The threshold is the pack's data, never a number here.
 */
function taxInvoiceOn(pack, grossMinor, ymd) {
  if (!pack || typeof pack.taxInvoice !== 'function') return null;
  const rows = pack.tax && pack.tax.taxInvoice && pack.tax.taxInvoice.rows;
  const row = Array.isArray(rows) ? (ymd ? require('./tax-packs').rowAsOf(rows, ymd) : rows[rows.length - 1]) : null;
  const dated = ymd && row ? { dated: true, row } : undefined;
  return pack.taxInvoice(onExclusiveThreshold(pack, row, grossMinor) ? grossMinor - 1 : grossMinor, dated);
}

/** the pack splits its tax over several heads by the supplier's place (India), so the supplier's number is an input of the split */
const splitBySupplier = (pack) => !!pack && Array.isArray(pack.taxHeads) && pack.taxHeads.length > 1;

/**
 * what claiming the tax on a purchase of this gross needs → { invoice_required (the LAW: a tax invoice, which carries the seller's ABN), supplier_state_needed (the CALCULATION: the split by the supplier's place), supplier_id_needed (either) }.
 *   invoice_required    the pack says the supplier's tax invoice is needed at this amount (AU: more than A$82.50 incl. GST)
 *   supplier_id_needed  the supplier's tax number is needed: it is on the tax invoice that is required, OR the pack splits its tax over several heads by the supplier's place (India: CGST + SGST or IGST),
 *                       so the number is an input of the split and not only a paper fact. A pack with no rule (null) asks for nothing it cannot name.
 */
function creditRule(pack, grossMinor, ymd) {
  const rule = taxInvoiceOn(pack, grossMinor, ymd);
  const invoiceRequired = !!(rule && rule.required);
  return { invoice_required: invoiceRequired, supplier_state_needed: splitBySupplier(pack), supplier_id_needed: invoiceRequired || splitBySupplier(pack) };
}

module.exports = { taxInvoiceOn, creditRule, splitBySupplier };
