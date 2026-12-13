// @stage tested
'use strict';
/**
 * line-total.js — THE ONE LINE TOTAL OF A CHIT LINE, as the server keeps it (CT-1211, rail; critic 11 Dec 2026).
 *
 * OWNS      lineTotalOf (quantity x price - the line's discount, rounded to the currency's minor unit) · restamp (every line's `total` set through it, the corrections named) · sendLineTotals (the send stage that runs it)
 * OWNER     cb-rail
 * CALLED BY routes/chits.js SEND_STEPS (sendLineTotals, before sendOffers, so lib/offers-live and lib/counter-bill read the server value)
 * FLOW      line_items → engineLineOf (the engine's OWN reading of qty, price and discount; never a second reader) → lineTotalOf → line.total
 * CARD      01-rail-core-the-chit/chits-routes
 * RISK      the stored line total was the client's (it fed offers-live's base and the rewards net) — pinned by tests/rail-chit-line-total.test.cjs
 *
 * ⚠️ A COUNTER BILL IS ONLY FILLED, NEVER OVERWRITTEN: the till's total may carry a till-side discount with no `discount` key, a printed receipt the customer holds.
 * ⚠️ A removed line is left as it is. STAGE 1 REFUSES NOTHING (the till's queue retries a refusal for ever); a client total that disagrees is replaced and its line id returned in `corrected`.
 * ⚠️ the discount is the engine's own (tax-engine-line discountOf: `discount`, else the line's offer.off) — read through engineLineOf, never worked out again here.
 */
const money = require('./money');
const moneyLineTotal = require('./money-line-total'); /* the engine's one line total (chitbridge-engines v1.145.0), never rounded again here */
const { engineLineOf } = require('./tax-engine-line');
const logger = require('./logger');

/** the line's total: quantity x price less its discount, to the currency's minor unit (half away from zero on the decimal value) */
function lineTotalOf(line, currency) {
  const read = engineLineOf(line);
  return moneyLineTotal.lineTotal(read.qty, read.unit_price, read.discount, currency);
}

/** does this line carry a total at all (a blank or non-number is not one)? */
const hasTotal = (line) => line.total !== undefined && line.total !== null && String(line.total).trim() !== '' && Number.isFinite(Number(line.total));

/**
 * restamp(lines, { counterBill, currency }) → { lines, corrected: [line_id], filled: [line_id] }
 * `corrected` = a total the client sent that differed from the server's (by a minor unit or more) and was replaced; `filled` = a missing total the server wrote.
 * A counter bill: only a missing total is filled; a total it sent stays as it is.
 */
function restamp(lines, options) {
  const settings = options || {};
  const corrected = [];
  const filled = [];
  const half = 0.5 / Math.pow(10, money.decimals(settings.currency));
  const out = (Array.isArray(lines) ? lines : []).map((line) => {
    if (!line || typeof line !== 'object' || line.removed) return line;
    const server = lineTotalOf(line, settings.currency);
    if (!hasTotal(line)) {
      filled.push(line.line_id || null);
      return Object.assign({}, line, { total: server });
    }
    if (settings.counterBill || Math.abs(Number(line.total) - server) < half) return line;
    corrected.push(line.line_id || null);
    return Object.assign({}, line, { total: server });
  });
  return { lines: out, corrected, filled };
}

/**
 * CT-1211 (rail, 11 Dec 2026): THE LINE TOTAL KEPT ON A CHIT IS THE SERVER'S. The screen's per-line `total` is a hint: this send stage re-stamps it (quantity x price - the line's discount, the engine's own reading)
 * before sendOffers reads it as its base and before the rewards read it as the net. A client total that disagreed is replaced and its line id named in the answer (`corrected`), logged once as a count;
 * a missing one is filled. A counter bill is only filled, never overwritten (the till's own discount may sit in its total). Nothing is refused in this stage.
 */
async function sendLineTotals(sendState) {
  const stamped = restamp(sendState.line_items, { counterBill: sendState.counterBill, currency: sendState.currency_code });
  sendState.line_items = stamped.lines;
  sendState.corrected = stamped.corrected;
  if (stamped.corrected.length || stamped.filled.length) logger.info('chits send: line totals set by the server', { corrected: stamped.corrected.length, filled: stamped.filled.length, counter: !!sendState.counterBill, purpose: sendState.purpose });
}

/** answerOf(corrected) → { corrected: [line ids] } when the server replaced a client total, else {} (the 200 answer; a caller reads its absence as silence) */
const answerOf = (corrected) => (corrected && corrected.length ? { corrected } : {});

module.exports = { lineTotalOf, restamp, sendLineTotals, answerOf };
