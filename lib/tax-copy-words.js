'use strict';
/**
 * lib/tax-copy-words.js — THE BILLS A TAX RETURN NAMES IN WORDS instead of dropping (moved out of lib/tax-copy.js, no change of output)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      numberOf(copy) → the number a bill carries on its own paper · taxDiffersItem(row) → an issued bill whose figures the server check does not reproduce (F5b) · booksGapOf(row, month, shopDay) → a copy the books do not hold in this month, reversed after filing or with no entry (ACC-270) · reversalNoteOf(entry, row, item) → the credit note a reversal-after-filed is (F4) · unreadCopies(read, monthLedger) → the bills the ledger counted as nothing or left out (ACC-268)
 * CALLED BY lib/tax-copy.js (ledgerFor: the not_in_books, reversed, tax_differs and unread lists of a month's return)
 * CARD      16-finance/books-posting
 * FLOW      a month's copies and their ledger (tax-copy.ledgerFor) → one function here per kind of gap → { chit_id, words | why } items the return carries beside its figures; a bill is named by its number (books-bill-ref.billWords), never its id
 * ⚠️ Nothing here sums tax: the ledger (tax-lines) is the only sum; this only says which bills it did not count, and why.
 */
const { pickOf } = require('./counter-bill'); // the one pick of a bill's stored totals (ACC-268: a bill that reads 0 beside its own money.total)
const log = require('./logger');
const { isZeroMinor } = require('./books-money-ops'); // the one zero test of a minor figure
const { billWords } = require('./books-bill-ref'); // P-D: a bill is named by its number, never its id

/** the number a bill carries on its own paper (bill_no, else printed_as), or nothing: the ONE read the words below name a bill by */
function numberOf(copy) {
  try {
    return (copy && copy.business_json && (copy.business_json.bill_no || copy.business_json.printed_as)) || null;
  } catch (e) {
    log.fellBack('tax-copy-words numberOf: the bill paper could not be read — named without a number', e);
    return null; /* a copy whose paper cannot be read is named without a number: ledgerFor's catch asks for it, and must not throw again */
  }
}
/**
 * F5b (1128): a bill the till issued (CGST Act s.31: the supplier issues the invoice) whose figures the server's own check (lib/issued-invoice, run in entryFor) does not reproduce.
 * The return keeps the issued invoice (it is the shop's own, nothing is overwritten) and NAMES the difference beside it, as it names not_in_books.
 */
function taxDiffersItem(row) {
  const check = row.tax_check,
    number = row.doc_no;
  return { chit_id: row.chit_id, kind: 'issued_differs', differences: check.differences, says: check.says || null, words: billWords(number, row.day) + ': the invoice the till issued does not match the server check (' + (check.says || 'the figures differ') + '). The return carries the figures as issued; look at the bill before you file.' };
}
/**
 * ⭐ ACC-270 — a copy the month's read gave that the books do NOT hold in this month, NAMED with words instead of dropped:
 *   · books_reversed_day (and no live entry): an earlier month held it, a reversal was posted this month. The earlier return stays as it was filed (copiesFor reads the books as at
 *     the month's end); this month's return does not count the bill; the shop reports the credit in this open month.
 *   · books_no_entry: a counter bill the books hold no entry for at all — in no return until posted. A bill whose own money.total is 0 is no gap; one with NO stored figure is named without an amount (we cannot say it is free).
 * Returns null for an ordinary booked copy, else { kind, item } (item null = nothing to name).
 */
function booksGapOf(row, month, shopDay) {
  const label = billWords(numberOf(row));
  if (row.books_reversed_day && !row.books_posting_date) return reversedGap(row, label, month, shopDay);
  if (row.books_no_entry === true && !row.books_posting_date) return noEntryGap(row, label, month, shopDay);
  return null;
}
/**
 * F4 (1128): the credit note a reversal-after-filed IS in the month it was reversed — the bill's own invoice as a credit note (a sale lowers output tax, a purchase gives the ITC back), numbered CN-<the bill's number>,
 * dated the reversal day, in this month's period of record. The filed month is not touched (ACC-270). One reader of the pair (taxLines.ledger decides the side by purpose).
 */
