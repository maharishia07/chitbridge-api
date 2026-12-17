/**
 * books-daybook-way.js — HOW an entry came into the books, one word on the day-book entry's `source` (Athi 17 Dec, VAL-new-2: "every way an entry can get in, at least once")
 * OWNER     cb-accounting
 * RISK      low (a read of stored columns; nothing is posted or worked out)
 * OWNS      wayOf(line, isWalkinDay) → one of WAYS · WAYS
 * CALLED BY lib/books-daybook.sourceOf (the `way` key of `source`, which is now never null)
 * FLOW      a store.entryLines row (event_type · reverses_entry_id · src_* · source_ref · pay_ref) ──▶ the first rule that matches ──▶ the word
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ ONE SHAPE: a chitless source is bare (only way + recorded_at, see bareSource in books-daybook.js). `source.kind` keeps its old words (bill · purchase · receipt …, the screens read them); the way is a SECOND word INSIDE the same object, never a second top-level key.
 * Rules, first match wins: a reversing entry = later_reversal · opening = move_in · manual = manual_journal · a return = credit_note · a bank line (bank-source-ref, or the BANK till) = bank_sale for
 * a sale, bank_line for anything else · a sale on a counter or a walk-in day = counter_bill · a sale or purchase whose chit is not the shop's own (it came over the rail) = rail_bill · a sale with no chit = typed_sale ·
 * a purchase with no chit = typed_purchase · a receipt or payment = payment · the rest = other_entry (named, never guessed into a wrong word).
 */
'use strict';
const BankRef = require('./bank-source-ref');

const WAYS = ['rail_bill', 'counter_bill', 'typed_sale', 'bank_sale', 'typed_purchase', 'credit_note', 'later_reversal', 'move_in', 'manual_journal', 'bank_line', 'payment', 'other_entry'];
const SALES = ['sale_bill', 'walkin_day', 'credit_given', 'other_income'];
const PURCHASES = ['purchase_bill', 'expense', 'bank_expense_supplier'];
const PAYMENTS = ['payment_received', 'payment_made'];

/** the posted-by-event words that have a fixed way, whatever else the line says */
const FIXED = { opening: 'move_in', manual: 'manual_journal', return: 'credit_note', purchase_return: 'credit_note' };

/** a chit came to the shop from outside (the rail): a chit id is on the entry but it is not one of the shop's own */
const overRail = (line) => !!line.source_chit_id && !line.src_chit_id;

/** the way of an entry posted from a bank line, or null when it was not */
function bankWay(line, isSale) {
  const fromBank = line.src_till === 'BANK' || !!BankRef.bankLineOf(line.source_ref, line.pay_ref);
  if (!fromBank) return null;
  return isSale ? 'bank_sale' : 'bank_line';
}

/** the way of a sale or a purchase by where it was typed or billed */
function billWay(line, isWalkinDay, isSale) {
  if (isSale && (isWalkinDay || line.src_till || line.counter_id)) return 'counter_bill';
  if (overRail(line)) return 'rail_bill';
  return isSale ? 'typed_sale' : 'typed_purchase';
}

/** how an entry came in: one word of WAYS */
function wayOf(line, isWalkinDay) {
  if (line.reverses_entry_id) return 'later_reversal';
  if (FIXED[line.event_type]) return FIXED[line.event_type];
  const isSale = SALES.includes(line.event_type), isPurchase = PURCHASES.includes(line.event_type);
  const bank = bankWay(line, isSale);
  if (bank) return bank;
  if (isSale || isPurchase) return billWay(line, !!isWalkinDay, isSale);
  return PAYMENTS.includes(line.event_type) ? 'payment' : 'other_entry';
}

module.exports = { wayOf, WAYS };
