'use strict';
/**
 * @stage tested
 * lib/home-facts-rail-items.js — the Home rail's per-chit rules: whether a chit is the shop's own note, and how one open chit is listed (its age, who it is with, its value, why it is stuck)
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      isOwnNote · railItemOf (one open chit as the rail lists it) · OPEN (the open statuses) — split out of lib/home-facts.js, no rule of its own: each reads one chit row and says what it holds
 * CALLED BY lib/home-facts.js (railChits, railMeasure)
 * FLOW      a select.rows chit row ──▶ isOwnNote / railItemOf ──▶ the item the rail's list shows (lib/home-facts railChits sorts and hides costs)
 * CARD      28-platform-and-operations/home-facts
 */
const DAY_MS = 86400000;
/**
 * ⭐ A CHIT THE SHOP SENT TO ITSELF IS NEVER "STUCK" (Athi, 2026-10-09: stuck ideally zero). Nobody else can answer it, so "nobody answered"
 * is not an exception — it is a note to self, a counter sale or a summary. The ones with a defined end (a counter sale, a day / week /
 * month summary) are CLOSED by the books when they post (lib/books-hooks closeDone); the ones with none stay open as "in" — your own
 * to-do — and are listed on the In tab, never as stuck. A chit from anyone else keeps lib/measure's test.
 */
function isOwnNote(x, entity) {
  return String(x.sender_entity_id) === String(entity) && x.direction === 'received';
}
/* W2-RAIL R2: the status words are the ONE table (lib/rail-actions BUCKETS / OPEN_STATES) — never spelled here */
const { OPEN_STATES: OPEN, BUCKETS } = require('./rail-actions');
const nameOf = (x) => {
  if (x.direction === 'received') return x.sender_entity_display_name || null;
  const recipient = Array.isArray(x.all_recipients) ? x.all_recipients[0] : null;
  return (recipient && (recipient.display_name || recipient.name || recipient.entity_display_name)) || null;
};
/** a stuck chit's reason, in a shopkeeper's words: what is waiting, on whom, for how long */
function whyStuck(x, days) {
  const ageWords = days === 1 ? '1 day' : days + ' days';
  if ((+x.open_disputes || 0) > 0) return 'A dispute is open, and the chit is ' + ageWords + ' old.';
  const unanswered = BUCKETS.open.includes(x.current_status);
  if (x.direction === 'received')
    return unanswered ? 'They sent it ' + ageWords + ' ago and you have not answered.' : 'You accepted it, but it is not finished after ' + ageWords + '.';
  return unanswered ? 'You sent it ' + ageWords + ' ago and they have not answered.' : 'They accepted it, but it is not finished after ' + ageWords + '.';
}
/** AMOUNT: the quoted total, else what the chit's own body carries (an advice's payment, an expense's amount); none -> undefined, never a made-up 0.00 */
const quotedValueOf = (x) => [x.value, x.alt_value].find((item) => item != null && Number(item) > 0);

/** days since the chit was made, to one decimal */
const ageDaysOf = (x, now) => Math.round(((now - new Date(x.created_at).getTime()) / DAY_MS) * 10) / 10;

/** the subject a rail item shows: the person's own words, else the automatic ones */
const subjectOf = (x) => x.manual_subject || x.auto_subject || null;

/** the kind a rail item shows: a payment advice, else the chit's purpose */
const kindOf = (x) => (x.biz_kind === 'payment_advice' ? 'payment_advice' : x.purpose || null);

/** one open chit as the rail lists it (see railChits for the shape): its age, stuck or not, who it is with, its value and whether it is the shop's own */
function railItemOf(x, ctx, clock) {
  const ageDays = ageDaysOf(x, clock.now);
  const self = isOwnNote(x, ctx.entity);
  const stuck = !self && ageDays >= clock.overdueDays; /* lib/measure: days(created_at, now) >= overdue_days — and never your own note */
  /* WHO: select.rows resolves the other side by direction (counterparty_name); the first recipient of a SENT copy is the shop itself, which read "To <your own shop>" */
  const otherSide = x.counterparty_name || (x.counterparty_id ? null : nameOf(x));
  const quoted = quotedValueOf(x);
  return {
    chit_id: x.chit_id,
    direction: x.direction,
    tab: x.direction === 'received' ? 'in' : 'out',
    stuck,
    status: x.current_status,
    created_at: x.created_at,
    age_days: ageDays,
    subject: subjectOf(x),
    who: otherSide || null,
    kind: kindOf(x),
    value: quoted == null ? null : Number(quoted),
    currency: x.currency || null,
    self,
    own: isOwnChit(x, ctx.entity, { self, otherSide }),
    why: stuck ? whyStuck(x, Math.floor(ageDays)) : null
  };
}

/** OWN: the shop's own counter sale, expense, income or credit note, or a note to self - not a thing with another party (CRM is about parties) */
function isOwnChit(x, entity, facts) {
  return (
    facts.self ||
    ['expense', 'income', 'credit_note', 'debit_note'].includes(x.purpose) ||
    x.doc_kind === 'bill_issued' ||
    (x.counterparty_id != null && String(x.counterparty_id) === String(entity)) ||
    (x.counterparty_id == null && !facts.otherSide && x.sender_entity_id != null && String(x.sender_entity_id) === String(entity))
  );
}

module.exports = { isOwnNote, railItemOf, OPEN };
