'use strict';
/**
 * lib/books-event-words.js — THE WORDS OF THE ENTRY GRID: what every field of every tile of GET /events is called, per kind, from ONE table.
 * OWNER     cb-accounting
 * RISK      plain: words only; no figure, no rule, no posting
 * OWNS      wordsFor (a field's label: the kind's own word, else the shared one) · lineColumns (the headings of the typed item lines, the tax in the country's own word) · fieldWithWords
 * FLOW      the kind and key of one field of GET /events ──▶ the kind's own word, else the shared one ──▶ the tile's field with its label and line headings
 * CALLED BY lib/books-manual-invoice.js rowWithPackFields
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ A FIELD IS NEVER SHOWN AS ITS KEY: a new field needs its word here; tests/books-event-words.test.cjs reads every tile of every country and fails on one without a word.
 */
const SHARED = {
  class: 'What for', paid_from: 'Paid from', into: 'Came into', from: 'Taken from', to: 'Put into', ledger: 'Which staff ledger', amount: 'How much', date: 'Date',
  narration: 'Note', supplier: 'Supplier', customer: 'Customer', against_ref: 'Which bill', reason: 'Why', lines: 'Lines', doc_no: 'Bill / receipt no.', due_date: 'Due date'
};
const OF_KIND = {
  sale_invoice: { date: 'Invoice date', doc_no: 'Invoice number', lines: 'What you are charging for' },
  supplier_bill: { date: 'Bill date', doc_no: "Supplier's bill number", class: 'What the bill is for', lines: 'What is on the bill' },
  sale_credit_note: { date: 'Credit note date', against_ref: 'Which invoice', reason: 'Why' },
  debit_note: { lines: 'What differs' },
  pay_run: { gross: 'Gross', withheld: 'Tax withheld', super: 'Super' } /* the words the pay run page heads its columns with */
};

/** the word of one field of one kind, or null when the table has none (the check fails on that) */
const wordsFor = (kind, key) => (OF_KIND[kind] && OF_KIND[kind][key]) || SHARED[key] || null;

/** the headings of the typed lines: the price column is a difference on a note, a price on a document */
const lineColumns = (kind, taxWord) => ({ name: 'Item', qty: 'Qty', unit_price: kind === 'debit_note' ? 'Rate difference' : 'Price', gst_rate: taxWord + ' %', amount: 'Amount' });

/** one field of a tile with its words filled in: a label already given (the pack's) is kept */
function fieldWithWords(kind, field, taxWord) {
  const label = field.label || wordsFor(kind, field.key);
  const typedLines = field.key === 'lines' && kind !== 'journal';
  return Object.assign({}, field, label && { label }, typedLines && { columns: lineColumns(kind, taxWord) });
}

module.exports = { wordsFor, lineColumns, fieldWithWords };
