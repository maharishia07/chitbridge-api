/* ADOPTED from chitbridge-engines v1.183.0 · bank-rule-posting · sha256 a57ed33e9f9029f7d2c63c9f0845519d77f12f5b0320952cf2ab27de2c62efed — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/*
 * src/bank-rule-posting.js — may a written rule post this bank line BY ITSELF: up to what amount, up to what total in the month, and which of its words took the line
 *
 * OWNER     cb-finance
 * RISK      money (what is posted without a person looking)
 * OWNS      postLimit(rule, line, account, ruleLimitMinor) · monthLimit(rule, line, account) · overMonth(rule, line, account, countedMinor) · took(rule, line, account)
 * CALLED BY the api's posting by rules, and the rules page (which word took the line). bank-recon-match.js says whether a rule FITS; this file says only what holds for posting, and never decides a fit itself.
 * FLOW      a rule and a line → the sets of the rule that fit (bank-recon-match setsThatFit) → the lowest limit they hold · the month's total of the first of them · the first of its words that holds
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note Pure: no clock, no store, no network; what was already posted in the month is counted by the caller.
  /** the one matcher: a page has it as window.CBBankReconMatch, node requires it */
  function matcher_() {
    var shared = root && root.window && root.window.CBBankReconMatch;
    return shared || require('./bank-recon-match');
  }
  /** "Total this month up to n" of the set that fits the line, in minor units, or null. It is no sign of the line: the rule still fits, and over the total the line waits */
  function monthLimit(rule, line, account) {
    var set = matcher_().blockOf(rule.when || {}, line || {}, account);
    return set && set.month_total_to_minor != null ? set.month_total_to_minor : null;
  }
  /** is the line over the month's total, given what the rule has already posted in that month (minor units, counted by the caller)? this line is included */
  function overMonth(rule, line, account, countedMinor) {
    var limit = monthLimit(rule, line, account), money = matcher_().lineMoney(line || {});
    return limit != null && Number(countedMinor || 0) + (money.debit || money.credit) > limit;
  }
  /** the most this line may be for posting by itself: the rule's limit, or the lower `post_to_minor` of a set that fits it. A line two sets fit takes the lowest. The rule still fits above it: only posting waits */
  function postLimit(rule, line, account, ruleLimitMinor) {
    var own = matcher_().setsThatFit((rule || {}).when || {}, line || {}, account).filter(function (set) { return set.post_to_minor != null; });
    return Math.min.apply(null, [Number(ruleLimitMinor)].concat(own.map(function (set) { return Number(set.post_to_minor); })));
  }
  /** which of the rule's words took this line, as the rule holds it: the first that holds in the set that fits (not a "has not"); null when the set asks no words or nothing fits */
  function took(rule, line, account) {
    var match = matcher_(), set = match.blockOf((rule || {}).when || {}, line || {}, account);
    var hits = ((set || {}).text || []).filter(function (test) { return test.op !== 'not' && match.textHolds(test, line || {}); }).map(function (test) {
      return match.wordsOfTest(test).filter(function (word) { return match.textHolds({ field: test.field, op: test.op, value: word }, line || {}); })[0];
    });
    return hits.length ? hits[0] : null;
  }

  var EXPORTS = { postLimit: postLimit, monthLimit: monthLimit, overMonth: overMonth, took: took };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBBankRulePosting (loaded after bank-recon-match.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBBankRulePosting = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
