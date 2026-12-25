'use strict';
/* lib/crossing-rules.js — the rules both ends of a crossing hold a thing to
   OWNER     cb-rail
   OWNS      the rules a thing must meet to cross to another installation that both ends read (RAIL-248)
   FLOW      value -> rule -> true or false; no database, no clock
   CARD      01-rail-core-the-chit/chits-routes
   RISK      plain
   CALLED BY routes/attachments.js (the upload door) and lib/ctpreturn.js (an arrived event)
*/
/**
 * ONE FILE PER SHARED RULE, SO THE TWO ENDS CANNOT DRIFT. A sender that takes what the receiver refuses puts an event at the head of the chit's queue
 * that is never accepted, and every later change of that chit waits behind it.
 */

/** a file must be named: blanks are not a name */
const hasFileName = (name) => typeof name === 'string' && name.trim().length > 0;

module.exports = { hasFileName };
