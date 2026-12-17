'use strict';
/**
 * lib/books-movein-floor.js — MOVEIN-GAP-1: THE DAY THE MOVED-IN JOURNALS END (walk 16 Dec 2026, rows 24 · 35 · 36).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      noteThrough (the import's press: keeps "journals up to and including" as books_setting.moved_in_until, the day AFTER it, latest wins)
 * CALLED BY lib/move-in.js apply (general_ledger, on the import's ONE transaction, beside the proof row) · read by lib/books-start.js liveFloorDay (the one reader)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * FLOW      import added/merged journals + start was lowered (live_from set) -> moved_in_until = start of the shop-day after as_at, GREATEST of all presses -> liveFloorDay = the EARLIER of live_from and moved_in_until
 * ⭐ The months between the last moved-in journal and the day the shop switched on are in neither system: they are OURS (bank lines offered, BAS owed, sign-offs asked). Never later than the switch-on day (live_from caps it at read).
 */
/** noteThrough(handle, entity, setting, asAt, out) -> the iso moment kept, or null when nothing is kept (no journal landed, start not lowered, not migrated) */
async function noteThrough(handle, entity, setting, asAt, out) {
  if (!asAt || !setting || !setting.live_from || !(out.added + out.merged)) return null;
  if (!(await require('./schema').hasColumn('books_setting', 'moved_in_until'))) return null; /* before the migration the old floor stands */
  const hooks = require('./books-hooks'),
    engines = require('./books-engines'),
    next = engines.addDays(engines.ymd(asAt), 1),
    ts = new Date(hooks.dayBounds(next, setting).from).toISOString();
  await handle.query('UPDATE books_setting SET moved_in_until = GREATEST(COALESCE(moved_in_until, $2::timestamptz), $2::timestamptz) WHERE entity_id = $1', [entity, ts]);
  hooks.forget(entity);
  return ts;
}
module.exports = { noteThrough };
