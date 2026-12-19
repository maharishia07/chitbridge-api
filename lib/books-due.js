/**
 * books-due.js — ACC-412 (the owner, 30 Nov): THE ONE DUE-DATE READER, and the cash view's overdue-tax item (split out of books-engines / books-cashflow, whose size rows may not grow).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      dueOf(doc, creditDays, dueDate) → { due_date, no_terms } · taxItems(taxLine, gst, today, dayOf) → the cash-view items for the tax line
 * CALLED BY books-engines.dueOf (the one door: followDocs, billBands, the cash view, Payables) · books-cashflow.project
 * FLOW      a bill's own due date, else date + the party's credit days (own, else the shop's: CBReceivables.dueDate), else the bill date (due on receipt) flagged no_terms
 * CARD      16-finance/receivables-and-payables
 */
'use strict';

/**
 * dueOf: a bill's own due date, else its date + the party's credit days (CBReceivables.dueDate, passed in), else the bill date itself ("due on receipt", 0 days) with
 * no_terms = true so the screen says "no terms set". Never "not yet due" forever. The books writer stores due = bill date when no terms were known, so a due date
 * equal to the bill date with no credit days anywhere is also no_terms.
 */
function dueOf(doc, creditDays, dueDate) {
  const days = creditDays == null ? null : creditDays;
  if (doc.due_date) return { due_date: doc.due_date, no_terms: days == null && String(doc.due_date) === String(doc.date) };
  if (days == null) return { due_date: doc.date || null, no_terms: true };
  return { due_date: dueDate({ date: doc.date, credit_days: days }), no_terms: false };
}

/** the tax line's cash-view items: the period's own item, and the overdue part of the earlier tax, owed NOW like an overdue supplier: counted today as its own item (never the period's payable) */
function taxItems(taxLine, gst, today, dayOf) {
  const items = taxLine.item ? [taxLine.item] : [],
    early = taxLine.line && taxLine.line.earlier;
  if (early && early.overdue_minor > 0) {
    early.counted_minor = early.overdue_minor;
    items.push({ kind: 'gst', ref: 'gst:earlier', party_id: null, name: (gst && gst.short) || 'Tax', amount_minor: early.overdue_minor, date: dayOf(today), due_date: null, promised: false, overdue: true, cheque_no: null });
  }
  return items;
}

module.exports = { dueOf, taxItems };
