/* ADOPTED from chitbridge-engines v1.113.0 · ledger-present · sha256 ab222ae8dfe37e12cb7279b25503ead424533ec9fab91f0fc7037d493930f891 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · ledger-present. Edited ONLY in chitbridge-engines/src/ledger-present.js; every platform adopts a released version of it. */
/*
 * src/ledger-present.js — where each balance-sheet account is presented, by the pack's form
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      which statement line and which side each balance-sheet account is PRESENTED on, as the pack's form asks: tax netted per head, an overdrawn bank as a liability, a clearing account (Suspense) on the side of its balance, customer and supplier advances apart from the trade control accounts. PRESENTATION ONLY: both sides move by the same amount. PURE: no I/O, no clock.
 * CALLED BY ledger.js balanceSheet (presented, handed the accounts-packs engine it already loaded; ledger.js keeps no copy of these rules). Moved out of ledger.js unchanged except the new clearingToSide_ (v1.111.2: file-size ceiling, one responsibility).
 * FLOW      the balance-sheet accounts + the pack's presentation ──▶ presented ──▶ the accounts re-sorted onto the lines and sides the form puts them on.
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note The presentation rules R4 / R8 / R9 and the clearing-account rule of ledger.js balanceSheet, moved out by responsibility. Pure.
  /**
   * v1.14.0 (R4, R8) — PRESENTATION ONLY, as the pack's statutory form asks (pack.presentation). The ledger lines are never changed; the
   * accounts the sheet is drawn from are re-sorted into the line the form puts them on, so both sides move by the same amount.
   *   R4  tax is netted per head (pack.presentation.taxNetting: an output ledger against its input ledger): a net DEBIT with the authority goes to the
   *       pack's creditLine; a net CREDIT stays one entry under its payableLine. Any other account of the pack's tax group (chart.kinds.tax) in debit moves
   *       to the creditLine the same way.
   *   R9  (v1.104.0) a cash or bank account in CREDIT is an overdraft: a liability on the pack's overdraft line (role bank_od), never a negative asset (no offsetting).
   *   R10 a card / UPI settlement (transit) account in CREDIT is not an overdraft: a liability "not yet matched to sales" on the other-current-liabilities line, flagged clearing: 'unmatched'.
   *   R8  a party in CREDIT on debtors (an over-payment, an advance) is an ADVANCE FROM A CUSTOMER — a liability; a party in DEBIT
   *       on creditors is an ADVANCE TO A SUPPLIER — an asset. Trade receivables / payables are the sums of the parties the right way round.
   */
  function presented_(pack, balance, list, packs) {
    var presentation = pack.presentation,
      added = [],
      drop = Object.create(null);
    var creditLine = presentation.creditLine,
      payableLine = presentation.payableLine,
      taxGroup = pack.chart.kinds.tax;
    var state = { pack: pack, balance: balance, packs: packs, presentation: presentation, added: added, drop: drop, creditLine: creditLine, payableLine: payableLine };
    presentation.taxNetting.forEach(function (item) {
      netTaxHead_(state, item);
    });
    list.forEach(function (item) {
      if (item.group === taxGroup && !drop[item.code] && item.nature === 'liability' && item.net_minor > 0) {
        drop[item.code] = 1;
        added.push(presentation.placed(variant_(item, { nature: 'asset' }), creditLine));
      }
    });
    overdrawnToLiability_(state, list);
    clearingToSide_(state, list);
    settleAdvances_(state, 'debtors', 'customer_advance', presentation.labels.advancesFromCustomers, true);
    settleAdvances_(state, 'creditors', 'supplier_advance', presentation.labels.advancesToSuppliers, false);
    return list
      .filter(function (item) {
        return !drop[item.code];
      })
      .concat(added);
  }
  /**
   * R9 (EL-MONEY F6, batch 1128): a cash or bank account in CREDIT is an OVERDRAFT — a liability, never a negative asset (the standards do not let an asset be offset against a liability; the pack's chart
   * already names its overdraft ledger, role bank_od, on a current-liability line). Each account of the pack's cash / bank groups with a net credit moves, as its own entry, to that line; the
   * rest of the account's group is untouched. A pack with no bank_od ledger keeps the old shape. Presentation only: both sides move by the same amount, so the sheet still balances.
   */
  function overdrawnToLiability_(state, list) {
    var kinds = state.pack.chart.kinds,
      overdraft = state.packs.accountOf(state.pack, 'bank_od'),
      transit = transitRoles_(state.pack),
      clearingLine = clearingLineOf_(state, overdraft);
    if (!overdraft && !clearingLine) return;
    list.forEach(function (item) {
      if (!creditCashOrBank_(state, item, kinds)) return;
      if (transit.indexOf(item.role) >= 0) {
        if (clearingLine) clearingUnmatched_(state, item, clearingLine);
        return;
      }
      if (!overdraft) return;
      state.drop[item.code] = 1;
      state.added.push(state.presentation.placed(variant_(item, { role: 'bank_od', nature: 'liability', code: item.code, name: item.name + ' (overdrawn)', term: overdraft.term || null /* VERIFY-TAX-01 row 33: the OVERDRAFT ledger's own term, not the cash account's */ }), state.presentation.lineOf(overdraft)));
    });
  }
  /** a cash or bank account of the pack, an asset in CREDIT, not yet moved */
  function creditCashOrBank_(state, item, kinds) {
    var cashOrBank = item.group && (item.group === kinds.bank || item.group === kinds.cash);
    return item.nature === 'asset' && !!cashOrBank && !state.drop[item.code] && item.net_minor < 0;
  }
  /**
   * The pack's TRANSIT (clearing) roles — ONE definition, read from the chart: the accounts a non-cash, non-bank payment mode lands in (card settlements, UPI collections, a wallet), CHART.paymentModes values
   * other than cash and bank. Money there has left the customer and not yet reached the bank; the api's cash position keeps the same set apart (lib/cash-roles TRANSIT_ROLES). No country is named here.
   */
  function transitRoles_(pack) {
    var modes = (pack.chart && pack.chart.paymentModes) || {},
      out = [];
    Object.keys(modes).forEach(function (mode) {
      if (modes[mode] !== 'cash' && modes[mode] !== 'bank' && out.indexOf(modes[mode]) < 0) out.push(modes[mode]);
    });
    return out;
  }
  /** the line a credit clearing balance is shown on: the pack's other-current-liabilities line (a clearing balance is no borrowing, so never under a line headed overdraft); a pack without it uses the overdraft ledger's line; none = the old shape */
  function clearingLineOf_(state, overdraft) {
    var lines = state.presentation.lines || {};
    return lines.other_current_liabilities ? 'other_current_liabilities' : overdraft ? state.presentation.lineOf(overdraft) : null;
  }
  /**
   * R10 (v1.113.x): a TRANSIT account (card or UPI settlements) in CREDIT is NOT an overdraft: it is money received that no sale is behind yet. It stays a liability (never a negative asset), under its own name and the words
   * "not yet matched to sales", flagged clearing: 'unmatched' so the books can say it on the trial balance and the To do. Presentation only: both sides move by the same amount.
   */
  function clearingUnmatched_(state, item, lineKey) {
    var line = (state.presentation.lines || {})[lineKey] || {};
    state.drop[item.code] = 1;
    state.added.push(state.presentation.placed(variant_(item, { nature: 'liability', name: item.name + ' - not yet matched to sales', clearing: 'unmatched', term: line.term || null }), lineKey));
  }
  /**
   * A CLEARING (two-sided) account sits on the side of its balance's SIGN: Suspense in debit is an ASSET (a sum waiting to be placed), in credit a liability — never a negative liability. The pack names
   * the account by its role (suspense) and a line for a debit balance (creditLine, the line a tax credit already uses); no country is named here. Presentation only: both sides move by the same amount.
   */
  function clearingToSide_(state, list) {
    var clearing = state.packs.accountOf(state.pack, 'suspense');
    if (!clearing) return;
    list.forEach(function (item) {
      if (item.code !== clearing.code || item.nature === 'asset' || state.drop[item.code] || !(item.net_minor > 0)) return;
      state.drop[item.code] = 1;
      state.added.push(state.presentation.placed(variant_(item, { nature: 'asset' }), state.creditLine));
    });
  }
  /** a copy of  with the fields of  laid on it — the ledger's own rows are never changed */
  function variant_(base, over) {
    return Object.assign({}, base, over);
  }
  /** one tax head's output ledger netted against its input ledger: a net debit goes to the credit line, a net credit stays under the payable line */
  function netTaxHead_(state, item) {
    var head = taxHeadOf_(state, item);
    if (!head) return;
    state.drop[head.outputAccount.code] = 1;
    if (head.inputAccount) state.drop[head.inputAccount.code] = 1;
    var netMinor = (head.outputBalance ? head.outputBalance.net_minor : 0) + (head.inputBalance ? head.inputBalance.net_minor : 0);
    if (netMinor > 0) state.added.push(taxCreditEntry_(state, item, head, netMinor));
    else if (netMinor < 0) state.added.push(taxPayableEntry_(state, item, head, netMinor));
  }
  /** a tax head's accounts and their balances, or null when the head is not in the chart or has no balance */
  function taxHeadOf_(state, item) {
    /* A2 (v1.58.0): a no-credit head names no input ledger (input: null) — its output alone is the payable, placed on the payable line */
    var outputAccount = state.packs.accountOf(state.pack, item.output),
      inputAccount = item.input === null ? null : state.packs.accountOf(state.pack, item.input);
    if (!outputAccount || (item.input !== null && !inputAccount)) return null;
    var outputBalance = state.balance.accounts[outputAccount.code],
      inputBalance = inputAccount ? state.balance.accounts[inputAccount.code] : null;
    if (!outputBalance && !inputBalance) return null;
    return { outputAccount: outputAccount, inputAccount: inputAccount, outputBalance: outputBalance, inputBalance: inputBalance };
  }
  /** the net-debit entry of a tax head, placed on the pack's credit line as an asset */
  function taxCreditEntry_(state, item, head, netMinor) {
    return state.presentation.placed(
      variant_(head.inputBalance || head.outputBalance, {
        code: (head.inputAccount || head.outputAccount).code,
        role: item.creditRole,
        name: item.creditName,
        nature: 'asset',
        net_minor: netMinor
      }),
      state.creditLine
    );
  }
  /** the net-credit entry of a tax head, placed on the pack's payable line as a liability */
  function taxPayableEntry_(state, item, head, netMinor) {
    return state.presentation.placed(
      variant_(head.outputBalance || head.inputBalance, {
        code: head.outputAccount.code,
        role: item.payableRole,
        name: item.payableName,
        nature: 'liability',
        net_minor: netMinor
      }),
      state.payableLine
    );
  }
  /** a control account (debtors / creditors) kept for the trade parties the right way round, with the wrong-way parties moved to an advance line */
  function settleAdvances_(state, controlRole, advanceRole, advanceName, debtorSide) {
    var control = state.packs.accountOf(state.pack, controlRole),
      advanceAccount = state.packs.accountOf(state.pack, advanceRole),
      controlBalance = control ? state.balance.accounts[control.code] : null;
    if (!control || !advanceAccount || !controlBalance) return;
    var split = splitAdvances_(state.balance.parties[control.code] || {}, debtorSide);
    var rest = controlBalance.net_minor - split.mine - split.count; /* lines with no party stay where they are (controls names them) */
    state.drop[control.code] = 1;
    state.added.push(variant_(controlBalance, { net_minor: split.mine + rest }));
    if (split.count)
      state.added.push(
        state.presentation.placed(
          variant_(controlBalance, {
            role: advanceRole,
            code: advanceAccount.code,
            name: advanceAccount.name || advanceName,
            nature: debtorSide ? 'liability' : 'asset',
            net_minor: split.count,
            parties: split.index
          }),
          state.presentation.lineOf(advanceAccount)
        )
      );
  }
  /** the parties of a control account split into the wrong-way ones (an advance: their sum and how many) and the rest (their sum, `mine`) */
  function splitAdvances_(parts, debtorSide) {
    var mine = 0,
      count = 0,
      index = 0;
    Object.keys(parts).forEach(function (item) {
      var partyNet = parts[item].net_minor;
      if (debtorSide ? partyNet < 0 : partyNet > 0) {
        count += partyNet;
        index++;
      } else mine += partyNet;
    });
    return { mine: mine, count: count, index: index };
  }

  var EXPORTS = { presented: presented_, transitRoles: transitRoles_ };
  /* ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBLedgerPresent. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBLedgerPresent = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