function reversalNoteOf(entry, row, item) {
  const number = String(entry.doc_no || row.chit_id || '');
  return Object.assign({}, entry, { purpose: 'credit_note', doc_no: 'CN-' + number, day: item.reversed_day, period_of_record: item.month, prior_period: null, reversal_of: { chit_id: row.chit_id, doc_no: number, invoice_day: item.invoice_day } });
}
/** a bill an earlier month held, reversed in this month: { kind: 'reversed', item } */
function reversedGap(row, label, month, shopDay) {
  const reversedDay = String(row.books_reversed_day), /* the SQL (REVERSED_AFTER_SQL) already answers a YYYY-MM-DD text: no day cut here */
    from = String(shopDay || '').slice(0, 7);
  return {
    kind: 'reversed',
    item: { chit_id: row.chit_id, kind: 'reversed_after_filed', credit_note: true, invoice_day: shopDay, invoice_month: from, reversed_day: reversedDay, month, words: label + ' (dated ' + shopDay + '): reversed on ' + reversedDay + ' after ' + from + ' was filed. ' + from + ' still holds it as filed and is not reopened; ' + month + ' carries it as a credit note dated ' + reversedDay + ', so the tax comes off in the return of the month.' }
  };
}
/** a counter bill of a shop that keeps books and has no entry at all: { kind: 'none', item } — item null for a free bill (stored total 0) */
function noEntryGap(row, label, month, shopDay) {
  const total = billTotal(row);
  return {
    kind: 'none',
    item: total === 0 ? null : { chit_id: row.chit_id, kind: 'not_in_books', invoice_day: shopDay, month, words: label + ' (dated ' + shopDay + (total === null ? '' : ', for ' + total) + '): the books hold no entry for it, so it is in no GST return. Post it, or cancel it, then ask for the return again.' }
  };
}

/** the total in words; a live bill may carry no figure at all (SIT part 6: no money block), which is said, never taken for 0 */
const saidTotal = (total) => (total === null ? 'the bill states no total' : 'the bill is for ' + total);
const unreadWords = {
  no_invoice: (total) => 'it holds no invoice the return can read, so the return left it out (' + saidTotal(total) + ').',
  expense: (total) => 'it is money paid out, not a sale, so no outward table counts it (' + saidTotal(total) + ').',
  no_side: (total) => 'it is neither a sale of the shop nor a purchase, so the return left it out (' + saidTotal(total) + ').',
  zero: (total) => (total === null ? 'it reads as 0 and the bill states no total, so it cannot be told from a free bill.' : 'it reads as 0 but the bill itself says it is for ' + total + '.'),
  lines: (total) => 'its lines cannot be read, so the return counts it as 0 (' + saidTotal(total) + ').'
};
/**
 * ACC-268: the bills the return's own source (copiesFor, the books hold an entry) gave and the ledger did NOT count, or counted as nothing.
 * `read` = [{ copy, entry }] the copies that built an entry; `monthLedger` = T.ledger of those entries (it names what it skipped, by index; it is the only sum).
 *   · left out by the ledger, with money on the bill (summary_json.money.total) → named. A bill the shop wrote to ITSELF (self_supply) is the ledger's own rule "not a supply": not named.
 *   · counted but all heads 0 while the bill's own money.total is not 0 → named. A genuinely free bill (money.total 0) is not.
 */
function unreadCopies(read, monthLedger) {
  const skipped = monthLedger.skipped || [],
    skippedAt = new Set(skipped.map((item) => item.at));
  const named = skipped.filter((item) => item.kind !== 'self_supply').map((item) => unreadItem(read[item.at].copy, unreadWords[item.kind], item.kind === 'expense'));
  read.filter((item, at) => !skippedAt.has(at)).forEach(({ copy, entry }, rowAt) => {
    if (entry && entry.expense_itc) return; /* ACC-new-5 (l16-accfix): an expense whose input tax the books HOLD (expenseItcEntry → entry.expense_itc) is counted from what was posted: it has no lines to read and is never named unread (a till expense stored with line_items null was named "states GST but the books hold no input tax" beside the ITC it was counted in): ONE source, the posted check */
    const heads = monthLedger.rows[rowAt].heads;
    if (!linesReadable(copy)) named.push(unreadItem(copy, unreadWords.lines, true));
    else if (heads.total === 0 && heads.taxable === 0 && heads.tax === 0) named.push(unreadItem(copy, unreadWords.zero));
  });
  return named.filter(Boolean);
}
/** what the bill itself says it is for: its money.total (the engine's header figure, counter-bill.pickOf), else the frozen invoice's total (counter-bill.pickOf copies.invoice, the field the books post from), else the header's total_value (a live counter bill may carry only that), else null = states none */
const billTotal = (copy) => {
  const copies = pickOf(copy).copies;
  if (copies.money !== null) return copies.money;
  return copies.invoice !== null ? copies.invoice : copies.total_value;
};
/** the bill's lines are a list of objects (a stored [null], a non-object line, or a line_items that is present but not a list cannot be read: the return would count the bill as 0); an absent key is the old reading */
const linesReadable = (copy) => !('line_items' in copy) || (Array.isArray(copy.line_items) && copy.line_items.every((line) => line && typeof line === 'object'));
/** one named bill { chit_id, why } in words — null when the bill itself says 0 with readable lines (a genuinely free bill is no gap); a bill that states NO total is named (not known to be free); `unreadable` (lines that cannot be read) is named whatever the total */
function unreadItem(copy, reason, unreadable) {
  const total = billTotal(copy);
  if (total === 0 && !unreadable) return null;
  return { chit_id: copy.chit_id, why: billWords(numberOf(copy)) + ': ' + reason(total) };
}


