/**
 * lib/books-vat-periods.js — the UAE's VAT201 period table by the FTA stagger (moved out of lib/books-period.js, which may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      vatPeriods(pack, query, onDay, refuse) → { periods, asked } for the year before and this one; with no stagger: none, and needs 'stagger'
 * CALLED BY lib/books-period.js (returnPeriods), which hands in its own refusal
 * FLOW      the asked stagger → none: no period and the engine's own question · given: the engine's table for last year and this one, joined; a table it refuses is refused here
 * CARD      14-accounting/README
 */
'use strict';
const gstReturns = () => require('./gst-returns');

/** the UAE's VAT201 periods by the FTA stagger (asked, never guessed): the year before and this one; none and a question when the stagger is not given */
function vatPeriods(pack, query, onDay, refuse) {
  const stagger = query.stagger == null || query.stagger === '' ? null : String(query.stagger).toLowerCase(),
    year = Number(onDay.slice(0, 4)),
    out = [];
  if (!stagger) {
    const none = gstReturns().periodsFor(pack, { year });
    return { periods: [], asked: { stagger: null }, needs: 'stagger', why: none.why };
  }
  for (const y of [year - 1, year]) {
    const table = gstReturns().periodsFor(pack, { stagger, year: y });
    if (!table.ok) throw refuse(table.why);
    out.push(...table.periods);
  }
  return { periods: out, asked: { stagger: /^\d$/.test(stagger) ? Number(stagger) : stagger } };
}
module.exports = { vatPeriods };
