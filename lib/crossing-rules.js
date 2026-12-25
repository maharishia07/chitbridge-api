'use strict';
// OWNS      the rules a thing must meet to cross to another installation that BOTH ends read (RAIL-248): the door that takes it here refuses what the far side would refuse
// CALLED BY routes/attachments.js (the upload door) · lib/ctpreturn.js (an arrived event is held to the same rule)
// FLOW      value → rule → true | false; no database, no clock
//           CARD 01-rail-core-the-chit/chits-routes
/**
 * ONE FILE PER SHARED RULE, SO THE TWO ENDS CANNOT DRIFT. A sender that takes what the receiver refuses puts an event at the head of the chit's queue
 * that is never accepted, and every later change of that chit waits behind it.
 */

/** a file must be named: blanks are not a name */
const hasFileName = (name) => typeof name === 'string' && name.trim().length > 0;

module.exports = { hasFileName };