const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (month) => MONTH_NAMES[Number(String(month).slice(5, 7)) - 1] + ' ' + String(month).slice(0, 4);
/** the heads that carry tax, each as 'CGST ₹1.00' (a head with none is left out; a head not sent reads as none, never as a figure) */
function taxHeadWords(taxMinor, money) {
  /* a KNOWN line (these four heads are the pack's own list, not a balance): a head the form did not send is a head with no tax, as the printed notice always meant */
  return ['cgst', 'sgst', 'igst', 'cess'].filter((head) => !isZeroMinor(taxMinor[head], { blank: 'zero' })).map((head) => head.toUpperCase() + ' ' + money(taxMinor[head]));
}
/**
 * IN-NEW-5 (interim): the sentence and shape of what the books hold for the month and the return leaves out (offrail-itc.noticeFor). `left` = { entries, credit_notes, tax_minor, taxable_minor, currency } or { unchecked: true }.
 * Said true for every net: a positive net names its heads, a net of nothing says so (a sale and its reversal are 2 entries, tax 0.00), a negative net (a credit note alone) shows minus. A read that failed says it could not be checked.
 */
const whole = (figure) => (figure > 0 ? figure : 0); /* a count the read did not give is none */
/** "1 is …" / "3 are …": a count and its verb phrase, said once for one and once for many */
const howMany = (count, one, many) => ' ' + (count === 1 ? '1 ' + one : count + ' ' + many);
/**
 * THE ONE SENTENCE for a month before the start month (Athi, 14 Dec 17:52): the month is not changed, what was left out goes into the NEXT return, interest may be due, ask the adviser. No rate and no amount of interest is stated.
 * Said by every notice of an earlier month, for typed sales and for bank income alike.
 */
