'use strict';
/**
 * lib/parallel-run-match.js — two readings of THEIR file the parallel run makes before it compares (ACC-507, ACC-236).
 *
 * OWNS      wholeNameLedger (a name of ours that ends in brackets, read as name + code, put back together) · periodAmount (the lone period-headed column of a P&L or balance sheet).
 * CALLED BY lib/parallel-run.js (preflight · matchOf); tests/acc-232-parallel-run.test.cjs through the compare and preflight doors. Pure: no database.
 *
 * CARD 14-accounting/parallel-run
 */
/** a column headed by its period ("Oct 2026", "31 October 2026"), the way a P&L or balance sheet export names its amount */
const PERIOD_HEADER = /^(\d{1,2}\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s-]+\d{2,4}$/i;
const clean = (value) =>
  String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, ' ');

/** ACC-236: a P&L or balance sheet with no column called Amount and exactly ONE unread column headed by a period: that column is offered as the amount, for the person to confirm. Two or more: they pick */
function periodAmount(part, guessed) {
  if ((part !== 'pl' && part !== 'bs') || guessed.missing.indexOf('amount') < 0) return guessed;
  const periods = guessed.guess.filter((item) => !item.field && PERIOD_HEADER.test(clean(item.incoming)));
  if (periods.length !== 1) return guessed;
  return Object.assign({}, guessed, {
    guess: guessed.guess.map((item) => (item === periods[0] ? { incoming: item.incoming, field: 'amount', how: 'period', confidence: 0.7, why: 'headed by a period: read as the amount' } : item)),
    missing: guessed.missing.filter((key) => key !== 'amount'),
    ready: false
  });
}

/** ACC-507: the reader takes a trailing "(…)" as their code, so "Sales (standard-rated)" (the name of our own ledger) arrives as name + code; the two put back together, when that is exactly a ledger of ours, is the match */
function wholeNameLedger(theirRow, index) {
  if (!theirRow.code || index.bySource.get(clean(theirRow.code).toUpperCase())) return null; /* a code of theirs we know wins */
  const found = index.byName.get(clean(theirRow.name + ' (' + theirRow.code + ')').toLowerCase());
  return found && !found.is_group ? found : null;
}

module.exports = { periodAmount, wholeNameLedger };
