/* ADOPTED from chitbridge-engines v1.169.0 · posting-pay-run · sha256 b1fd19b4f9b5da69a50f97e187dfaa5bd963959ea056d26e2cbb4a2e440dbd32 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/posting-pay-run.js — the pay-run posting rule (BAS W1 / W2); edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the posting rule `pay_run`: ONE summary journal per pay run, dated on the pay day: Dr wages or salary (gross) · Dr superannuation (optional) · Cr PAYG withholding payable (withheld) · Cr super payable · Cr deductions payable (post-tax amounts held back from staff, PAY-DED-1) · Cr wages payable (the take-home; its payment settles it)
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
      pension = host.toMinor(e.super, currency, 'the super'),
      deductions = e.deduction == null ? 0 : host.toMinor(e.deduction, currency, 'the deductions'); /* a row with no deduction is 0, whatever the host does with a missing amount */
    if (!(gross > 0)) throw host.refuse('A pay run needs the gross wages, more than nothing.');
    if (withheld < 0 || pension < 0) throw host.refuse('The tax withheld and the super cannot be negative.');
    if (deductions < 0) throw host.refuse('The deductions cannot be negative.');
    if (withheld > gross) throw host.refuse('The tax withheld cannot be more than the gross wages.');
    if (withheld + deductions > gross) throw host.refuse('The tax withheld and the deductions together cannot be more than the gross wages.');
    return { gross: gross, withheld: withheld, pension: pension, deductions: deductions };
  }
  /** the balanced lines of one pay run: Dr the class (gross) and super; Cr PAYG withholding payable, super payable, deductions payable and wages payable (the take-home: gross less withheld less deductions); a zero amount has no line */
  function linesOf(host, accountClass, amounts) {
    var deductions = amounts.deductions || 0,
      netToPay = amounts.gross - amounts.withheld - deductions,
      wanted = [
        [accountClass, amounts.gross, 0],
        ['superannuation', amounts.pension, 0],
        ['payg_withholding_payable', 0, amounts.withheld],
        ['super_payable', 0, amounts.pension],
        ['deductions_payable', 0, deductions],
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
  /** the post-tax deductions of one person in minor units, each named and not negative; when listed they equal the deduction total (PAY-DED-1) */
  function deductionItemsOf(host, row, currency, total, personName) {
    var list = row.deduction_items || [];
    if (!Array.isArray(list)) throw host.refuse(personName + ': the deduction items must be a list.');
    var items = list.map(function (item) {
      if (!item || typeof item !== 'object' || typeof item.label !== 'string') throw host.refuse(personName + ': each deduction needs a name and an amount.');
      var amount = host.toMinor(item.amount, currency, 'a deduction');
      if (amount < 0) throw host.refuse(personName + ': a deduction cannot be negative.');
      if (!String(item.label || '').trim()) throw host.refuse(personName + ': each deduction needs a name.');
      return { label: String(item.label).trim(), amount: amount };
    });
    var sum = items.reduce(function (runningSum, item) {
      return runningSum + item.amount;
    }, 0);
    if (items.length && sum !== total) throw host.refuse(personName + ': the deduction items do not add up to the deductions.');
    if (!items.length && row.deduction_items !== undefined && total !== 0) throw host.refuse(personName + ': the deductions have no items.');
    return items;
  }
  /** one validated line of a run in minor units { id, name, gross, items, withheld, super, deductions, deduction_items, net }; net is the take-home */
  function lineOf(host, row, currency, personName) {
    var a = amountsOfRow(host, row, currency, personName);
    var items = personName ? itemsOf(host, row, currency, a.gross, personName) : [];
    var deductionItems = personName ? deductionItemsOf(host, row, currency, a.deductions, personName) : [];
    return { id: row.id == null ? null : String(row.id), name: row.name || '', gross: a.gross, items: items, withheld: a.withheld, super: a.pension, deductions: a.deductions, deduction_items: deductionItems, net: a.gross - a.withheld - a.deductions };
  }
  /** the per-person lines of a run. No `employees` key = ONE employee-less line from the run's own gross, withheld and super (the old entry); an empty list, a person twice, or run-level amounts beside a staff list are refused */
  function payrunLines(host, e, currency) {
    if (e.employees === undefined) return [lineOf(host, e, currency, '')];
    if (!Array.isArray(e.employees) || !e.employees.length) throw host.refuse('A pay run needs at least one employee line.');
    if (e.gross !== undefined || e.withheld !== undefined || e.super !== undefined || e.deduction !== undefined) throw host.refuse('A pay run with staff lines takes its totals from the lines: leave the run gross, tax withheld, super and deductions out.');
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
    var totals = { gross: 0, withheld: 0, pension: 0, deductions: 0, net: 0, count: 0 };
    payrunLines(host, e, currency).forEach(function (l) {
      totals.gross += l.gross;
      totals.withheld += l.withheld;
      totals.pension += l.super;
      totals.deductions += l.deductions;
      totals.net += l.net;
      totals.count++;
    });
    return totals;
  }
  /** the one summary journal of a run: the owner and pack checks first (as before), then the totals, then the same linesOf */
  function payrunPosting(host, e, currency, ctx) {
    var accountClass = bookableClass(host, e, ctx),
      totals = payrunTotals(host, e, currency);
    if (totals.deductions > 0 && !(ctx && ctx.pack && ctx.P && ctx.P.accountOf(ctx.pack, 'deductions_payable'))) throw host.refuse('This country pack has no deductions payable ledger, so a pay run with deductions cannot be booked here.');
    return linesOf(host, accountClass, totals);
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
