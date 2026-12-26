/* app/till-send.js - HOW THE BROWSER COUNTER SENDS A BILL OR NOTE, a part of the till page (till.html) kept in its own file to hold the page's size row (ORD-107, 2026-12-27).
 *
 * OWNS      cbSendWithClock: the one send of POST /api/chits/send from a browser, with the counter's clock (X-Counter-Now)
 * ID        CTR008
 * OWNER     cb-counter
 * RISK      money (a bill is sent once)
 * FLOW      CloudHost.drain → cbSendWithClock → POST /api/chits/send with the clock → (threw) once more without → answered: clock off for 30 minutes
 * CALLED BY till.html's CloudHost.drain; loaded by <script src="/app/till-send.js"> before the page's main script. Missing: the page sends as it always did.
 * CARD      09-counter/offline-queue-and-replay
 *
 * ⚠️ MASTER: this file in the api kit (tools/tally-connector/till-send.js); scripts/vendor-till.cjs copies it to web public/app/till-send.js and the service worker shelves it.
 * The shop PC's program sends its own bills (till.js) and is no browser, so it needs none of this.
 */
'use strict';

/* until when the clock is left off, after a server showed it cannot take the header */
var cbClockOffUntil = 0;

/** send with the counter's clock, so the server can tell when a paper was made. An older server refuses the header before anything leaves the browser (the preflight),
 *  so a send that THREW, never one that was answered and never one our own time limit ended, is made once more without it: the same body, and its client_ref makes a second arrival the first one's answer.
 *  Only when the second is answered is the clock left off, for half an hour. Another route, or no client_ref, goes as before. */
async function cbSendWithClock(url, init, payload) {
  if (!/\/api\/chits\/send$/.test(url) || !payload.client_ref || Date.now() < cbClockOffUntil) return fetchBy(url, init);
  var timed = Object.assign({}, init, { headers: Object.assign({ 'X-Counter-Now': new Date().toISOString() }, init.headers) });
  try { return await fetchBy(url, timed); }
  catch (failure) {
    cbQuiet('cbSendWithClock:1', failure);
    if (failure && failure.name === 'AbortError') throw failure;   /* our own time limit: a second wait would outlast drain's watchdog, and a slow line is no old server */
    var plain = await fetchBy(url, init);
    cbClockOffUntil = Date.now() + 30 * 60 * 1000;
    return plain;
  }
}
