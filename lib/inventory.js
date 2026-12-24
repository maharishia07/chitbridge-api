/**
 * ── lib/inventory.js · WHAT A MOVEMENT DOES TO A BALANCE ───────────────────────────────────────────────────────
 *
 * Athi, 2026-09-10: *"weighted average first, one location, till doesn't show stock in v1."* The design note is
 * `C:\dev\INVENTORY-LIFECYCLE.md`; this is the pure half of it — the arithmetic and the vocabulary, no database.
 *
 * ⭐⭐ PERPETUAL INVENTORY, WEIGHTED AVERAGE, per **Ind AS 2 / IAS 2**. Two things that standard settles and we do
 * not get to re-decide:
 *   · **LIFO is prohibited in India.** FIFO or weighted average, nothing else — which is why the method is a flag
 *     with two values rather than a free choice, and why it sits beside `country` rather than beside a preference.
 *   · **Refundable tax is not inventory cost.** GST claimable as ITC never enters `rate` here. Goods-in already
 *     records it separately and RCV-07 asserts it stays out of the landed cost; that turned out to be the
 *     accounting standard rather than merely good sense.
 *
 * ⚠️ NOTHING HERE TOUCHES A DATABASE, so the counter can run it offline and the server can run it again on the
 * same movement and land in the same place. `lib/stock-store.js` is the half that knows where a balance is kept.
 *
 * OWNS      apply · check · replay · signedQty · num (a blank is no number) · the reasons (what a movement does to a balance, the weighted average)
 * FLOW      movement → check → apply (qty, value, avg_cost) → replay of the stored log
 * CARD      13-inventory-stock-and-traceability/on-hand-and-movements
 * CALLED BY lib/stock-store.js, routes/till.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */
(function (root) {
  /**
   * THE ONE READER of "is a number here". A blank (null, undefined, '', spaces) is NO number, never 0: Number(null) and Number('') are 0.
   * A stored movement with no rate comes back from the log as null, a live one carries no rate at all; both must read as missing, or the
   * same return is valued at the average when posted and at 0 when replayed (circles-1224 stock r8, 24 Dec 2026; OPS-97).
   */
  function num(v) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  /**
   * OPS-80 · THE UNIT COST AN OUT LEAVES AT. The balance's average — except a SHORT (an out taken while the balance holds nothing, qty0 <= 0:
   * there is no average to use, the pool's is 0), which goes at the `rate` it names, the last known cost. A sale carries no rate and a
   * balance holding stock ignores it, so an ordinary sale is untouched.
   */
  function outRate(qty0, avg0, movement) {
    var named = qty0 <= 0 ? num(movement.rate) : null;
    return named !== null && named >= 0 ? named : avg0;
  }
  /** ⚠️ QUANTITY IS 3 DECIMALS, MONEY IS 2 — 0.125 kg is a real sale and rounding it to 0.13 is a wrong bill. */
  function roundQty(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
  }
  /* ⭐ money.round — THE one rounder (C:devSPEC-money-one-reader.md): CBMoney in a page, lib/money.js in node.
     ⚠️⚠️ NO COPY OF THE RULE HERE ANY MORE (2026-09-28, the loader step). This file carried the rule itself to stay
     Tier A with zero dependencies; that made it one of fourteen copies. It is TIER B now and money travels with it,
     exactly as convert.js does (tests/engine-manifest.js says so) — a module that needs money takes money. */
  var MONEY_ = null;
  function roundMoney_(n) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.round ? CBMoney : MONEY_ || (MONEY_ = require('./money'));
    return M.round(n);
  }

  function roundValue(n) {
    return roundMoney_(Number(n) || 0);
  }

  /** [REVIEWS3 GF-orders-stock-01 M5] two units that cannot be added: both named, written differently, and not one unit in the units table (kg / Kg / kgs are one: a rename, never a conversion) */
  function unitsClash(unit0, unit1) {
    return !!(unit0 && unit1 && String(unit0) !== String(unit1) && !require('./units').sameUnit(unit0, unit1));
  }

  /**
   * ── ⭐⭐⭐ WHY THE STOCK MOVED ─────────────────────────────────────────────────────────────────────────────────
   *
   * The single highest-value cheap thing in this whole subject. A quantity that left is not information; *why* it
   * left is. Without reason codes, shrinkage is invisible — the stock is simply wrong and nobody can say when it
   * started. With them, "₹8,400 written off as expired in July" is a number a shopkeeper can act on.
   *
   *   dir       'in' · 'out' · 'either' (a count can go both ways) · 'value' (money moves, quantity does not)
   *   rate      'required' — an inbound movement with no cost price cannot be valued, so it is refused
   *   shrink    true = this is LOSS. Separated because "what did we lose this month" is the question that pays
   *             for the feature, and it must not be answerable only by listing what a sale is not.
   */
  var REASONS = {
    opening: { dir: 'in', rate: 'required', says: 'opening stock' },
    purchase: { dir: 'in', rate: 'required', says: 'received from a supplier' },
    sale_return: { dir: 'in', says: 'a customer brought it back' },
    purchase_return: { dir: 'out', says: 'sent back to the supplier' },
    sale: { dir: 'out', says: 'sold' },
    damage: { dir: 'out', shrink: true, says: 'damaged' },
    expiry: { dir: 'out', shrink: true, says: 'past its date' },
    theft: { dir: 'out', shrink: true, says: 'missing' },
    sample: { dir: 'out', shrink: true, says: 'given away' },
    /* ⭐ A SUPPLY LEAVING TO BE USED (b217). Not a sale and NOT shrinkage — nothing went missing, the shop
       consumed it on purpose. Separating it is what turns a pile of sundry purchases into a spend figure a
       person can read: "₹2,300 of packaging used in July". Folded into shrinkage it would look like loss. */
    issued: { dir: 'out', says: 'used by the shop' },
    /* ⚠️ A COUNT NEVER OVERWRITES. It posts the DIFFERENCE, signed, so the history says a count happened and by
       how much it disagreed — an overwrite would erase the one fact worth keeping. */
    count_adjust: { dir: 'either', shrink: true, says: 'counted, and it disagreed' },
    /* Ind AS 2: lower of cost and net realisable value. Value falls, quantity does not move. */
    writedown: { dir: 'value', says: 'written down to what it will fetch' }
  };
  function reasons() {
    return Object.keys(REASONS);
  }
  function isShrink(reason) {
    return !!(REASONS[reason] && REASONS[reason].shrink);
  }

  /**
   * ⚠️ A MOVEMENT IS CHECKED BEFORE IT IS APPLIED, and a refusal says which rule it broke. An unchecked movement
   * in an append-only log is permanent, and the balance it corrupts is only found weeks later at a count.
   *
   * ⚠️⚠️ TWO CONVENTIONS, AND CONFUSING THEM WAS A REAL BUG (caught by tests/stock-cycle before it shipped).
   *
   *   INPUT   a caller gives a POSITIVE quantity and the REASON decides the direction. `sale, qty: 5` removes 5.
   *   STORED  the log holds the SIGNED quantity, because a ledger you have to consult a lookup table to add up
   *           is not a ledger. `sale, qty: -5`.
   *
   * `replay()` reads stored rows and fed them back through the input rules, which promptly refused every sale for
   * having a negative quantity — so a rebuild computed a balance from the receipts alone. It failed loudly here
   * only because the rebuild test compares against the running balance; with no such test it would have looked
   * like working code and reported confident, wrong numbers.
   *
   * ⭐ THE LESSON IS GENERAL: validate input AT THE DOOR, not on the way back out of the database. Re-running an
   * input convention against stored data is checking the wrong thing. `stored: true` says "this row was already
   * validated when it was posted — take its sign as the fact it is."
   */
  function check(movement, opts) {
    var move = movement || {};
    var stored = !!(opts && opts.stored);
    var reasonRule = REASONS[move.reason];
    if (!reasonRule) return { ok: false, why: move.reason ? 'no such reason: ' + move.reason : 'a movement must say why' };
    var quantity = num(move.qty);
    if (quantity === null) return { ok: false, why: 'quantity must be a number' };

    if (reasonRule.dir === 'value') {
      if (roundQty(quantity) !== 0) return { ok: false, why: 'a ' + move.reason + ' changes value, not quantity' };
      if (!(num(move.value_delta) < 0)) return { ok: false, why: 'a write-down must lower the value' };
      return { ok: true, why: null };
    }
    if (roundQty(quantity) === 0) return { ok: false, why: 'a movement of nothing records nothing' };
    /* ⚠️ THE SIGN IS DERIVED FROM THE REASON, NEVER TRUSTED FROM THE CALLER. A sale that arrived with a positive
       quantity would otherwise ADD stock, and it would look exactly like an ordinary row. */
    if (!stored && reasonRule.dir === 'in' && quantity < 0) return { ok: false, why: move.reason + ' brings stock in; use a reason that takes stock out instead' };
    if (!stored && reasonRule.dir === 'out' && quantity < 0) return { ok: false, why: move.reason + ' takes stock out; give the quantity as a positive number' };
    /**
     * ⚠️⚠️ `null >= 0` IS TRUE IN JAVASCRIPT. This was written as `!(num(m.rate) >= 0)`, and because a missing
     * rate returns null, that comparison said "yes, it has a rate" — so a purchase with no cost price sailed
     * through the one check that exists to stop it. Compare against null explicitly; never let a coercion decide
     * whether a value is present.
     */
    var rate = num(move.rate);
    if (reasonRule.rate === 'required' && (rate === null || rate < 0))
      return { ok: false, why: move.reason + ' needs a cost price — stock that comes in unvalued can never be valued later' };
    if (!move.item_id) return { ok: false, why: 'a movement must name a product' };
    return { ok: true, why: null };
  }

  /** the signed quantity a movement applies, worked out from the REASON so a caller cannot invert it */
  function signedQty(movement, opts) {
    var reasonRule = REASONS[movement && movement.reason];
    if (!reasonRule) return 0;
    var quantity = roundQty(num(movement.qty) || 0);
    if (reasonRule.dir === 'value') return 0;
    if (reasonRule.dir === 'either') return quantity; /* a count is signed by whoever counted */
    /* a stored row already carries its sign; deriving it again is harmless but saying so keeps the two
       conventions visible at the one place that converts between them */
    if (opts && opts.stored) return quantity;
    return reasonRule.dir === 'in' ? Math.abs(quantity) : -Math.abs(quantity);
  }

  /**
   * ── ⭐⭐ THE WEIGHTED AVERAGE ──────────────────────────────────────────────────────────────────────────────────
   *
   *   in   value += qty × rate ; qty += qty ; average = value ÷ qty
   *   out  value -= qty × average ; qty -= qty ; **average unchanged**
   *
   * That second line is the whole point of the method: issuing stock does not change what the remaining stock
   * cost. Only a receipt at a different price moves the average, which is why `rate` is required coming in and
   * meaningless going out.
   *
   * ⚠️⚠️ THREE EDGES, ALL OF WHICH HAPPEN IN A REAL SHOP:
   *  1. **Quantity reaches zero.** The average is then undefined — 0 ÷ 0. It KEEPS the last average rather than
   *     resetting to zero, because the next sale before the next delivery must still be valued at something, and
   *     "the last thing it cost" is the only honest answer available.
   *  2. **Quantity goes negative.** Allowed, on purpose (see the design note: an offline counter cannot know what
   *     is on the shelf, so it must never block a sale). Value goes negative with it and both correct themselves
   *     at the next receipt or count. Negative stock is a QUESTION, not corruption.
   *  3. **A receipt into negative stock.** The old value is negative, so a naive average comes out wrong or
   *     negative. When the balance was under water, the incoming rate simply BECOMES the average — there is no
   *     meaningful prior cost to blend with.
   */
  function apply(balance, movement, opts) {
    var current = balance || {};
    var qty0 = roundQty(num(current.qty) || 0),
      val0 = roundValue(num(current.value) || 0),
      avg0 = num(current.avg_cost) || 0;
    var ok = check(movement, opts);
    if (!ok.ok) return { ok: false, why: ok.why, qty: qty0, value: val0, avg_cost: avg0 };

    var reasonRule = REASONS[movement.reason];

    /**
     * ⚠️⚠️ ONE UNIT PER BALANCE, ENFORCED — added while wiring goods-in, where the real lines carry units.
     * A shop buys in cases and sells in pieces. Adding 5 to 60 because both are numbers is silently wrong
     * for ever, and no report would ever look odd enough to investigate.
     * ⭐ v1 REFUSES rather than converts, because a conversion needs a per-product factor and we do not have
     * one — and a wrong factor is worse than no factor. The refusal names BOTH units, so the person reading
     * it knows what to fix. The balance adopts the unit of its first movement and holds it thereafter.
     */
    var unit0 = current.unit || null,
      unit1 = movement.unit || null;
    if (unitsClash(unit0, unit1))
      return {
        ok: false,
        why: 'this stock is counted in ' + unit0 + ', and the movement is in ' + unit1 + ' — there is no conversion between them, so it cannot be added',
        qty: qty0,
        value: val0,
        avg_cost: avg0,
        unit: unit0
      };
    var unit = unit0 || unit1;

    if (reasonRule.dir === 'value') {
      var newValue = roundValue(val0 + (num(movement.value_delta) || 0));
      return { ok: true, why: null, qty: qty0, value: newValue, avg_cost: qty0 > 0 ? roundValue(newValue / qty0) : avg0, moved: 0, unit: unit };
    }

    var signedDelta = signedQty(movement, opts);
    var qty1 = roundQty(qty0 + signedDelta);
    var before = { qty: qty0, value: val0, avg_cost: avg0 };
    var worth = signedDelta > 0 ? valueIn(before, qty1, signedDelta, movement) : valueOut(before, qty1, signedDelta, movement);
    return { ok: true, why: null, qty: qty1, value: worth.value, avg_cost: worth.avg_cost, moved: signedDelta, unit: unit };
  }

  /**
   * WHAT THE BALANCE IS WORTH AFTER STOCK COMES IN → { value, avg_cost }. The receipt's own rate blends into the average.
   * THE COSTING RULE FOR A RETURN: weighted average (IAS 2 / Ind AS 2). An inbound with no rate is only reachable for reasons that do
   * not require one (a sale return); it comes back in at the balance's current average, which is what it left at unless a receipt at
   * another price came in between. A sale row keeps no unit cost, so there is no other figure on record.
   */
  function valueIn(before, qty1, signedDelta, movement) {
    var rate = num(movement.rate);
    if (rate === null) rate = before.avg_cost;
    /* edge 3 — nothing meaningful to blend with, so the incoming price IS the average from here.
       [REVIEWS3 GF-orders-stock-01 M6] the value comes from the true rate: 1000 at 0.333 is 333.00, not 1000 x 0.33 */
    if (before.qty <= 0) return { value: roundValue(qty1 * rate), avg_cost: roundValue(rate) };
    var value = roundValue(before.value + signedDelta * rate);
    return { value: value, avg_cost: qty1 > 0 ? roundValue(value / qty1) : before.avg_cost }; /* edge 1 */
  }

  /** WHAT THE BALANCE IS WORTH AFTER STOCK GOES OUT → { value, avg_cost }: out at the average, which does not move; OPS-80: a short goes at its own rate */
  function valueOut(before, qty1, signedDelta, movement) {
    var value = roundValue(before.value + signedDelta * outRate(before.qty, before.avg_cost, movement));
    return { value: qty1 === 0 ? 0 : value, avg_cost: before.avg_cost }; /* edge 1: no stock, no value, but the average is kept */
  }

  /**
   * ⭐⭐ REPLAY — the balance is a cache, and this is what makes that claim checkable.
   * If a stored balance and the replay of its own movements disagree, THE LOG WINS. A consolidated number nobody
   * can rebuild is a number nobody can defend, so this ships with the feature rather than after it.
   * ⚠️ ORDER IS BY TIMESTAMP, NEVER BY ARRIVAL. Quantity is commutative and would not care; VALUE is not — a
   * receipt that syncs late from an offline counter changes the average of issues that were already valued.
   */
  function replay(movements, from) {
    var running = from || { qty: 0, value: 0, avg_cost: 0 };
    var rows = (Array.isArray(movements) ? movements : []).slice().sort(function (first, second) {
      return String(first.at).localeCompare(String(second.at));
    });
    var applied = 0,
      refused = [];
    rows.forEach(function (item) {
      /* ⭐ stored:true — these rows came OUT of the log, so their sign is a fact, not a caller convention */
      var out = apply(running, item, { stored: true });
      if (!out.ok) {
        refused.push({ mv: item, why: out.why });
        return;
      }
      running = { qty: out.qty, value: out.value, avg_cost: out.avg_cost };
      applied++;
    });
    return { qty: running.qty, value: running.value, avg_cost: running.avg_cost, applied: applied, refused: refused };
  }

  /** ⚠️ two balances agree only if BOTH the quantity and the money agree — one without the other is half an answer */
  function agrees(a, current) {
    return roundQty(a && a.qty) === roundQty(current && current.qty) && roundValue(a && a.value) === roundValue(current && current.value);
  }

  /**
   * ⭐ WHAT A SHOPKEEPER READS. Not a bare figure: what is there, what it is worth, and — the part they act on —
   * how old the number is. A quantity with no timestamp is a claim the device may not be able to support.
   */
  function says(balance, ctx) {
    var formatMoney =
      ctx && typeof ctx.money === 'function'
        ? ctx.money
        : function (n) {
            return String(n);
          };
    var current = balance || {};
    var quantity = roundQty(num(current.qty) || 0);
    var unit = current.unit ? ' ' + current.unit : '';
    if (quantity < 0) return quantity + unit + ' — less than nothing, so the shelf and the record disagree. Count it.';
    if (quantity === 0) return 'none left';
    return quantity + unit + ' · worth ' + formatMoney(roundValue(num(current.value) || 0)) + (current.at ? ' · as at ' + String(current.at).slice(11, 16) : '');
  }

  var API = {
    REASONS: REASONS,
    reasons: reasons,
    isShrink: isShrink,
    check: check,
    signedQty: signedQty,
    apply: apply,
    replay: replay,
    num: num,
    agrees: agrees,
    says: says,
    q3: roundQty,
    m2: roundValue
  };
  root.CBInventory = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : this);
