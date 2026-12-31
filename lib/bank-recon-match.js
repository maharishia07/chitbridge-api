/* ADOPTED from chitbridge-engines v1.183.0 · bank-recon-match · sha256 b3dad1879a2bdfaf0e7c2212ac7b35b620e192c608ab948237f0a0cd0bbb7358 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · bank-recon-match. Edited ONLY in chitbridge-engines/src/bank-recon-match.js; every platform adopts a released version of it. */
/*
 * src/bank-recon-match.js — the matching step of a bank reconciliation, statement lines against the books
 *
 * OWNER     cb-finance
 * RISK      money
 * OWNS      the MATCHING step of a bank reconciliation: statement lines against the books' bank lines, in passes (posted ref of THIS file, same reference, same amount inside the window, one-to-many, many-to-one), the entries made from another statement file kept out of the amount+date pass (bizbank P3-07), the near matches, and the small vocabulary those passes share (side, day number, reference keys, day gap).
 * CALLED BY bank-recon.js (match, nearMatches and the shared vocabulary, by delegation; the public API of bank-recon is unchanged). Moved out of bank-recon.js with no change of behaviour except the P3-07 exclusion. It never reads bank-recon.js: one direction, no cycle.
 * FLOW      (stmtLines, ledgerLines, { window_days, line_refs, posted }) ──▶ match ──▶ { matched, unmatched_stmt, unmatched_ledger, ambiguous }. Pure; nothing reads the clock.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note The matching step, moved out of bank-recon.js by responsibility. Pure.
  /** the side of money a line moves, in one word: out of the bank, or into it (one place, so the core names the direction once) */
  var SIDE_ = function (out) {
    return out ? 'out' : 'in';
  };
  /** a statement line's money out and in, in minor units (0 for a figure it does not carry) */
  function lineMoney_(line) {
    return { debit: +line.debit_minor || 0, credit: +line.credit_minor || 0 };
  }
  var dayNo_ = function (isoDay) {
    var millis = Date.parse(String(isoDay) + 'T00:00:00Z');
    return isFinite(millis) ? Math.round(millis / 86400000) : NaN;
  };
  /** a reference reduced to what both sides can agree on: upper-case alphanumerics, leading zeros off a pure number */
  var refKey_ = function (printed) {
    var text = String(printed == null ? '' : printed)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, '') : text;
  };
  /** the reference keys one side offers: its ref, its cheque no., and any 6+ digit run in its narration (a transaction reference) */
  function keysOf_(ref, chequeNo, narration) {
    var list = [],
      addKey = function (value) {
        var normalised = refKey_(value);
        if (normalised && normalised.length >= 3 && list.indexOf(normalised) < 0) list.push(normalised);
      };
    addKey(ref);
    addKey(chequeNo);
    String(narration || '').replace(/\d{6,}/g, function (digitRun) {
      addKey(digitRun);
      return digitRun;
    });
    return list;
  }
  var share_ = function (ours, theirs) {
    return ours.some(function (key) { return theirs.indexOf(key) >= 0; });
  };

  /** the first subset (in index order, smallest sizes first) of `items` whose minor sum is `target`, 2+ members — or the whole set when it sums */
  function subset_(items, target) {
    if (items.length < 2 || items.length > 20) return null;
    var total = items.reduce(function (sum, x) {
      return sum + x.m;
    }, 0);
    if (total === target) return items.slice();
    for (var size = 2; size < items.length; size++) {
      var pick = [],
        found = null;
      /* choose `left` more members from index `from` on, lowest indexes first, stopping at the first set that sums to the target */
      (function rec(from, left, sum) {
        if (found) return;
        if (left === 0) {
          if (sum === target) found = pick.slice();
          return;
        }
        for (var at = from; at <= items.length - left; at++) {
          if (sum + items[at].m > target) continue;
          pick.push(items[at]);
          rec(at + 1, left - 1, sum + items[at].m);
          pick.pop();
          if (found) return;
        }
      })(0, size, 0);
      if (found) return found;
    }
    return null;
  }

  /**
   * ⭐ match(stmtLines, ledgerLines, { window_days = 3 }) → { matched: [{ stmt: [i…], ledger: [id…], how }], unmatched_stmt: [{ i, …line }],
   *   unmatched_ledger: [ledger line], ambiguous: [{ stmt: i, candidates: [id…] }] }
   * Passes, in order: (a) 'ref' — the same reference (ref / cheque no. / a UTR in the narration) and the same amount and side;
   * (b) 'amount+date' — the same amount and side within the window, where the pair is each other's only candidate (repeated until
   * nothing more resolves; what stays tied is listed under `ambiguous` and left unmatched, never guessed); (c) 'one-to-many' — one
   * statement line is the sum of several ledger lines of one day (a deposit of several receipts) and 'many-to-one' the reverse.
   * A ledger line is matched at most once; the same inputs always give the same answer. Nothing is edited: a match is a record
   * of statement line numbers against ledger line ids.
   */
  function match(stmtLines, ledgerLines, opts) {
    var win = opts && opts.window_days != null ? Math.max(0, +opts.window_days) : 3;
    var list = statementRows_(stmtLines);
    var ledgerRows = ledgerRowsOf_(ledgerLines);
    var matched = [];
    matchByPostedRef_(list, ledgerRows, matched, opts);
    matchByRef_(list, ledgerRows, matched);
    markOtherFile_(ledgerRows, opts);
    var ambiguous = matchByAmountDate_(list, ledgerRows, matched, win);
    matchToDay_(list, ledgerRows, win, function (item, group) { takeMatch_(matched, [item], group, 'one-to-many'); });
    matchToDay_(ledgerRows, list, win, function (entry, group) { takeMatch_(matched, group, [entry], 'many-to-one'); });
    return matchResult_(list, ledgerRows, matched, ambiguous);
  }
  /** each statement line as a row to match: its index, side, minor amount, day number and reference keys; a line that moves no money starts used */
  function statementRows_(stmtLines) {
    return (stmtLines || []).map(function (item, index) {
      var debit = +item.debit_minor || 0,
        credit = +item.credit_minor || 0;
      return {
        i: index,
        line: item,
        side: SIDE_(debit),
        m: debit || credit,
        day: dayNo_(item.date),
        keys: keysOf_(item.ref, item.cheque_no, item.narration),
        used: !debit && !credit
      };
    });
  }
  /** each ledger line as a row to match (the same shape, `k` for its index); a line whose Dr equals its Cr starts used */
  function ledgerRowsOf_(ledgerLines) {
    return (ledgerLines || []).map(function (item, index) {
      var debit = +item.dr_minor || 0,
        credit = +item.cr_minor || 0;
      return { k: index, line: item, side: SIDE_(credit > debit), m: Math.abs(debit - credit), day: dayNo_(item.date), keys: keysOf_(item.ref, null, ''), used: debit === credit };
    });
  }
  /** record a match: mark both sides used and add { stmt: [row indexes], ledger: [ledger line ids], how } to `matched` */
  function takeMatch_(matched, rows, entries, pass) {
    rows.concat(entries).forEach(function (item) { item.used = true; });
    matched.push({
      stmt: rows.map(function (item) {
        return item.i;
      }),
      ledger: entries.map(function (x) {
        return x.line.id;
      }),
      how: pass
    });
  }
  /** the days between a statement row and another row */
  function dayGap_(statementRow, other) {
    return Math.abs(statementRow.day - other.day);
  }
  /** nearest day first, then ledger order — the sort that picks among ledger rows sharing a reference */
  function byProximity_(statementRow, first, second) {
    return dayGap_(statementRow, first) - dayGap_(statementRow, second) || first.k - second.k;
  }
  /** the dates of a day-grouped pool, nearest to `day` first (the earlier date first on a tie) */
  function daysNearestFirst_(byDay, dayNumber) {
    return Object.keys(byDay).sort(function (first, second) {
      return Math.abs(dayNo_(first) - dayNumber) - Math.abs(dayNo_(second) - dayNumber) || (first < second ? -1 : 1);
    });
  }
  /**
   * (0) v1.98.0 (B5 / Fable 30-SECONDS): a line that was ADDED from this very statement is paired with the entry it made, ONE TO ONE BY OCCURRENCE. opts.line_refs = the line's own client_ref per statement line
   * (bank-project refsOf: 'bank:<fingerprint>-<n>', n = its place among identical lines) and opts.posted = { <client_ref>: <entry_no> } (the books' own record of what each ref posted). Two equal lines on
   * one day (Bunnings 96.80 twice) carry two refs and made two entries: each pairs with its own, so neither is left 'missing in the bank' nor 'missing in the books'. Same amount and side only (a
   * mismatch is left to the later passes and the statement check); a ref with no entry in the ledger given changes nothing.
   */
  function matchByPostedRef_(list, ledgerRows, matched, opts) {
    var refs = opts && opts.line_refs,
      posted = opts && opts.posted;
    if (!refs || !posted) return;
    list.forEach(function (item) {
      var entryNo = posted[refs[item.i]];
      if (item.used || entryNo == null) return;
      var hit = ledgerRows.filter(function (x) {
        return !x.used && x.side === item.side && x.m === item.m && String(x.line.entry_no) === String(entryNo);
      })[0];
      if (hit) takeMatch_(matched, [item], [hit], 'posted');
    });
  }
  /** (a) the same reference and amount */
  function matchByRef_(list, ledgerRows, matched) {
    list.forEach(function (item) {
      if (item.used || !item.keys.length) return;
      var candidates = ledgerRows.filter(function (x) {
        return !x.used && x.side === item.side && x.m === item.m && share_(item.keys, x.keys);
      }).sort(function (first, second) {
        return byProximity_(item, first, second);
      });
      if (candidates.length) takeMatch_(matched, [item], [candidates[0]], 'ref');
    });
  }
  /**
   * bizbank P3-07: an entry the books made from a line of ANOTHER statement file (its client_ref is in opts.posted but is not one of THIS file's opts.line_refs) belongs to that line, so it is
   * never an amount+date candidate for a line here (the 3 Dec account fee 15.00 must not pair with the 30 Nov fee posted from the November file). Needs both maps: with either missing nothing is marked.
   */
  function markOtherFile_(ledgerRows, opts) {
    var refs = opts && opts.line_refs,
      posted = opts && opts.posted;
    if (!refs || !posted) return;
    var own = {};
    Object.keys(refs).forEach(function (at) { own[refs[at]] = true; });
    var other = {};
    Object.keys(posted).forEach(function (ref) { if (!own[ref] && posted[ref] != null) other[String(posted[ref])] = true; });
    ledgerRows.forEach(function (x) { if (other[String(x.line.entry_no)]) x.otherFile = true; });
  }
  /** (b) the same amount inside the window, each the other's only candidate; repeated until nothing more resolves → the lines still tied, as [{ stmt, candidates: [ledger ids] }] */
  function matchByAmountDate_(list, ledgerRows, matched, win) {
    var ambiguous = [];
    for (var again = true; again;) {
      again = false;
      ambiguous = [];
      var cand = {},
        back = {};
      list.forEach(function (item) {
        if (item.used) return;
        cand[item.i] = ledgerRows.filter(function (x) {
          return !x.used && !x.otherFile && x.side === item.side && x.m === item.m && dayGap_(item, x) <= win;
        });
        cand[item.i].forEach(function (x) {
          (back[x.k] = back[x.k] || []).push(item);
        });
      });
      list.forEach(function (item) {
        if (item.used || !cand[item.i] || !cand[item.i].length) return;
        if (cand[item.i].length === 1 && back[cand[item.i][0].k].length === 1) {
          takeMatch_(matched, [item], [cand[item.i][0]], 'amount+date');
          again = true;
        }
      });
      /* (b2) same-amount lines a few days apart tie inside the window: a line and an entry on the SAME DAY, each the other's only same-day candidate, pair when the WHOLE tie resolves by exact days and the tied entries are 2+ days apart (B14b keeps consecutive-day equal receipts for a person; never nearest day: a lagging bank would settle the wrong party; a gap tie stays ambiguous). */
      if (!again) list.forEach(function (item) {
        var all = cand[item.i] || [], day0 = function (x, other) { return dayGap_(other, x) === 0; }, mine = all.filter(function (x) { return day0(x, item); });
        if (item.used || all.length < 2 || mine.length !== 1) return;
        var same = back[mine[0].k].filter(function (other) { return day0(mine[0], other); });
        if (same.length === 1 && all.every(function (x) { return (x === mine[0] || dayGap_(x, mine[0]) > 1) && back[x.k].some(function (other) { return day0(x, other); }); })) { takeMatch_(matched, [item], [mine[0]], 'amount+date'); again = true; }
      });
      if (!again) list.forEach(function (item) {
        if (!item.used && cand[item.i] && cand[item.i].length) ambiguous.push({ stmt: item.i, candidates: cand[item.i].map(function (x) { return x.line.id; }) });
      });
    }
    return ambiguous;
  }
  /** (c) one row = several rows of the other side on one day, the nearest day first; `take` records the match */
  function matchToDay_(ones, others, win, take) {
    ones.forEach(function (one) {
      if (one.used) return;
      var byDay = {};
      others.forEach(function (other) {
        if (!other.used && other.side === one.side && dayGap_(one, other) <= win) (byDay[other.line.date] = byDay[other.line.date] || []).push(other);
      });
      var days = daysNearestFirst_(byDay, one.day), group = null;
      for (var count = 0; count < days.length && !group; count++) group = subset_(byDay[days[count]], one.m);
      if (group) take(one, group);
    });
  }
  /** what match() returns: the matches, what is left on each side, and the ties that stayed tied */
  function matchResult_(list, ledgerRows, matched, ambiguous) {
    ambiguous = ambiguous.filter(function (item) {
      return !list[item.stmt].used;
    });
    return {
      matched: matched,
      unmatched_stmt: list
        .filter(function (item) {
          return !item.used;
        })
        .map(function (item) {
          return Object.assign({ i: item.i }, item.line);
        }),
      unmatched_ledger: ledgerRows.filter(function (x) {
        return !x.used;
      }).map(function (x) {
        return x.line;
      }),
      ambiguous: ambiguous
    };
  }

  /**
   * ⭐ nearMatches(unmatched_stmt, unmatched_ledger, { look_back_days? = 45 }) → { <statement line index>: [{ id, date, entry_no, narration, gap_days }] } (B5-02)
   * match() pairs only inside its small window and only when a pair is each other's sole candidate, so a books entry that cleared late (a cheque, a card settlement) or one of two equal
   * amounts is left unmatched, and the statement line would be proposed AGAIN and posted twice. This reads what match() left over (its unmatched_stmt, each carrying its own `i`, and its
   * unmatched_ledger): a statement line whose amount and side equal an unmatched books entry's within the look-back is listed with those entries, nearest day first, so a screen can say
   * "may already be in your books" and let the person PAIR them or say it is new. Never pairs anything itself; a ledger line may be offered to several statement lines (two equal amounts).
   */
  function nearMatches(unmatchedStmt, unmatchedLedger, opts) {
    var lookBack = opts && opts.look_back_days != null ? Math.max(0, +opts.look_back_days) : 45,
      books = ledgerRowsOf_(unmatchedLedger).filter(function (entry) { return !entry.used; }),
      found = {};
    statementRows_(unmatchedStmt).forEach(function (item) {
      if (!item.m) return;
      var hits = books.filter(function (entry) {
        return entry.side === item.side && entry.m === item.m && dayGap_(item, entry) <= lookBack;
      }).sort(function (first, second) { return byProximity_(item, first, second); });
      if (hits.length)
        found[item.line.i != null ? item.line.i : item.i] = hits.map(function (entry) {
          return { id: entry.line.id, date: entry.line.date, entry_no: entry.line.entry_no || null, narration: entry.line.narration || '', gap_days: dayGap_(item, entry) };
        });
    });
    return found;
  }

  /*
   * WRITTEN RULES (Athi 27 Dec 2026, requirement 10): a rule a person wrote with several conditions, beside the payee rule the engine learns.
   * rule = { side: 'in'|'out', when: { match: 'all'|'any', text: [{ field: 'description'|'reference', op: 'has'|'is'|'starts'|'not'|'word', value | values: [any of these] }],
   *          amount_from?, amount_to? (minor units, both ends inside), account? (the bank ledger), day_from?, day_to? (day of the month), any_of?: [further sets: "or when"] }, event?, party?, label?, source? }
   * It only proposes, as every rule does. Case and runs of spaces are ignored. Nothing but `not` conditions never fits: it would take almost every line.
   */
  function fold_(text) {
    return String(text == null ? '' : text)
      .toUpperCase()
      .replace(/\s+/g, ' ')
      .trim();
  }
  var TEXT_OPS_ = {
    has: function (text, value) { return text.indexOf(value) >= 0; },
    is: function (text, value) { return text === value; },
    starts: function (text, value) { return text.indexOf(value) === 0; },
    not: function (text, value) { return text.indexOf(value) < 0; },
    /* "has the whole word(s)": the value's words stand in the line in that order, next to each other, each whole. A value of no word never holds. */
    word: function (text, value) { var asked = separated_(value); return !!asked && (' ' + separated_(text) + ' ').indexOf(' ' + asked + ' ') >= 0; }
  };
  /** a text as its words with one space between: whatever is not a letter, a mark (Indian and Arabic scripts keep their vowels) or a digit separates words */
  function separated_(text) {
    return fold_(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join(' ');
  }
  /** the words of a text condition: one `value`, or several `values` (any of them) */
  function wordsOfTest_(test) {
    return Array.isArray(test.values) ? test.values : [test.value];
  }
  /** one text condition against the line; an empty phrase or an unknown kind never holds. Several words: any of them; `not`: none of them */
  function textHolds_(test, line) {
    var words = wordsOfTest_(test).map(fold_),
      holds = TEXT_OPS_[test.op];
    if (!holds || !words.length || !words.every(Boolean)) return false;
    var text = fold_(test.field === 'reference' ? line.ref : line.narration);
    var one = function (value) { return holds(text, value); };
    return test.op === 'not' ? words.every(one) : words.some(one);
  }
  /** is a figure inside the ends given? an end not given is open */
  function inside_(figure, from, to) {
    return (from == null || figure >= from) && (to == null || figure <= to);
  }
  /** does the rule ask about the amount, or about the day of the month? */
  function asksAmount_(when) {
    return when.amount_from != null || when.amount_to != null;
  }
  function asksDay_(when) {
    return when.day_from != null || when.day_to != null;
  }
  /** is the line's amount, on whichever side, inside the rule's ends? */
  function amountHolds_(when, line) {
    var money = lineMoney_(line);
    return inside_(money.debit || money.credit, when.amount_from, when.amount_to);
  }
  /** is the line's day of the month inside the rule's ends? a line with no day never is */
  function dayHolds_(when, line) {
    return inside_(+String(line.date || '').slice(8, 10) || -1, when.day_from, when.day_to);
  }
  /** each condition of a rule with its answer for this line: [{ what: 'text'|'amount'|'account'|'day', at (of a text), holds }]; `account` is the bank ledger of the statement (a rule that names one never fits when the caller names none) */
  function conditions_(when, line, account) {
    var results = (when.text || []).map(function (test, at) {
      return { what: 'text', at: at, holds: textHolds_(test, line) };
    });
    if (asksAmount_(when)) results.push({ what: 'amount', holds: amountHolds_(when, line) });
    if (when.account) results.push({ what: 'account', holds: String(when.account) === String(account || '') });
    if (asksDay_(when)) results.push({ what: 'day', holds: dayHolds_(when, line) });
    return results;
  }
  /** a rule that only says what the words are NOT, with nothing else asked: it would take almost every line */
  function onlyNot_(when) {
    var words = when.text || [];
    return !!words.length && words.every(function (test) { return test.op === 'not'; }) && !asksAmount_(when) && !when.account && !asksDay_(when);
  }
  /** one set of conditions against the line: all of them, or any one when the set says so */
  function setFits_(when, line, account) {
    var results = conditions_(when, line, account).map(function (one) { return one.holds; });
    if (onlyNot_(when) || !results.length) return false;
    return when.match === 'any' ? results.some(Boolean) : results.every(Boolean);
  }
  /** the sets of a rule, "or when": the first is the rule's own conditions, each further one (`any_of`) keeps the rule's account and days */
  function setsOf_(when) {
    var given = { match: 'all', account: when.account, day_from: when.day_from, day_to: when.day_to };
    return [when].concat((when.any_of || []).map(function (set) { return Object.assign({}, given, set); }));
  }
  /** the first set of a rule that fits the line, or null */
  function blockOf(when, line, account) {
    return setsOf_(when).filter(function (set) { return setFits_(set, line, account); })[0] || null;
  }
  /** why a rule takes a line or leaves it: each of its sets ("when", then every "or when") with `fits` and its conditions' answers. The same answers `ruled` decides by */
  function explain(when, line, account) {
    return setsOf_(when || {}).map(function (set) {
      return { fits: setFits_(set, line || {}, account), conditions: conditions_(set, line || {}, account) };
    });
  }
  /** does a written rule fit this line? any one of its sets */
  function whenFits_(when, line, account) {
    return !!blockOf(when, line, account);
  }
  /** "Total this month up to n" of the set that fits the line, in minor units, or null. It is no sign of the line: the rule still fits, and over the total the line waits */
  function monthLimit(rule, line, account) {
    var set = blockOf(rule.when || {}, line || {}, account);
    return set && set.month_total_to_minor != null ? set.month_total_to_minor : null;
  }
  /** is the line over the month's total, given what the rule has already posted in that month (minor units, counted by the caller)? this line is included */
  function overMonth(rule, line, account, countedMinor) {
    var limit = monthLimit(rule, line, account), money = lineMoney_(line || {});
    return limit != null && Number(countedMinor || 0) + (money.debit || money.credit) > limit;
  }
  /** is the line above the most one line may be for posting by itself (minor units)? with no such figure it always is, so the line waits */
  function overPostLimit(line, limitMinor) {
    return !(Number(limitMinor) > 0) || !amountHolds_({ amount_to: Number(limitMinor) }, line || {});
  }
  /** the most this line may be for posting by itself: the rule's limit, or the lower `post_to_minor` of a set that fits it. A line two sets fit takes the lowest. The rule still fits above it: only posting waits */
  function postLimit(rule, line, account, ruleLimitMinor) {
    var own = setsOf_((rule || {}).when || {}).filter(function (set) { return set.post_to_minor != null && setFits_(set, line || {}, account); });
    return Math.min.apply(null, [Number(ruleLimitMinor)].concat(own.map(function (set) { return Number(set.post_to_minor); })));
  }
  /** which of the rule's words took this line, as the rule holds it: the first that holds in the set that fits (not a "has not"); null when the set asks no words or nothing fits */
  function took(rule, line, account) {
    var set = blockOf((rule || {}).when || {}, line || {}, account);
    var hits = ((set || {}).text || []).filter(function (test) { return test.op !== 'not' && textHolds_(test, line || {}); }).map(function (test) {
      return wordsOfTest_(test).filter(function (word) { return textHolds_({ field: test.field, op: test.op, value: word }, line || {}); })[0];
    });
    return hits.length ? hits[0] : null;
  }
  /** what a rule is called in a sentence to the person: its name, else its first phrase */
  function ruleName_(rule) {
    var first = (rule.when.text || [])[0];
    return String(rule.label || (first && wordsOfTest_(first)[0]) || 'a rule on amount or date');
  }
  /** what a rule would post, as one string to compare two rules by */
  function answerOf_(rule) {
    var event = rule.event || {};
    return JSON.stringify([rule.party || null].concat(Object.keys(event).sort().map(function (name) { return [name, event[name]]; })));
  }
  /** the rules a person put first: the lowest `place` (1 = first); a rule with no place comes after every placed one, so with no order all stay */
  function firstPlaced_(fits) {
    var placeOf = function (rule) { var n = Number(rule.place); return n > 0 ? n : Infinity; }; /* one number: a place may arrive as text */
    var lowest = Math.min.apply(null, fits.map(placeOf));
    return fits.filter(function (rule) { return placeOf(rule) === lowest; });
  }

  /**
   * ⭐ ruled(line, rules, side, account) → the written rule that fits the line, the one written last first; null when none does.
   * Where the person gave an order (`place`), only the first of the fitting rules speak (the client's own still before general).
   * Two that fit and would post DIFFERENT entries: the rule comes back with `clash`, the sentence naming both, so the line waits for the person.
   * A rule marked `general` (an accounting firm's rule for all its clients) counts only when no rule of the client's own fits: the client's own always comes first.
   * The client's own rule that fits but for its upper amount blocks the general ones: it comes back marked `over`, with `clash`, so the line is asked.
   */
  function ruled(line, rules, side, account) {
    var fits = (rules || []).filter(function (rule) {
      return !!rule && !!rule.when && rule.side === side && whenFits_(rule.when, line || {}, account);
    }).sort(function (first, second) {
      return String((second.source || {}).at || '').localeCompare(String((first.source || {}).at || ''));
    });
    if (!fits.length) return null;
    var clientsOwn = fits.filter(function (rule) { return !rule.general; });
    if (clientsOwn.length) fits = clientsOwn;
    else {
      var held = (rules || []).filter(function (rule) { return !!rule && !rule.general && rule.side === side && butForLimit_(rule, line, account); })[0];
      if (held) return Object.assign({}, held, { over: true, clash: 'over your rule\'s limit: please look' });
    }
    fits = firstPlaced_(fits);
    var other = fits.filter(function (rule) { return answerOf_(rule) !== answerOf_(fits[0]); })[0];
    return other ? Object.assign({}, fits[0], { clash: 'two of your rules fit this line, "' + ruleName_(fits[0]) + '" and "' + ruleName_(other) + '": choose' }) : fits[0];
  }

  /** does the rule post where this event does? the same kind of entry to the same party, class and account */
  function sameEntry_(rule, event) {
    var own = rule.event || { type: event.type, party: rule.party };
    return ['type', 'class', 'party', 'account', 'ledger'].every(function (name) { return String(own[name] || '') === String(event[name] || ''); });
  }
  /** does a written rule fit the line in all but its upper amount? */
  function butForLimit_(rule, line, account) {
    if (!rule.when || setsOf_(rule.when).every(function (set) { return set.amount_to == null; })) return false;
    var lift = function (set) { return set.amount_to == null ? set : Object.assign({}, set, { amount_to: Number.MAX_SAFE_INTEGER }); };
    var open = Object.assign({}, lift(rule.when), rule.when.any_of ? { any_of: rule.when.any_of.map(lift) } : {});
    return whenFits_(open, line || {}, account) && !whenFits_(rule.when, line || {}, account);
  }
  /**
   * ⭐ overLimit(line, rules, side, account, event) → true when a written rule that posts where `event` does fits the line in all but its upper amount: the line is over that rule's limit.
   */
  function overLimit(line, rules, side, account, event) {
    var won = event && ruled(line || {}, rules, side, account);
    return !!event && (!won || !!won.over) && (rules || []).some(function (rule) {
      return !!rule && rule.side === side && sameEntry_(rule, event) && butForLimit_(rule, line, account);
    });
  }

  /* TAUGHT RULES: the answer a person gave once, kept under the line's key (bank-recon learns it and makes the key). */
  /** is this a taught rule for this side whose key EQUALS the line's (a handle, name@bank, by containment)? */
  function taughtFits_(item, side, key, lower) {
    if (!item || item.when || !item.has || (item.side && item.side !== side)) return false;
    return item.has.indexOf('@') >= 0 ? lower.indexOf(item.has) >= 0 : item.has === key;
  }
  /** does this rule beat the best so far? the longer words win; on a tie the one taught later */
  function isBetterRule_(item, best) {
    return (
      !best ||
      item.has.length > best.has.length ||
      (item.has.length === best.has.length && String((item.source || {}).at || '') > String((best.source || {}).at || ''))
    );
  }
  /** the taught rule for this line: the best of those that fit; null when none */
  function taughtBy(rules, side, key, narration) {
    var lower = String(narration || '').toLowerCase(),
      best = null;
    rules.forEach(function (item) {
      if (taughtFits_(item, side, key, lower) && isBetterRule_(item, best)) best = item;
    });
    return best;
  }

  var EXPORTS = { separated: separated_, explain: explain, monthLimit: monthLimit, overMonth: overMonth, overPostLimit: overPostLimit, postLimit: postLimit, took: took, blockOf: blockOf, taughtBy: taughtBy, overLimit: overLimit, ruled: ruled, ruleName: ruleName_, match: match, nearMatches: nearMatches, side: SIDE_, lineMoney: lineMoney_, dayNo: dayNo_, refKey: refKey_, keysOf: keysOf_, share: share_, subset: subset_, dayGap: dayGap_, byProximity: byProximity_ };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBBankReconMatch. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBBankReconMatch = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
