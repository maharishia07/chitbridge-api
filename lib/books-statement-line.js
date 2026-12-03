'use strict';
/**
 * lib/books-statement-line.js — ONE LINE OF A PARTY STATEMENT (moved out of routes/books.js, no behaviour change).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      lineOf(item, read) → the statement line: the entry's money, its words, where it came from, its reversal facts and (for a payment) the advice state
 * CALLED BY routes/books.js GET /party/:id/statement
 * FLOW      B.partyStatement rows + what the route read once (meta · byRef · lookup · said · adviceOf · payIdOf) → lineOf → one line of the statement
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const books = require('./books');
const { WORD, sourceOf, traceOf } = require('./books-daybook');

/** a statement line's reversal facts: what it reverses, what reversed it and why */
function reversalOf(entryMeta) {
  return { reverses_entry_id: entryMeta.reverses_entry_id || null, reversed_by: entryMeta.reversed_by || null, reversed_why: books.reversalWhy(entryMeta.reversed_narration) };
}
/** a statement line's words: the narration in words, else the event's plain name, else its type */
function lineWords(item, entryMeta, said) {
  return require('../lib/books-narration').inWords(item.narration, said) || WORD[entryMeta.event_type] || entryMeta.event_type || '';
}
/** a payment line's facts: its id, what is still unapplied on it and its advice; all null for a line that is not a payment */
function paymentOf(entryMeta, read) {
  const paymentId = read.payIdOf(entryMeta);
  if (!paymentId) return { payment_id: null, unapplied_minor: null, advice: null };
  const openItem = read.byRef ? read.byRef['pay:' + paymentId] : null;
  return { payment_id: paymentId, unapplied_minor: openItem ? -Number(openItem.outstanding_minor) : 0, advice: read.adviceOf(paymentId) };
}
/** one line of a party statement: the entry's money, its words, where it came from and (for a payment) the advice state; `read` holds what the statement read once (meta, byRef, lookup, said, adviceOf, payIdOf) */
function lineOf(item, read) {
  const entryMeta = read.meta.get(String(item.entry_id)) || {};
  const entry = read.lookup.get(String(item.entry_id));
  return {
    date: item.date,
    what: lineWords(item, entryMeta, read.said),
    ref: item.jv_no,
    source_chit_id: entryMeta.source_chit_id || null,
    source: entry ? sourceOf(entry) : null, ...traceOf(entry) /* P-H */,
    dr_minor: item.dr_minor,
    cr_minor: item.cr_minor,
    running_minor: item.running_minor,
    entry_id: item.entry_id || null,
    entry_no: item.jv_no || null,
    event_type: entryMeta.event_type || null,
    ...reversalOf(entryMeta),
    ...paymentOf(entryMeta, read)
  };
}
module.exports = { lineOf, reversalOf, lineWords };
