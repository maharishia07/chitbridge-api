/**
 * books-bill-bands.js — THE ONE AGEING, PER BILL (W15-94): each open bill's follow-up band and its days past due (split out of books-engines.js, whose size row may not grow).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      billBands(docs, asOf, creditDaysOf, side) → { ref → { band, days_late, age_days, overdue, no_terms, due_date } } · lateByParty(docs, bands) → Map party → { oldest_due, no_terms } ·
 *           lateDaysByAge(docs, bands) → { age_days: { d0_30, d31_60, over60 }, bill_count } of ONE party's open bills
 * CALLED BY books-engines.billBands (the one door: lib/books-party-bills · routes/books.js GET /party/:id/bills · /dues)
 * FLOW      the netted documents → books-engines.followDocs (the credit-days resolver) → the engine's follow-up ageing, by bill → the band and the days late
 * CARD      16-finance/receivables-and-payables
 */
'use strict';
const Engines = require('./books-engines');

/**
 * THE ONE AGEING, PER BILL: each open document's follow-up band (a key of the follow-up set) and its days past due — the same netted documents, the same credit-days
 * resolver and the same engine set as `follow` (followUp), so a bill's row, its party's chips and the page total cannot differ. A bill not yet due has days_late null.
 * → { ref → { band, days_late, age_days, overdue, no_terms } }
 * ACC-412: `overdue` is THE flag (past a real due date; false for a no-terms bill); `days_late` is null for it; `age_days` = days since the due-or-bill date, for the band only.
 */
function billBands(docs, asOf, creditDaysOf, side) {
  const list = Engines.followDocs(docs, creditDaysOf).filter((doc) => doc.outstanding_minor > 0),
    dayNumber = (text) => Date.parse(String(text) + 'T00:00:00Z') / 86400000,
    out = Object.create(null);
  const by = Engines.ledger().ageing(list.map((doc) => Object.assign({}, doc, { party: doc.ref })), asOf, side === 'payable' ? 'payable' : 'receivable', { set: 'followup' }).by_party;
  list.forEach((doc) => {
    const aged = by[doc.ref];
    if (!aged) return;
    const band = Engines.followKeys().find((key) => aged.undisputed[key] || aged.disputed[key]) || null,
      late = dayNumber(asOf) - dayNumber(doc.due_date); /* whole days: both are UTC midnights; followDocs already filled due_date through the ONE due reader (dueOf), so it is read, never re-dated */
    const noTerms = !!doc.no_terms,
      age = late >= 0 ? late : null;
    /* ACC-412 (30 Nov, coordinator: both sides): no terms = due on the bill date, so overdue + the flag; the cash projection still leaves an unpromised receivable out */
    out[doc.ref] = { band, days_late: age, age_days: age, overdue: age > 0, no_terms: noTerms, due_date: String(doc.due_date || '') || null };
  });
  return out;
}

/**
 * MANY PARTIES AT ONCE (cold walk 29 Nov Q3): the same bands folded by party → Map party → { oldest_due, no_terms }. oldest_due = the oldest REAL due date (billBands' own due_date:
 * own date, else bill date + credit days; a payable with no terms is due on its bill date (ACC-412), a receivable with none has null), no_terms = some open bill of the party is aged without terms. The CRM party list reads THIS, so a no-terms
 * party is never "late" there while /dues says not overdue. A party with only no-terms bills has oldest_due null.
 */
function lateByParty(docs, bands) {
  const out = new Map();
  (docs || []).forEach((doc) => {
    const band = bands[doc.ref];
    if (!band) return;
    const key = String(doc.party),
      partyLate = out.get(key) || { oldest_due: null, no_terms: false };
    if (band.no_terms) partyLate.no_terms = true;
    if (band.due_date && (!partyLate.oldest_due || band.due_date < partyLate.oldest_due)) {
      partyLate.oldest_due = band.due_date; /* sum-ok: a due-date compare, not a figure */
      partyLate.oldest_days = band.overdue ? band.days_late : null; /* that same bill's days past due, to the shop's day; not yet late = no days */
    }
    out.set(key, partyLate);
  });
  return out;
}

/** the follow-up buckets as the pages' three late ages (books-dues-late pageMoney cuts the money the same way) */
const PAGE_AGE = { d61_90: 'over60', d90_plus: 'over60' }; /* the follow-up bands the page shows as one; the others keep their own name */

/** ONE party's open bills, per late age: the days of the oldest late bill OF THAT AGE (null = no late bill of that age), and how many bills are open. So a figure of one age and the days beside it speak of the same bills. */
function lateDaysByAge(docs, bands) {
  const age_days = { d0_30: null, d31_60: null, over60: null };
  let bill_count = 0;
  (docs || []).forEach((doc) => {
    const aged = bands[doc.ref];
    if (!aged) return;
    bill_count++;
    const age = aged.overdue && (PAGE_AGE[aged.band] || aged.band);
    if (age && (age_days[age] === null || aged.days_late > age_days[age])) age_days[age] = aged.days_late; /* sum-ok: a count of days, the largest kept */
  });
  return { age_days, bill_count };
}

module.exports = { billBands, lateByParty, lateDaysByAge };
