/**
 * books-doc-kinds.js — which party document a posted event makes (moved out of books.js, whose size row may not grow; the data is moved, not changed).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      BILL_KIND (event type → the bill it opens on a party's side) · CREDIT_KIND (event type → the payment, return, credit note or write-off it makes)
 * CALLED BY lib/books.js planItems (the party items a journal entry makes) · tests/books-lib-units.test.cjs
 * FLOW      an event's type ──▶ BILL_KIND / CREDIT_KIND ──▶ the kind of party item planItems writes
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ Data only: no rule, no figure; an event type with no row falls back in planItems, as before.
 */
'use strict';
const BILL_KIND = { sale_bill: 'sale', debit_note: 'debit_note', purchase_bill: 'sale', credit_given: 'credit_given', opening: 'opening_balance', manual: 'debit_note', expense: 'sale', bank_expense_supplier: 'sale' /* BB-P1-3: the supplier's bill half of a bank line paid to a named supplier */ };
const CREDIT_KIND = {
  payment_received: 'payment',
  payment_made: 'payment',
  return: 'return',
  credit_note: 'credit_note',
  purchase_return: 'return',
  write_off: 'write_off',
  manual: 'credit_note',
  opening: 'payment', bank_expense_supplier: 'payment' /* BB-P1-3: the payment half, same document as the bill half */
};
module.exports = { BILL_KIND, CREDIT_KIND };
