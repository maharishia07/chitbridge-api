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
const B = require('./books');
const { WORD, sourceOf, traceOf } = require('./books-daybook');

/** a statement line's reversal facts: what it reverses, what reversed it and why */
function reversalOf(entryMeta) {
  return { reverses_entry_id: entryMeta.reverses_entry_id || null, reversed_by: entryMeta.reversed_by || null, reversed_why: B.reversalWhy(entryMeta.reversed_narration) };
}
/** a statement line's words: the narration in words, else the event's plain name, else its type */
function lineWords(item, entryMeta, said) {
  return require('../lib/books-narration').inWords(item.narration, said) || WORD[entryMeta.event_type] || entryMeta.event_type || '';
}
/** one line of a party statement: the entry's money, its words, where it came from and (for a payment) the advice state; `read` holds what the statement read once (meta, byRef, lookup, said, adviceOf, payIdOf) */
function lineOf(item, read) {
  const entryMeta = read.meta.get(String(item.entry_id)) || {},
    pid = read.payIdOf(entryMeta),
    mine = pid && read.byRef ? read.byRef['pay:' + pid] : null;
  return {
    date: item.date,
    what: lineWords(item, entryMeta, read.said),
    ref: item.jv_no,
    source_chit_id: entryMeta.source_chit_id || null,
    source: read.lookup.has(String(item.entry_id)) ? sourceOf(read.lookup.get(String(item.entry_id))) : null, ...traceOf(read.lookup.get(String(item.entry_id))) /* P-H */,
    dr_minor: item.dr_minor,
    cr_minor: item.cr_minor,
    running_minor: item.running_minor,
    entry_id: item.entry_id || null,
    entry_no: item.jv_no || null,
    event_type: entryMeta.event_type || null,
    ...reversalOf(entryMeta),
    payment_id: pid,
    unapplied_minor: pid ? (mine ? -Number(mine.outstanding_minor) : 0) : null,
    advice: pid ? read.adviceOf(pid) : null
  };
}
module.exports = { lineOf, reversalOf, lineWords };
