/**
 * books-return-bad-debt-note.js — a return period that wrote off bad debts says, in "How it was read", the amount written off, that the note changes no figure, and to ask the adviser (FABLE-1130-17). WORDS ONLY.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      noteOf(rows, currency) → null | one sentence
 * CALLED BY lib/books-period.taxReturn (its notes); nothing it reads is changed
 * FLOW      the period's movement rows ──▶ the bad_debts role's net debit ──▶ a sentence naming the amount
 * CARD      14-accounting/README
 *
 * ⭐ WHY. A write-off such as MJ/2026-27/000004 (A$594.00 of an invoice that carried A$50.00 tax) leaves the return's boxes as they stand and nothing said that an adjustment of the tax on a
 *   debt that will not be paid may be due. The real adjustment is ACC-418 (engines, the pack's tax.badDebt row); until it lands this only SAYS so. No figure, no box and no pack is touched.
 * ⭐ NO LAW IN CODE. The sentence names no country and no section: it says "tax" and sends the reader to the entries and an adviser. The role is the pack's own ('bad_debts', a ledger every pack lists).
 */
'use strict';
const moneyOps = require('./books-money-ops');
const BAD_DEBTS_ROLE = 'bad_debts';

/** the sentence for the period's net bad-debt write-offs, or null when the period wrote off nothing */
function noteOf(rows, currency) {
  const badDebtRows = (rows || []).filter((row) => row && row.role === BAD_DEBTS_ROLE);
  const debited = moneyOps.sumMinor(badDebtRows, currency, (row) => row.dr_minor), credited = moneyOps.sumMinor(badDebtRows, currency, (row) => row.cr_minor);
  const netWrittenOff = moneyOps.diffMinor(debited, credited, currency); /* the books' one money arithmetic, never a sum here */
  if (!(netWrittenOff > 0)) return null;
  return 'Bad debts written off in this period: ' + require('./cash-step').wordsOf(netWrittenOff, currency) + '. This note changes no figure on the return. If tax was charged on those sales, ask your adviser whether it affects this return; the Day book lists each write-off.';
}

module.exports = { noteOf, BAD_DEBTS_ROLE };
