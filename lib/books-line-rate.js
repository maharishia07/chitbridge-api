/**
 * books-line-rate.js — the rate a posted journal line carries (journal_line.tax_rate): the engine's own stamp, and the rate of a bank income's own income line.
 * OWNER     cb-accounting
 * RISK      money and tax: copies the rate the owner stated; works out nothing
 * OWNS      rateOf(line, event) → the line's tax_rate text, or null
 * CALLED BY lib/books.js composeLines (the one caller) · tests/books-lib-units.test.cjs
 * FLOW      a posted line + its event ──▶ the line's own rate (the engine stamped it on a sales or tax line) ──▶ else, for a bank income, the rate the door asked for ──▶ one text
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ posting.js (an adopted engine copy) stamps a rate on the TAX lines of other_income (output_tax.rate) but not on its income line; GSTR-1 groups by the income line's rate, so the income line carries the same rate: one shape for a sale line and an income line. Only an event that states output_tax.rate is touched.
 */
'use strict';
const { signMinor } = require('./books-money-ops'); // the books' one sign test over minor units
/** the line's rate: the engine's stamp, else the rate the owner stated on a bank income, put on that income's own credit line (the class line), else null */
function rateOf(line, event) {
  if (line.rate !== null && line.rate !== undefined) return String(line.rate);
  const stated = event && event.type === 'other_income' && event.output_tax ? event.output_tax.rate : null;
  const isIncomeLine = line.account === event.class && signMinor(line.cr_minor) === 1;
  return stated !== null && stated !== undefined && isIncomeLine ? String(stated) : null;
}
module.exports = { rateOf };
