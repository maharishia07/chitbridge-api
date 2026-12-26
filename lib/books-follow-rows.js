'use strict';
/**
 * books-follow-rows.js — the follow-up ageing ROWS (the bucket keys, the worst late bucket, one party's row, the page total), split out of lib/books-engines.js (file-size ratchet)
 * OWNER     cb-finance
 * RISK      money
 * OWNS      dueTodayIsNotDue(docs, asOf) · followKeys · worstBucket · followRow(follow, party) · followTotal(rows): the figures the Receivables and Payables rows read; the bucket list is the ledger engine's, handed in
 * CALLED BY lib/books-engines.js (re-exports them under the same names)
 * FLOW      ledger().AGE_FOLLOWUP keys ──▶ one party's aged undisputed + disputed per bucket ──▶ row figures + worst + terms ──▶ the page total adds the rows key by key
 * CARD      16-finance/receivables-and-payables
 */
module.exports = (ledger) => {
  const { sumKeyed } = require('./books-keyed-sum'); /* the ONE fold; a leaf module that requires nothing */
  /** the follow-up bucket keys, in order: the engine's own list (not_due first) */
  const followKeys = () => ledger().AGE_FOLLOWUP.map((bucket) => bucket[0]);

  /** A BILL DUE TODAY IS NOT LATE (26 Dec 2026): for the ageing alone it is read as due tomorrow, so it falls in not_due; the bill keeps its real due day everywhere else */
  function dueTodayIsNotDue(docs, asOf) {
    const today = String(asOf).slice(0, 10),
      tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    return docs.map((doc) => (String(doc.due_date).slice(0, 10) === today ? Object.assign({}, doc, { due_date: tomorrow }) : doc));
  }

  /** the oldest late bucket holding money (not_due is never "late"), or null */
  function worstBucket(figures) {
    const late = followKeys().slice(1);
    return late.reverse().find((key) => figures[key] > 0) || null;
  }

  /** one party's follow_up figures (minor, undisputed + disputed, as the buckets are) + worst · no_terms_minor · terms ('ok' | 'not_set') */
  function followRow(follow, party) {
    const aged = (follow && follow.ageing.by_party[party]) || { undisputed: {}, disputed: {} },
      figures = {};
    followKeys().forEach((key) => {
      figures[key] = (aged.undisputed[key] || 0) + (aged.disputed[key] || 0);
    });
    const noTerms = (follow && follow.no_terms_by_party[party]) || 0;
    return Object.assign(figures, { worst: worstBucket(figures), no_terms_minor: noTerms, terms: noTerms > 0 ? 'not_set' : 'ok' });
  }

  /** the page's follow_up_total: every row's follow_up added key by key (a row with none — a supplier — adds nothing) */
  function followTotal(rows) {
    /** a row's follow_up object, or nothing for a row without one (a supplier row, a null row) */
    const followUpOf = (row) => row && row.follow_up;
    const total = sumKeyed(rows, followKeys(), followUpOf),
      noTerms = sumKeyed(rows, ['no_terms_minor'], followUpOf).no_terms_minor; /* the ONE fold (lib/books-keyed-sum), the one place worst and terms are made */
    return Object.assign(total, { worst: worstBucket(total), no_terms_minor: noTerms, terms: noTerms > 0 ? 'not_set' : 'ok' });
  }
  return { followKeys, worstBucket, followRow, followTotal, dueTodayIsNotDue };
};
