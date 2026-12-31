/* ADOPTED from chitbridge-engines v1.183.0 · bank-rule-compare · sha256 3cf8e81c0dbfc14ac6fa129466128742962f1f60ad975f6d21681811b70ce30e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/*
 * src/bank-rule-compare.js — a bank rule being written, held against the rules already there, BEFORE it is saved
 *
 * OWNER     cb-finance
 * RISK      money (which rule answers a bank line)
 * OWNS      compare(draft, rules, lines, fits) → [{ kind: 'same' | 'enhanced' | 'against', id, lines }], the gravest first; [] when the rule may be saved
 * CALLED BY the rule form while it is written (web) and the save door of the rules (api): one answer for both
 * FLOW      each rule → its sets of conditions → is one rule's wording inside the other's? do the figures, days and accounts meet? is the answer the same? ──▶ kind
 * ⭐ same      the same conditions and the same answer
 * ⭐ enhanced  the same answer and the same wording, wider or narrower (up to 500, now up to 1,000): the rule there is changed, no second one is made
 * ⭐ against   another answer for lines both would take: by their wording, or because a line on hand fits both
 * ⭐ Two rules whose words only MIGHT meet in one line are left alone until a real line fits both (`lines` with `fits`); ruled() still makes such a line wait.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note Pure: no clock, no store, no network.
  var GRAVITY_ = { against: 0, same: 1, enhanced: 2 };
  /** the words of a text, as the matcher separates them: the one definition is bank-recon-match's */
  function separated_(text) {
    var shared = root && root.window && root.window.CBBankReconMatch;
    return (shared || require('./bank-recon-match')).separated(text);
  }

  function fold_(text) {
    return String(text == null ? '' : text).toUpperCase().replace(/\s+/g, ' ').trim();
  }
  function wordsOf_(test) {
    return (test.values || [test.value]).map(fold_).filter(Boolean);
  }
  /** one rule as its sets, each a list of conditions that must ALL hold; "any condition" is one set per condition */
  function setsOf_(asked) {
    var when = asked || {};
    var given = { account: when.account, day_from: when.day_from, day_to: when.day_to };
    var sets = [when].concat(when.any_of || []).map(function (set) {
      return Object.assign({}, given, { text: set.text || [], amount_from: set.amount_from, amount_to: set.amount_to, month: set.month_total_to_minor });
    });
    return when.match === 'any' ? [].concat.apply([], sets.map(apart_)) : sets;
  }
  function apart_(set) {
    var out = set.text.map(function (test) { return { text: [test] }; });
    if (set.amount_from != null || set.amount_to != null) out.push({ text: [], amount_from: set.amount_from, amount_to: set.amount_to });
    if (set.day_from != null || set.day_to != null) out.push({ text: [], day_from: set.day_from, day_to: set.day_to });
    if (set.account) out.push({ text: [], account: set.account });
    return out;
  }

  /** do the words of `inner` stand in `text` in that order, each whole? */
  function wholeIn_(text, inner) {
    var asked = separated_(inner);
    return !!asked && (' ' + separated_(text) + ' ').indexOf(' ' + asked + ' ') >= 0;
  }
  /** is `other` a piece of one word of `word`? Only then does every line with those whole words also have `other` as written */
  function insideOneWord_(word, other) {
    return separated_(other) === other && separated_(word).split(' ').some(function (token) { return token.indexOf(other) >= 0; });
  }
  /* what one word of a line's text says about another: every line that `op word` takes, does `op2 word2` take it too? */
  var IMPLIES_ = {
    has: { has: contains_ },
    starts: {
      has: contains_,
      starts: function (word, other) { return word.indexOf(other) === 0; },
      word: function (word, other) { var all = separated_(word).split(' '), asked = separated_(other); return !!asked && (' ' + all.slice(0, -1).join(' ') + ' ').indexOf(' ' + asked + ' ') >= 0; }
    },
    is: {
      has: contains_,
      starts: function (word, other) { return word.indexOf(other) === 0; },
      is: function (word, other) { return word === other; },
      not: function (word, other) { return word.indexOf(other) < 0; },
      word: wholeIn_
    },
    word: { word: wholeIn_, has: insideOneWord_ },
    not: { not: function (word, other) { return other.indexOf(word) >= 0; } }
  };
  function contains_(word, other) {
    return word.indexOf(other) >= 0;
  }
  /** does condition `narrow` holding make `wide` hold as well? several words are "any of them" */
  function implies_(narrow, wide) {
    var rule = narrow.field === wide.field && (IMPLIES_[narrow.op] || {})[wide.op];
    if (!rule) return false;
    var narrowWords = wordsOf_(narrow), wideWords = wordsOf_(wide);
    return !!narrowWords.length && narrowWords.every(function (word) {
      return wideWords.some(function (other) { return rule(word, other); });
    });
  }
  /** the wording of `narrow` lies inside that of `wide` */
  function wordsInside_(narrow, wide) {
    return wide.text.every(function (test) {
      return narrow.text.some(function (own) { return implies_(own, test); });
    });
  }
  /** every word one condition asks for has the word the other must not have */
  function barred_(not, asked) {
    var banned = wordsOf_(not), sure = asked.op === 'word' ? insideOneWord_ : contains_; /* whole words may stand in the line with a hyphen between them */
    return asked.op !== 'not' && banned.length === 1 && wordsOf_(asked).every(function (word) { return sure(word, banned[0]); });
  }
  /** can no line ever meet both conditions? */
  function excludes_(one, two) {
    if (one.field !== two.field) return false;
    if (one.op === 'not') return barred_(one, two);
    if (two.op === 'not') return barred_(two, one);
    if ((one.op === 'has' || one.op === 'word') && (two.op === 'has' || two.op === 'word')) return false;
    return !implies_(one, two) && !implies_(two, one) && !couldMeet_(one, two);
  }
  function couldMeet_(one, two) {
    return wordsOf_(one).some(function (word) {
      return wordsOf_(two).some(function (other) { return meet_(one.op, word, two.op, other) || meet_(two.op, other, one.op, word); });
    });
  }
  /** `is` and `starts` fix the text from its first letter; `has` may stand anywhere behind a start */
  function meet_(op, word, op2, other) {
    if (op === 'is') return !!(IMPLIES_.is[op2] && IMPLIES_.is[op2](word, other));
    return op === 'starts' && (op2 === 'has' || op2 === 'word' || (op2 === 'starts' && word.indexOf(other) === 0));
  }
  function before_(end, start) {
    return end != null && start != null && end < start;
  }
  function apartEnds_(from, to, from2, to2) {
    return before_(to, from2) || before_(to2, from);
  }
  /** no line can fit both sets */
  function disjoint_(one, two) {
    if (twoAccounts_(one, two)) return true;
    if (apartEnds_(one.amount_from, one.amount_to, two.amount_from, two.amount_to) || apartEnds_(one.day_from, one.day_to, two.day_from, two.day_to)) return true;
    return one.text.some(function (test) { return two.text.some(function (other) { return excludes_(test, other); }); });
  }
  function twoAccounts_(one, two) {
    return !!(one.account && two.account && String(one.account) !== String(two.account));
  }

  /** the answer as one text; the word on a tax invoice is no part of where the rule posts */
  function answerOf_(rule) {
    var answer = rule.answer || {};
    return JSON.stringify(Object.keys(answer).filter(function (name) { return name !== 'tax_invoice' && answer[name] != null && answer[name] !== ''; }).sort().map(function (name) { return [name, answer[name]]; }));
  }
  function conditionsOf_(rule) {
    return JSON.stringify(setsOf_(rule.when).map(function (set) {
      var text = set.text.map(function (test) { return [test.field, test.op, wordsOf_(test).sort().join('|')].join(':'); }).sort();
      return [text, [set.account || '', set.amount_from, set.amount_to, set.day_from, set.day_to, set.month].map(function (one) { return one == null ? '' : String(one); })];
    }).map(function (one) { return JSON.stringify(one); }).sort());
  }
  /** every set of one rule has its wording inside a set of the other, the same bank account or none said */
  function inside_(narrow, wide) {
    return narrow.every(function (set) {
      return wide.some(function (other) { return hasWords_(set) === hasWords_(other) && !twoAccounts_(set, other) && wordsInside_(set, other); });
    });
  }
  function hasWords_(set) {
    return set.text.some(function (test) { return test.op !== 'not' && wordsOf_(test).length > 0; });
  }
  function meets_(mine, theirs) {
    return mine.some(function (set) {
      return theirs.some(function (other) { return !disjoint_(set, other) && (wordsInside_(set, other) || wordsInside_(other, set) || overlapWhole_(set, other)); });
    });
  }
  /** for a clash only: "has A B" and "the whole words A B" take the same plain line, though neither holds the other (a hyphen; a longer word) */
  function overlapWhole_(one, two) {
    return crossInside_(one, two) || crossInside_(two, one);
  }
  function crossInside_(narrow, wide) {
    return wide.text.every(function (test) {
      return narrow.text.some(function (own) {
        if (own.field !== test.field || own.op === 'not' || test.op === 'not' || (own.op !== 'word' && test.op !== 'word')) return false;
        return wordsOf_(own).every(function (word) { return wordsOf_(test).some(function (other) { return wholeIn_(word, other); }); });
      });
    });
  }

  /** the lines on hand that both rules take, as `fits(rule, line)` (the ONE matcher, bank-recon-match) says */
  function shared_(draft, rule, lines, fits) {
    return fits ? (lines || []).filter(function (line) { return fits(draft, line) && fits(rule, line); }) : [];
  }
  /** the person has said which of the two comes first: then the order answers, and nothing is against */
  function ordered_(draft, rule) {
    return Number(draft.place) > 0 && Number(rule.place) > 0 && Number(draft.place) !== Number(rule.place);
  }
  /** two rules that post the same: the same rule, one of them wider ("enhanced"), or two of their own (null) */
  function alike_(draft, rule) {
    if (conditionsOf_(draft) === conditionsOf_(rule)) return 'same';
    var mine = setsOf_(draft.when), theirs = setsOf_(rule.when);
    return inside_(mine, theirs) || inside_(theirs, mine) ? 'enhanced' : null;
  }
  function kindOf_(draft, rule, both) {
    if (answerOf_(draft) === answerOf_(rule)) return alike_(draft, rule);
    if (ordered_(draft, rule)) return null;
    return both.length || meets_(setsOf_(draft.when), setsOf_(rule.when)) ? 'against' : null;
  }

  /**
   * compare(draft, rules, lines?, fits?): what stands in the way of saving `draft`.
   * A rule = { id, side: 'in' | 'out', on?, place?, when, answer }. A rule switched off, of the other side, or with the draft's own id is not looked at.
   */
  function compare(draft, rules, lines, fits) {
    return (rules || []).filter(function (rule) {
      return rule && rule.when && rule.on !== false && rule.side === draft.side && rule.id !== draft.id;
    }).map(function (rule) {
      var both = shared_(draft, rule, lines, fits), kind = kindOf_(draft, rule, both);
      return kind && { kind: kind, id: rule.id, lines: both };
    }).filter(Boolean).sort(function (one, two) { return GRAVITY_[one.kind] - GRAVITY_[two.kind]; });
  }

  var EXPORTS = { compare: compare };
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBBankRuleCompare = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
