'use strict';
// lib/dispute-state.js — is a dispute OPEN as at a shop day? (DESIGN-DISPUTED-RAIL-READ s4)
// OWNER     cb-rail
// RISK      money (it decides which bills the books show as disputed)
// OWNS      stateAt(dispute, day, zone) → 'open' | 'ended' | null — ONE pure function: no database, no setting, no clock ("today" is passed in by the caller)
// CALLED BY lib/books-rail-held.js (the books' read-only flag)
// FLOW      a dispute row of MY copy (created_at, status, resolved_at) · the shop day · the shop zone → the state at the END of that day
// CARD      03-disputes-service-and-register/dispute-may
// SLICE 1: open and ended only. The ASSUMED-RESOLVED clock (design s5) needs a stamped number of days on the dispute (a migration, cb-db, the owner runs the SQL); a dispute
// with no stamp never becomes assumed resolved (design s5), which is all this slice knows.
const hooks = require('./books-hooks');

/** null = not raised yet at the end of `day` · 'ended' = the raiser resolved it on or before `day` (it ends on its own day) · 'open' otherwise */
function stateAt(dispute, day, zone) {
  const raisedDay = hooks.dayOf(dispute.created_at, zone);
  if (!raisedDay || !day || raisedDay > day) return null;
  if (String(dispute.status) === 'resolved' && dispute.resolved_at) {
    const endedDay = hooks.dayOf(dispute.resolved_at, zone);
    if (endedDay && endedDay <= day) return 'ended';
  }
  return 'open';
}

module.exports = { stateAt };
