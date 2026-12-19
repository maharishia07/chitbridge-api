/**
 * CARD 16-finance/receivables-and-payables
 * lib/books-pay-pattern.js — Journey 11/12 (W6-35): how each party PAYS — the days after the due date each paid bill was settled, the open bills' days late, and one tone word.
 *
 * OWNER     cb-finance
 * OWNS      patternsOf (party → pattern) · paidDaysLate (a bill's settle day less its due day) · toneOf (the ONE judgement: on_time · drifting · well_beyond · no_history) · TONE_RULE (the thresholds, named)
 * CALLED BY lib/books-dues.js readSide (GET /dues?pattern=1) · lib/books-party-bills.js read (GET /party/:id/bills?pattern=1)
 * FLOW      the netted documents (Engines.dues: open bills + the engine's own allocations, each with the day it was made) ──▶ due day of every bill through the ONE due reader (Engines.followDocs → dueOf) ──▶ open bills' days late from Engines.billBands ──▶ patternsOf
 * RISK      money
 * ⭐ ONE AGEING, NOT A SECOND: an open bill's days late is billBands' own days_late; a paid bill's due day is dueOf's. Only the settle day (the allocation's `on`) is read here. An allocation with no day (the virtual cover of a receipt on account) is no payment day: that bill has no pattern row.
 * ⭐ THE SERVER JUDGES: the page paints `tone` and never works it out from days (TONE_RULE is cb-finance's, from the Journey 11 mock; the owner to confirm).
 */
'use strict';
const Engines = require('./books-engines');

const MS_PER_DAY = 86400000;
/** the judgement of the mock (JBC.payPattern): red when the worst open bill is more than WELL_BEYOND_DAYS past the party's own usual; amber when the later half of paid bills runs more than DRIFT_DAYS later than the earlier half, or the usual is above LATE_USUAL_DAYS */
const TONE_RULE = { WELL_BEYOND_DAYS: 14, DRIFT_DAYS: 3, LATE_USUAL_DAYS: 7 };
const HALF_DIVISOR = 2;
const PAID_SHOWN = 12; /* the last paid bills a party's line carries */
const dayNumber = (day) => Date.parse(Engines.ymd(day) + 'T00:00:00Z') / MS_PER_DAY; /* the day by the ONE date reader (books-engines ymd), never cut from its text */
/** the mean of a list of day counts (a plain loop: these are days, not money) */
function meanOf(days) {
  let sum = 0;
  for (const one of days) sum += one;
  return sum / days.length;
}

/** whole days a bill was settled after its due day (negative = early): both are UTC midnights */
function paidDaysLate(settledOn, agreedDay) {
  return Math.round(dayNumber(settledOn) - dayNumber(agreedDay));
}
/** the tone word from a party's paid days (oldest first) and its worst open bill's days late (null = none late) */
function toneOf(lateDays, worstOpenLate) {
  if (!lateDays.length) return 'no_history';
  const usual = meanOf(lateDays);
  if (worstOpenLate != null && worstOpenLate > usual + TONE_RULE.WELL_BEYOND_DAYS) return 'well_beyond';
  const half = Math.ceil(lateDays.length / HALF_DIVISOR);
  if (meanOf(lateDays.slice(-half)) > meanOf(lateDays.slice(0, half)) + TONE_RULE.DRIFT_DAYS || usual > TONE_RULE.LATE_USUAL_DAYS) return 'drifting';
  return 'on_time';
}
/** the day each fully settled bill was last paid: the latest dated allocation against it (a receipt on account carries no day and is left out) */
function settleDays(dues) {
  const last = new Map();
  ((dues.open.view && dues.open.view.allocations) || []).forEach((alloc) => {
    if (alloc.on && (!last.has(alloc.debit) || alloc.on > last.get(alloc.debit))) last.set(alloc.debit, alloc.on);
  });
  return last;
}
/** one party's pattern from its paid bills (oldest paid first) and its open bills' days late */
function patternOf(paid, open) {
  const days = paid.map((bill) => bill.days_late),
    late = open.map((bill) => bill.days_late).filter((value) => value != null),
    worst = late.length ? Math.max(...late) : null;
  const usual = days.length ? Math.round(meanOf(days)) : null;
  return { paid: paid.slice(-PAID_SHOWN), open, usual_days: usual, worst_open_late: worst, tone: toneOf(days, worst), paid_count: paid.length };
}
/**
 * patternsOf(dues, { asOf, creditDaysOf, side, openByRef }) → Map partyId → { paid: [{ ref, due_date, paid_on, amount_minor, days_late }], open: [{ ref, due_date, amount_minor, days_late }], usual_days, worst_open_late, tone, paid_count }.
 * dues is Engines.dues' own answer for the side (the caller already made it: no second read).
 */
function patternsOf(dues, { asOf, creditDaysOf, side, openByRef }) {
  const settled = settleDays(dues),
    byRef = dues.outstanding.by_ref || {},
    openRefs = openByRef || {}, /* the caller's own netted open bills (it already holds them: this file nets nothing) */
    bills = Object.keys(byRef).map((ref) => byRef[ref]).filter((doc) => doc.kind === 'bill');
  const unpaidBills = bills.map((doc) => openRefs[doc.ref]).filter((doc) => doc && doc.outstanding_minor > 0);
  const bands = Engines.billBands(unpaidBills, asOf, creditDaysOf, side);
  const dueOf = (doc) => (Engines.followDocs([doc], creditDaysOf)[0] || doc).due_date;
  const parties = new Map();
  const slot = (party) => parties.get(party) || parties.set(party, { paid: [], open: [] }).get(party);
  bills.forEach((doc) => {
    const open = openRefs[doc.ref] && openRefs[doc.ref].outstanding_minor > 0;
    if (open) return slot(String(doc.party)).open.push({ ref: doc.ref, due_date: bands[doc.ref] ? bands[doc.ref].due_date : null, amount_minor: openRefs[doc.ref].outstanding_minor, days_late: bands[doc.ref] ? bands[doc.ref].days_late : null });
    const paidOn = settled.get(doc.ref);
    if (paidOn) slot(String(doc.party)).paid.push({ ref: doc.ref, due_date: dueOf(doc), paid_on: paidOn, amount_minor: Math.abs(Number(doc.bill_minor)), days_late: paidDaysLate(paidOn, dueOf(doc)) });
  });
  const out = new Map();
  parties.forEach((one, party) => out.set(party, patternOf(one.paid.sort((a, b) => String(a.paid_on).localeCompare(String(b.paid_on)) || String(a.ref).localeCompare(String(b.ref))), one.open)));
  return out;
}
module.exports = { patternsOf, paidDaysLate, toneOf, patternOf, TONE_RULE, PAID_SHOWN };
