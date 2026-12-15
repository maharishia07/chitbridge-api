/* ADOPTED from chitbridge-engines v1.145.0 · money-line-total · sha256 0772b201af558909e89504149b2c25fe32333643df09c2cc2f0aad1138cd1ddf — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · money-line-total. Edited ONLY in chitbridge-engines/src/money-line-total.js; every platform adopts a released version of it. */
/*
 * money-line-total.js — the one line total of a bill line (quantity x price, less the discount, rounded to the currency)
 * OWNER     cb-counter
 * RISK      money
 * OWNS      the ONE line total of a bill line: quantity x price rounded to the currency, less the line discount, rounded again (CT-1211, v1.145.0)
 * CALLED BY api lib/line-total.js (the chit line stamp) and the web line-total sites (app.html, cart.js, cap-network-member.js): money-line-total.lineTotal(qty, price, discount, currency)
 * FLOW      (qty, price, discount, currency) ──▶ figure() each, blank or non-number = 0 ──▶ money.round(qty x price) ──▶ less discount ──▶ money.round ──▶ the line total
 * CARD      14-accounting/functions/foreign-currency
 */
(function (root) {
  'use strict';
  // @stage tested
  /**
   * lineTotal(qty, price, discount, currency) → the total of ONE bill line, to the currency's minor unit.
   * 3 x 10.00 = 30.00 · 3 x 3.335 = 10.01 (half away from zero on the decimal) · 3 x 10.00 less 2.00 = 28.00 · JPY 3 x 33.5 = 101.
   * A blank, missing or non-number figure reads as 0, as the tax engine's line reader does; the discount is the line's own (the caller passes it).
   */
  function lineTotal(qty, price, discount, currency) {
    const round = ((root && root.CBMoney) || require('./money')).round;
    /** one figure as a number: blank, missing or not a number is 0 */
    const figure = (value) => (Number.isFinite(Number(value)) && String(value).trim() !== '' ? Number(value) : 0);
    return round(round(figure(qty) * figure(price), currency) - figure(discount), currency);
  }
  const EXPORTS = { lineTotal };
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBMoneyLineTotal = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
