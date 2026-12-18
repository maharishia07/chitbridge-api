'use strict';
/**
 * @stage tested
 * lib/tax-lines-notes.js — readers of a month's tax-return ledger (the notes a return names beside its figures) and the unlisted-rate check of a bill's lines
 * OWNER     cb-accounting
 * RISK      tax
 * OWNS      priorPeriodOf · reversedOf · notInBooksOf · typedKeysOf · taxDiffersOf · expenseNoTaxOf · unlistedRateOf: small pure readers, no sum, no rule of the engines; the input is never changed
 * CALLED BY lib/tax-lines.js (re-exported there under the same names)
 * FLOW      a month's ledger (or a bill's lines) → the reader → the named list or object ([] / {} / null when there is none)
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 * Moved out of lib/tax-lines.js byte for byte (readability batch 5), so that file shrinks.
/** ACC-224: the late bills of an earlier month this month's rows carry (tax-copy monthOfRecord), as the return names them */
/** ACC-270: bills reversed this month after an earlier month held them / counter bills the books hold no entry for — named beside the return (tax-copy ledgerFor sets them on the month's ledger) */
const reversedOf = (monthLedger) => (monthLedger && monthLedger.reversed) || [];
/** ACC-270: counter bills the books hold no entry for, named beside the return */
const notInBooksOf = (monthLedger) => (monthLedger && monthLedger.not_in_books) || [];
/** IN-NEW-5: the typed sales the books hold and this return leaves out, named (tax-copy ledgerFor sets it); {} when none, so the key is omitted */
const typedInReturnOf = (monthLedger) => (monthLedger && monthLedger.typed_in_return ? { typed_in_return: monthLedger.typed_in_return } : {}); /* IN-NEW-5 PR 1: what the return counts of the typed sale invoices */
const typedNotInReturnOf = (monthLedger) => (monthLedger && monthLedger.typed_not_in_return ? { typed_not_in_return: monthLedger.typed_not_in_return } : {});
/** IN-NEW-5: both typed-sale notes of a month's ledger, each only when present (the answer omits an absent key) */
const filingPeriodOf = (monthLedger) => (monthLedger && monthLedger.filing_period ? { filing_period: monthLedger.filing_period } : {}); /* IN-NEW-5: typed rows count and the shop has not said how often it files: { needs, code, why }, omitted otherwise */
const typedKeysOf = (monthLedger) => Object.assign({}, typedNotInReturnOf(monthLedger), typedInReturnOf(monthLedger), filingPeriodOf(monthLedger));
/** F5b: issued invoices the server's check disagrees with (tax-copy taxDiffersItem) — named in the return's _cb */
const taxDiffersOf = (monthLedger) => (monthLedger && monthLedger.tax_differs) || [];
/** ACC-269: till expenses the month holds with no ITC claimed (no GST stated, or stated and not in the books) — named, never a silent 0 */
const expenseNoTaxOf = (monthLedger) => (monthLedger && monthLedger.expense_no_tax) || [];
/** ACC-224: the late bills of an earlier month this month's rows carry, as each row names them */
const priorPeriodOf = (monthLedger) => ((monthLedger && monthLedger.rows) || []).filter((row) => row.prior_period).map((row) => row.prior_period);

/**
 * AP-F-08: the first line whose rate is not one of the country pack's own (Australia: 0 and 10), or null. The SAME rate list the manual bill door reads (books-manual-bill-tax.packRatesOf), so a 15% line on
 * an Australian bill is refused where it is made, never claimed as input tax on the other side. A line with no rate, or a pack that names no rates (fallback, a country not built), is not judged here.
 * THE DOCUMENT'S OWN DAY (critic 1129): where the pack dates its menu (India) the list is the one in force on `opts.day` (billDayOf for a bill, againstDayOf for a note, which carries the ORIGINAL bill's rate), so a
 * back-dated bill or a note on a bill of 12% / 28% before 22 Sep 2025 passes. A note that names no original day is not judged (its rate is the bill's, which this door cannot date); a document that STATES an
 * export (opts.exported: the zero-rated / merchant-export (0.1%) rule, not the domestic menu) is not judged on the domestic list. No day on a bill = the menu in force now.
 * → { index (1-based), rate, rates: [the pack's non-zero rates] } | null
 */
function unlistedRateOf(country, lines, opts) {
  const o = opts || {};
  if (o.exported || (o.note && !o.day)) return null;
  const rates = require('./books-manual-bill-tax').packRatesOf({ s: { country } }, o.day || undefined);
  if (!rates.length) return null;
  const at = (lines || []).findIndex((line) => line && (typeof line.gst_rate === 'number' || (typeof line.gst_rate === 'string' && line.gst_rate.trim() !== '')) && Number.isFinite(Number(line.gst_rate)) /* true / [] / {} are not a rate: the line-shape step says BAD_RATE (ACC-271) */ && rates.indexOf(Number(line.gst_rate)) < 0);
  return at < 0 ? null : { index: at + 1, rate: Number(lines[at].gst_rate), rates: rates.filter((rate) => rate > 0) };
}

module.exports = {
  priorPeriodOf,
  reversedOf,
  notInBooksOf,
  typedNotInReturnOf,
  typedInReturnOf,
  typedKeysOf,
  taxDiffersOf,
  expenseNoTaxOf,
  filingPeriodOf,
  unlistedRateOf
};
