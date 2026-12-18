'use strict';
// OWNS      carryForRead (the READ carry: Suspense kept as a balance row) and two small readers split out of books.js and books-engines.js so neither grows past its size row: contiguousYears (every fiscal year of the carry chain) and settledOf (what a bill's allocations have settled)
// CALLED BY lib/books.js carryKeyOf (contiguousYears) · lib/books-opening.js (settledOf)
// FLOW      contiguousYears(packs, pack, years) → every fiscal year from the oldest to the newest · settledOf(engine items) → { ref: settled_minor }
// CARD      16-finance/receivables-and-payables
const Engines = require('./books-engines');
const num = (v) => (v == null ? 0 : Number(v));

/** every fiscal year from the oldest year holding rows to the newest, oldest first (a year with no entries included) */
function contiguousYears(packs, pack, years) {
  if (!years.length) return [];
  const out = [years[0]],
    last = years[years.length - 1];
  while (out[out.length - 1] < last && out.length < 200) out.push(packs.fiscalYearOf(Engines.addDays(packs.fyRange(out[out.length - 1], pack).end, 1), pack));
  return out;
}

/**
 * settledOf(items) → { ref: settled_minor } — the part of each bill that its ALLOCATIONS have already settled (the engine's allocation rows, net of their reversals; a receipt on account is not an allocation, so it is not counted).
 * Only bills with something settled appear. The opening replace asks this before it reverses a bill (FIN-64: a reversal releases the allocation).
 */
function settledOf(items) {
  const out = Object.create(null);
  (items || []).filter(Boolean).forEach((item) => {
    /* the bill's half of an allocation is negative against the bill; the reversal of an allocation puts it back (engine rows, receivables.js trackAllocation_) */
    if (item.ref_kind === 'allocation' || (item.ref_kind === 'reversal' && item.reverses_kind === 'allocation')) out[item.against_ref] = (out[item.against_ref] || 0) - num(item.amount_minor);
  });
  Object.keys(out).forEach((ref) => { if (!(out[ref] > 0)) delete out[ref]; });
  return out;
}

/**
 * carryForRead(ledger, args) → CBLedger.carryForward's answer for a READ of the next year. The engine refuses to carry while Suspense is not nil (right for CLOSING the year: period.yearClose
 * still calls it strict); a read must still answer, so the carry is made from the balances WITHOUT the Suspense rows and ONE account-grain Suspense row (the engine's own suspense_minor, dr − cr) is
 * put back: the next year opens with Suspense still standing, TB and BS balance, retained and profit are unchanged. ok:true; suspense_minor says what is carried. Never stored as a flag.
 * DEBT: replace by an engines option keep_suspense (engines tag + adopt round) — until then this is the ONE reader of that rule.
 */
function carryForRead(ledger, args) {
  const first = ledger.carryForward(args);
  if (first.ok !== false || !first.suspense_minor) return first;
  const code = Engines.packs().accountOf(args.pack, 'suspense').code,
    rest = ledger.carryForward(Object.assign({}, args, { balances: (args.balances || []).filter((row) => row.code !== code) })),
    net = first.suspense_minor;
  rest.rows.push({ fiscal_year: rest.to, period: 0, code, role: 'suspense', party: null, dr_minor: net > 0 ? net : 0, cr_minor: net < 0 ? -net : 0 });
  return Object.assign({}, rest, { suspense_minor: net, balanced: true });
}

/** the sha256 key of a year's carry: the year before it, that year's stored-rows stamp, the key of the year before THAT, and the pack key */
function carryKeyHash(before, stamps, keys, packKey) {
  return require('crypto').createHash('sha256').update([before, stamps.get(before) || 'none', keys[before] || 'none', packKey].join('|')).digest('hex');
}
module.exports = { contiguousYears, settledOf, carryForRead, carryKeyHash };
