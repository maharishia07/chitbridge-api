// @stage tested
// CALLED BY lib/bank-rule-conditions.js (a save of a rule that is there already)
// @stage-note [BOOKS · BANK] May a rule that posts by itself keep posting after this change? Only when the change can take fewer lines, never more.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rule-narrows.js - the owner, 31 Dec 2026: taking one name out of a rule leaves it working
 * OWNS      onlyNarrows(before, after)
 * FLOW      a save of a rule that is there (bank-rule-conditions) → onlyNarrows(stored, sent) → posting stays on, or is emptied
 * ⭐ TRUE ONLY when the two rules are the same but for names TAKEN OUT of "has", "is exactly", "starts with" or "whole word(s)" conditions. Names taken out of "has not" WIDEN the rule.
 * ⭐ WHEN IN DOUBT: false, and posting goes off, as for every other change. With several groups of which one has a lower limit, or another month total, a name taken out can move a line to a higher one.
 * OWNER     cb-finance
 * RISK      money (a switch kept through a change)
 */

const namesOf = (test) => test.values || [test.value];
/** a value as text, its keys in one order */
const asText = (value) => JSON.stringify(value, (name, one) => (one && typeof one === 'object' && !Array.isArray(one) ? Object.fromEntries(Object.keys(one).sort().map((key) => [key, one[key]])) : one));
const restOf = (holder, without) => asText(Object.fromEntries(Object.entries(holder).filter(([name]) => !without.includes(name))));

/** the same condition, with no name that was not there: and none gone at all from a "has not" */
function testNarrows(before, after) {
  if (restOf(before, ['value', 'values']) !== restOf(after, ['value', 'values'])) return false;
  const held = namesOf(before), kept = namesOf(after);
  if (before.op === 'not') return asText(held.slice().sort()) === asText(kept.slice().sort());
  return kept.length > 0 && kept.every((name) => held.includes(name));
}
/** one set of conditions against the one in the same place */
function setNarrows(before, after) {
  const was = before.text || [], is = after.text || [];
  return restOf(before, ['text', 'any_of']) === restOf(after, ['text', 'any_of']) && was.length === is.length && was.every((test, at) => testNarrows(test, is[at]));
}
const setsOf = (when) => [when].concat(when.any_of || []);
/** with several groups a line a name no longer takes falls to a later group: safe only when the groups hold it alike */
function groupsAlike(sets) {
  return sets.length === 1 || sets.every((set) => set.post_to_minor == null && set.month_total_to_minor === sets[0].month_total_to_minor);
}

/** onlyNarrows(before: the stored rule { side, when, answer } or null, after: the rule being saved) → may posting stay on? */
function onlyNarrows(before, after) {
  if (!before || before.side !== after.side || asText(before.answer) !== asText(after.answer)) return false;
  const was = setsOf(before.when || {}), is = setsOf(after.when || {});
  return was.length === is.length && groupsAlike(was) && was.every((set, at) => setNarrows(set, is[at]));
}

module.exports = { onlyNarrows };
