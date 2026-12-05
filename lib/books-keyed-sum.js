/**
 * lib/books-keyed-sum.js — the one fold "add named amounts over a list": the follow-up page total, the needs header line, the over-60 pair of the practice tile
 * OWNER     cb-finance
 * RISK      money
 * OWNS      sumKeyed(items, keys, pick) → { key: total } · addKeys(source, keys) → the total of the named keys of ONE object. A fold, not a figure: it decides no fact (which bill is overdue is books-needs reasonsOf, which band a bill is in is billBands).
 * CALLED BY lib/books-follow-rows.js followTotal · lib/books-needs.js sumNeeds · lib/books-practice.js lateReceivablesOf
 * FLOW      items ──▶ pick(item) gives the object holding the keys (null adds nothing) ──▶ each key added; a missing or non-finite value adds 0
 * CARD      16-finance/receivables-and-payables
 * Requires nothing, so books-engines, books-needs and books-practice may all load it without a circular require. Integer minor units or counts: no currency arithmetic here (the rows of one read share the shop currency).
 * SPEC      docs/specs/SPEC-FIGURES.md section 7d (the merge-13 part 2 fold; critic G2 GO of 5 Dec 2026)
 */
'use strict';

/** a value as an addable number: a missing or non-finite value is 0, never NaN */
const numberOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** { key: total } over `items`: each item's `pick(item)` object adds its named keys (an item whose pick is null or not an object adds nothing) */
function sumKeyed(items, keys, pick) {
  const total = {};
  keys.forEach((key) => {
    total[key] = 0;
  });
  (items || []).forEach((item) => {
    const source = pick(item);
    if (!source || typeof source !== 'object') return;
    keys.forEach((key) => {
      total[key] += numberOf(source[key]);
    });
  });
  return total;
}

/** the total of the named keys of ONE object (an absent object is 0) */
function addKeys(source, keys) {
  const one = sumKeyed([source], keys, (item) => item);
  let added = 0;
  keys.forEach((key) => {
    added += one[key];
  });
  return added;
}

module.exports = { sumKeyed, addKeys };
