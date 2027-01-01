/**
 * lib/books-vat-periods.js — the UAE's VAT201 period table by the FTA stagger (moved out of lib/books-period.js, which may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      vatPeriods(pack, query, onDay, refuse, bookYears) → { periods, asked } for the year before, this one and any past year the books hold; with no stagger: none, and needs 'stagger'
 * CALLED BY lib/books-period.js (returnPeriods), which hands in its own refusal
 * FLOW      the asked stagger → none: no period and the engine's own question · given: the engine's table for last year and this one, joined; a table it refuses is refused here
 * CARD      14-accounting/README
 */
'use strict';
/** the engine is asked through books-period, the one door to a period table (FIN-174) */
const yearTable = (pack, asked, year) => require('./books-period').ownYearTable(pack, asked, year);

/** the UAE's VAT201 periods by the FTA stagger (asked, never guessed): the year before, this one and any past year the books hold; none and a question when the stagger is not given */
function vatPeriods(pack, query, onDay, refuse, bookYears) {
  const stagger = query.stagger == null || query.stagger === '' ? null : String(query.stagger).toLowerCase(),
    year = Number(onDay.slice(0, 4));
  if (!stagger) {
    const none = yearTable(pack, {}, year);
    return { periods: [], asked: { stagger: null }, needs: 'stagger', why: none.why };
  }
  const out = require('./books-year-past').periodsAcross(pack, onDay, bookYears, [year - 1, year], (y) => {
    const table = yearTable(pack, { stagger }, y);
    if (!table.ok) throw refuse(table.why);
    return table.periods;
  });
  return { periods: out, asked: { stagger: /^\d$/.test(stagger) ? Number(stagger) : stagger } };
}
module.exports = { vatPeriods };