const EARLIER_MONTH_WORDS = 'This month is not changed. What was left out goes into your NEXT return, and interest may be due on it. Ask your adviser.';
const earlierMonthWords = (from) => 'Sales and income typed into your books count from ' + monthLabel(from) + '. ' + EARLIER_MONTH_WORDS;
/** the named entries by their own reason: [key, one, many]; each sentence says why the entry is not counted and, where the shop can mend it, how */
const REASONS = [
  ['credit_notes', 'is a credit note or reversal, so the tax shown is the net. The sale a credit note reverses stays in the month it was posted.', 'are credit notes or reversals, so the tax shown is the net. The sale a credit note reverses stays in the month it was posted.'],
  ['no_tax_entries', 'carries no tax (0% or exempt).', 'carry no tax (0% or exempt).'],
  ['no_number_entries', 'has no invoice number, so it is not counted. A posted invoice cannot be edited: reverse it (Books, the entry, Reverse) in the month it was posted and raise it again with its invoice number.', 'have no invoice number, so they are not counted. A posted invoice cannot be edited: reverse each (Books, the entry, Reverse) in the month it was posted and raise it again with its invoice number.'],
  ['no_rate_entries', 'is money in with tax but no tax rate on it, so it is not counted. A saved entry cannot be edited: reverse it (Books, the entry, Reverse) in the month it was posted and enter it again with its rate.', 'are money in with tax but no tax rate on them, so they are not counted. A saved entry cannot be edited: reverse each (Books, the entry, Reverse) in the month it was posted and enter it again with its rate.'],
  ['large_unnumbered_entries', 'is money in from another state over the large-sale limit; that table lists each sale by its invoice number and a bank receipt has none, so it is not counted. Its tax is still owed: it is NOT in the tax figures of this return, so you would pay too little unless you issue the invoice and add it.', 'are money in from another state over the large-sale limit; that table lists each sale by its invoice number and a bank receipt has none, so they are not counted. Their tax is still owed: it is NOT in the tax figures of this return, so you would pay too little unless you issue the invoices and add them.'],
  ['no_figure_entries', 'has a line with no amount, so it is not counted (a missing amount is never read as nothing).', 'have a line with no amount, so they are not counted (a missing amount is never read as nothing).']
];
/** a reason's sentence without its 'reverse it and enter it again' advice: for a month that is not changed */
const shownOnly = (sentence) => sentence.replace(/ A (posted|saved) (invoice|entry) cannot be edited: reverse .*$/, '');
const reasonCounts = (left) => Object.fromEntries(REASONS.filter((reason) => reason[0] !== 'credit_notes').map((reason) => [reason[0], whole(left[reason[0]])]));
/** the sentences after "not in this return": each reason with a count, and what to do (a month before the counted-from month is not changed) */
function typedNoticeTail(left, month, from) {
  const pronoun = left.entries !== 1 ? 'them' : 'it', parts = [];
  const filedMonth = from && String(month) < String(from); /* a month before the counted-from month is not changed: no advice to reverse inside it */
  REASONS.forEach((reason) => { if (whole(left[reason[0]])) parts.push(howMany(whole(left[reason[0]]), filedMonth ? shownOnly(reason[1]) : reason[1], filedMonth ? shownOnly(reason[2]) : reason[2])); });
  const filed = from && String(month) < String(from);
  parts.push(filed ? ' ' + earlierMonthWords(from) : ' Add ' + pronoun + ' before you file.');
  return parts.join('');
}
function typedNotice(left, month, from) {
  const label = monthLabel(month), currency = left.currency || null, money = (minor) => require('./money-words').moneyWords(minor, currency); /* the shop's currency, as its pack states it: none known = the figure alone, never a made-up one */
  if (left.unchecked) return { checked: false, entries: null, credit_notes: null, no_number_entries: null, no_rate_entries: null, large_unnumbered_entries: null, no_figure_entries: null, no_tax_entries: null, tax_minor: null, taxable_minor: null, currency, words: 'Sales and income typed into your books for ' + label + ' could not be checked against this return just now. Ask again before you file.' };
  const heads = taxHeadWords(left.tax_minor, money);
  const taxPart = heads.length ? heads.join(' and ') : 'with a tax net of ' + money(0);
  const many = left.entries !== 1, notes = left.credit_notes;
  const tail = typedNoticeTail(left, month, from);
  return { checked: true, entries: left.entries, credit_notes: notes, ...reasonCounts(left), tax_minor: left.tax_minor, taxable_minor: left.taxable_minor, currency, words: left.entries + (many ? ' entries' : ' entry') + ' in your books for ' + label + ', ' + taxPart + ', ' + (many ? 'are' : 'is') + ' not in this return.' + tail };
}
/**
 * IN-NEW-5 (PR 1): what the return COUNTS of the sale invoices typed into the books (offrail-itc.resultOf): { entries, taxable_minor, tax_minor, b2b_no_hsn, currency } → the same plus its sentence.
 * It says what is in, and what the shop must still add to the file: a typed invoice has no HSN code.
 */
function typedCounted(counted, month) {
  const label = monthLabel(month), currency = counted.currency || null, money = (minor) => require('./money-words').moneyWords(minor, currency);
  const heads = taxHeadWords(counted.tax_minor, money);
  const many = counted.entries !== 1;
  const hsn = counted.b2b_no_hsn ? ' ' + counted.b2b_no_hsn + ' to registered buyers carry no HSN code: add it before you file.' : '';
  return Object.assign({}, counted, { currency, words: counted.entries + (many ? ' sales and income entries' : ' sales or income entry') + ' typed into your books for ' + label + (many ? ' are' : ' is') + ' in this return: taxable ' + money(counted.taxable_minor) + (heads.length ? ', ' + heads.join(' and ') : '') + '.' + hsn });
}

module.exports = { EARLIER_MONTH_WORDS,
  taxHeadWords, typedNotice, typedCounted, numberOf, taxDiffersItem, booksGapOf, reversalNoteOf, unreadCopies };
