/**
 * lib/books-missed-close.js — the MISSED day close: a counter's cash walk-in bills on a day BEFORE today that nobody closed
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      unclosedDaysBefore(entity, setting, today, lookback) → [{ counter, day, bills }]. It decides no figure: it asks books-hooks.waitingWalkIns, the one reader, day by day.
 * CALLED BY lib/books-needs.js withDayClose (GET /api/books/daybook, GET /api/books/attention)
 * FLOW      today ──▶ each of the `lookback` days before it (never today) ──▶ days before the ledger was switched on skipped ──▶ waitingWalkIns(day) ──▶ its days joined
 * CARD      14-accounting/books-daybook
 * Split out of books-hooks.js (its file-size ratchet), so the hooks file does not grow.
 * SPEC      docs/specs/SPEC-FIGURES.md (one reader per fact); W-21
 */
'use strict';
const engines = require('./books-engines');

const MISSED_CLOSE_DAYS = 3;

/**
 * unclosedDaysBefore(entity, setting, today, lookback = MISSED_CLOSE_DAYS) → [{ counter, day, bills }] — the MISSED closes: each of the `lookback` days BEFORE the shop's today on which a counter has cash walk-in bills and no close
 * (W-21; days before the ledger was switched on (enabled_at) are left out, as the nightly sweep leaves them; the leaders' POS day-close reminder flags a missed close, never a counter still trading today). It asks waitingWalkIns, the one reader, day by day; today itself is never asked here (an open counter today stays on the Till).
 */
async function unclosedDaysBefore(entity, setting, today, lookback) {
  const hooks = require('./books-hooks');
  const missedDays = [];
  const switchedOnDay = setting && setting.enabled_at ? hooks.dayOf(new Date(setting.enabled_at).toISOString(), setting) : null; /* the nightly sweep's own rule (books-nightly step 2): a day before the ledger was switched on is nobody's missed close */
  for (let daysBack = 1; daysBack <= (lookback || MISSED_CLOSE_DAYS); daysBack++) {
    const dayAsked = engines.addDays(today, -daysBack);
    if (switchedOnDay && dayAsked < switchedOnDay) continue;
    const missed = await hooks.waitingWalkIns(entity, setting, dayAsked);
    if (missed) missedDays.push(...missed.days);
  }
  return missedDays;
}

module.exports = { unclosedDaysBefore, MISSED_CLOSE_DAYS };
