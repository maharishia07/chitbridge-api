/* ADOPTED from chitbridge-engines v1.112.0 · posting-rcm-base · sha256 f20c7a0c68699540491485e3f676e22760ba0b5ab9abbd79f989ab5b663df3d1 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/posting-rcm-base.js — where the BASE of a reverse-charge purchase (and of its return) is booked, read from the pack's `rcmBase`; edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the one move of a reverse-charge bill's base: out of the bill's own base ledger (purchases, or purchase_returns on a return), per rate, onto the ledger the pack declares in `pack.rcmBase`
 *           (UAE: purchases_reverse_charge, the ledger VAT201 Box 3 reads); a pack declaring null keeps the base on the bill (India); a version that declares nothing (written before rcmBase, frozen) keeps it too, so its replay is cent-equal.
 * CALLED BY posting.js (rules.purchase_bill, rules.purchase_return); it hands in its own line builder, amount reader and refusal. Kept out of posting.js so that file stays under its size ratchet.
 * FLOW      lines + the event's rcm rows ──▶ per rate: the rows' taxable moved off the base line(s) of that rate ──▶ the same lines, the moved part on the pack's role (the entry still balances)
 * CARD      14-accounting/README
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note bizINAE-new-1 (30 Nov 2026). The tax of a reverse-charge purchase is posted by posting.js rcmLines_ / rcmBack_; this moves only its BASE. No country is named here. Pure.
  var NOT_BUILT = 'A reverse-charge purchase accepted as an asset or for use is not built for this country yet — no sourced rule says where its base goes. Post it as stock for resale, or ask your accountant to journal it.';
  /** the rows' taxable per rate, in minor units: { '5': 1000000 } — the rows key on rate and itc, the bill's lines on rate alone, so mixed-itc rows add up */
  function taxablePerRate(rows, currency, host) {
    var need = {};
    rows.forEach(function (item) {
      var minor = host.toMinor(item && item.taxable, currency),
        key = String(item && item.rate);
      if (minor) need[key] = (need[key] || 0) + minor;
    });
    return need;
  }
  /**
   * move(host, lines, rows, currency, ctx, place) → lines. place = { side: 'dr' | 'cr', from: the bill's base ledger (purchases | purchase_returns), base: the ledger this event's base landed on }.
   * No rows: the lines as they are. The pack's rcmBase null or undefined: unchanged. A role: per rate, the rows' taxable comes off the `from` lines of that rate and lands on the role;
   * a bill whose base is not `from` (accepted as an asset or for use) is refused; a rate whose lines hold less than the rows' taxable is refused.
   */
  function move(host, lines, rows, currency, ctx, place) {
    if (!Array.isArray(rows) || !rows.length) return lines;
    var pack = ctx && ctx.pack,
      role = pack ? pack.rcmBase : undefined;
    if (role == null) return lines; /* null: declared, the base stays on the bill (India). undefined: a pack version written before rcmBase — frozen, it replays as it always posted */
    if (place.base !== place.from) throw host.refuse(NOT_BUILT);
    var need = taxablePerRate(rows, currency, host),
      out = lines.map(function (item) {
        return Object.assign({}, item);
      }),
      other = place.side === 'dr' ? 'cr' : 'dr';
    Object.keys(need).forEach(function (key) {
      var left = need[key],
        moved = need[key];
      out.forEach(function (item) {
        if (!left || item.account !== place.from || String(item.rate) !== key || !item[place.side]) return;
        var take = Math.min(left, item[place.side]);
        item[place.side] -= take;
        left -= take;
      });
      if (left) throw host.refuse('A reverse-charge bill at rate ' + key + ' carries more reverse-charge value than its purchase lines at that rate — the base cannot be moved; check the bill.');
      var line = host.makeLine(role, place.side === 'dr' ? moved : 0, place.side === 'cr' ? moved : 0, key === 'undefined' ? {} : { rate: key });
      out.push(line);
    });
    return out.filter(function (item) {
      return item[place.side] || item[other];
    });
  }
  var EXPORTS = { move: move, taxablePerRate: taxablePerRate };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBPostingRcmBase (loaded before posting.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBPostingRcmBase = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
