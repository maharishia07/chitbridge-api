/* ADOPTED from chitbridge-engines v1.128.0 · posting-pay-run · sha256 5a62c9980d9ddb8326326da9ceb5ad4097bef10cf11b4b87c42327a384200a8f — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/posting-pay-run.js — the pay-run posting rule (BAS W1 / W2); edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the posting rule `pay_run`: ONE summary journal per pay run, dated on the pay day: Dr wages or salary (gross) · Dr superannuation (optional) · Cr PAYG withholding payable (withheld) · Cr super payable · Cr wages payable (the net; its payment settles it)
 * CALLED BY posting.js (rules.pay_run; it hands in its own line builder, amount reader, owner check, class check and refusal). Kept out of posting.js so that file does not grow past its size baseline.
 * FLOW      event {class, gross, withheld, super?} ──▶ lines; the pack decides whether it can be booked at all (it needs the PAYG withholding and wages payable ledgers), never a country id
 * CARD      14-accounting/README
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note REQ-BAS-WAGES-W1-W2 (docs PR 327). `gross` and `withheld` come from the shop's own payroll tool: nothing is calculated here. Pure.
  /** the class a pay run is booked to (wages or salary), after the owner check and the check that the pack has the ledgers a pay run needs; refused in words otherwise */
  function bookableClass(host, e, ctx) {
    host.owner(e);
    var accountClass = e.class || 'wages';
    if (accountClass !== 'wages' && accountClass !== 'salary') throw host.refuse('A pay run is booked to wages or salary.');
    var packHas = function (role) {
      return !!(ctx && ctx.pack && ctx.P && ctx.P.accountOf(ctx.pack, role));
    };
    if (!packHas('payg_withholding_payable') || !packHas('wages_payable')) throw host.refuse('This country pack has no PAYG withholding ledger, so a pay run cannot be booked here.');
    host.classOf(ctx, accountClass, 'expense');
    return accountClass;
  }
  /** the three amounts of a pay run in minor units { gross, withheld, pension }; refused when gross is nothing, an amount is negative, or the tax withheld is more than the gross */
  function amountsOf(host, e, currency) {
    var gross = host.toMinor(e.gross, currency, 'the gross wages'),
      withheld = host.toMinor(e.withheld, currency, 'the tax withheld'),
      pension = host.toMinor(e.super, currency, 'the super');
    if (!(gross > 0)) throw host.refuse('A pay run needs the gross wages, more than nothing.');
    if (withheld < 0 || pension < 0) throw host.refuse('The tax withheld and the super cannot be negative.');
    if (withheld > gross) throw host.refuse('The tax withheld cannot be more than the gross wages.');
    return { gross: gross, withheld: withheld, pension: pension };
  }
  /** the balanced lines of one pay run: Dr the class (gross) and super; Cr PAYG withholding payable, super payable and wages payable (the net); a zero amount has no line */
  function linesOf(host, accountClass, amounts) {
    var netToPay = amounts.gross - amounts.withheld,
      wanted = [
        [accountClass, amounts.gross, 0],
        ['superannuation', amounts.pension, 0],
        ['payg_withholding_payable', 0, amounts.withheld],
        ['super_payable', 0, amounts.pension],
        ['wages_payable', 0, netToPay]
      ];
    return wanted
      .filter(function (row) {
        return row[1] > 0 || row[2] > 0;
      })
      .map(function (row) {
        return host.makeLine(row[0], row[1], row[2]);
      });
  }
  /** the pay-run rule bound to the host's helpers: host = { makeLine, toMinor, owner, classOf, refuse } */
  function rules(host) {
    return {
      pay_run: function (e, currency, ctx) {
        var accountClass = bookableClass(host, e, ctx);
        return linesOf(host, accountClass, amountsOf(host, e, currency));
      }
    };
  }

  var EXPORTS = { rules: rules, amountsOf: amountsOf, linesOf: linesOf, bookableClass: bookableClass };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBPostingPayRun (loaded before posting.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBPostingPayRun = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
