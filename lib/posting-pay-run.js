/* ADOPTED from chitbridge-engines v1.139.0 · posting-pay-run · sha256 d291a59bf0ced52ead862bf8e92850aa51e5a4dfdc10eb1514f7510ae52b648f — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/posting-pay-run.js — the pay-run posting rule (BAS W1 / W2); edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the posting rule `pay_run`: ONE summary journal per pay run, dated on the pay day: Dr wages or salary (gross) · Dr superannuation (optional) · Cr PAYG withholding payable (withheld) · Cr super payable · Cr wages payable (the net; its payment settles it)
 * CALLED BY posting.js (rules.pay_run; it hands in its own line builder, amount reader, owner check, class check and refusal). Kept out of posting.js so that file does not grow past its size baseline.
 * HELPERS payrun.lines / .totals / .posting (P1, people): staff lines, the run totals (payroll.run.* figures), the journal; no tax maths. Each line is rounded on its own, so a staff run can differ by 1 minor unit from the same total sent as one employee-less line (half-minor inputs only)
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
  /** a person's refusal carries their name; the old employee-less entry has none, so its words stay as they were */
  function amountsOfRow(host, row, currency, personName) {
    try {
      return amountsOf(host, row, currency);
    } catch (err) {
      if (!personName) throw err;
      throw host.refuse(personName + ': ' + err.message);
    }
  }
  /** the pay items of one person in minor units; each is not negative and together they equal the gross (items of 0 are allowed) */
  function itemsOf(host, row, currency, gross, personName) {
    var items = (row.items || []).map(function (item) {
      var amount = host.toMinor(item.amount, currency, 'a pay item');
      if (amount < 0) throw host.refuse(personName + ': a pay item cannot be negative.');
      return { label: String(item.label || ''), amount: amount };
    });
    var sum = items.reduce(function (runningSum, item) {
      return runningSum + item.amount;
    }, 0);
    if (items.length && sum !== gross) throw host.refuse(personName + ': the pay items do not add up to the gross wages.');
    return items;
  }
  /** one validated line of a run in minor units { id, name, gross, items, withheld, super, net } */
  function lineOf(host, row, currency, personName) {
    var a = amountsOfRow(host, row, currency, personName);
    var items = personName ? itemsOf(host, row, currency, a.gross, personName) : [];
    return { id: row.id == null ? null : String(row.id), name: row.name || '', gross: a.gross, items: items, withheld: a.withheld, super: a.pension, net: a.gross - a.withheld };
  }
  /** the per-person lines of a run. No `employees` key = ONE employee-less line from the run's own gross, withheld and super (the old entry); an empty list, a person twice, or run-level amounts beside a staff list are refused */
  function payrunLines(host, e, currency) {
    if (e.employees === undefined) return [lineOf(host, e, currency, '')];
    if (!Array.isArray(e.employees) || !e.employees.length) throw host.refuse('A pay run needs at least one employee line.');
    if (e.gross !== undefined || e.withheld !== undefined || e.super !== undefined) throw host.refuse('A pay run with staff lines takes its totals from the lines: leave the run gross, tax withheld and super out.');
    var seen = {};
    return e.employees.map(function (row, i) {
      var personName = String(row.name || row.id || 'Employee ' + (i + 1)),
        key = String(row.id == null ? '' : row.id).trim().toLowerCase();
      if (key) {
        if (seen[key]) throw host.refuse(personName + ': this person is on the pay run twice.');
        seen[key] = true;
      }
      return lineOf(host, row, currency, personName);
    });
  }
  /** the run's totals in minor units { gross, withheld, pension, net, count }: the ONE reader of payroll.run.gross, .withheld, .super and .net, summed from the lines */
  function payrunTotals(host, e, currency) {
    var totals = { gross: 0, withheld: 0, pension: 0, net: 0, count: 0 };
    payrunLines(host, e, currency).forEach(function (l) {
      totals.gross += l.gross;
      totals.withheld += l.withheld;
      totals.pension += l.super;
      totals.net += l.net;
      totals.count++;
    });
    return totals;
  }
  /** the one summary journal of a run: the owner and pack checks first (as before), then the totals, then the same linesOf */
  function payrunPosting(host, e, currency, ctx) {
    var accountClass = bookableClass(host, e, ctx);
    return linesOf(host, accountClass, payrunTotals(host, e, currency));
  }
  /** the pay-run rule bound to the host's helpers: host = { makeLine, toMinor, owner, classOf, refuse } */
  function rules(host) {
    return {
      pay_run: function (e, currency, ctx) {
        return payrunPosting(host, e, currency, ctx);
      }
    };
  }

  var EXPORTS = { payrun: { lines: payrunLines, totals: payrunTotals, posting: payrunPosting }, rules: rules, amountsOf: amountsOf, linesOf: linesOf, bookableClass: bookableClass };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBPostingPayRun (loaded before posting.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBPostingPayRun = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
