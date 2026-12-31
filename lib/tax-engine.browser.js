/* ADOPTED BUNDLE from chitbridge-engines · pack-kit v1.136.0 + reg-in-bank v1.99.0 + reg-in-movein v1.110.0 + reg-in-filing v1.152.0 + reg-in v1.176.0 + reg-au-movein v1.98.0 + reg-au-adjust v1.110.15 + reg-au-v104 v1.128.0 + reg-au-v105 v1.128.0 + reg-au-v106 v1.150.0 + reg-au-v107 v1.128.0 + reg-au-v108 v1.136.0 + reg-au-v109 v1.143.0 + reg-au-v1010 v1.150.0 + reg-au-movein2 v1.151.0 + reg-au-v1011 v1.151.0 + reg-au-v1012 v1.153.0 + reg-au-v1013 v1.156.0 + reg-au-v1014 v1.157.0 + reg-au-v1015 v1.158.0 + reg-au-v1016 v1.161.0 + reg-au-v1017 v1.167.0 + reg-au-v1018 v1.169.0 + reg-au-v1019 v1.176.0 + reg-au-v1020 v1.176.0 + reg-au-v1022 v1.177.0 + reg-au v1.182.0 + reg-ae-law v1.116.0 + reg-ae v1.116.0 + reg-sg v1.110.0 + reg-my v1.110.0 + reg-us v1.110.0 + reg-jp v1.110.0 + regulation v1.136.0 + country v1.136.0 + tax-packs v1.111.4 + tax-slab-words v1.112.0 + tax-slab v1.112.0 + tax-export v1.99.0 + tax v1.111.4 — DO NOT EDIT HERE. Each part below is a release, unchanged. */
/* ADOPTED from chitbridge-engines v1.136.0 · pack-kit · sha256 d1fe18781e2f31894c1c7cb9d0a959c0c7f968a899870399ba9ccbd0e03756a8 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · pack-kit. Edited ONLY in chitbridge-engines/src/pack-kit.js; every platform adopts a released version of it.
 * CALLED BY src/reg-ae.js, src/reg-au.js, src/reg-jp.js, src/reg-my.js, src/reg-sg.js (+1 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */
/*
 * OWNS      the country helpers every pack calls: refuse · pad2 · ymd · lastDay · int · netOf · straightLine · lineExtras · inclusiveTaxMinor · moneyUnit (an amount in a pack sentence, grouped) · returnRow
 * CALLED BY src/reg-ae.js, src/reg-au.js, src/reg-jp.js, src/reg-my.js, src/reg-nz.js, src/reg-sg.js (a change here re-runs every country's golden)
 * FLOW      a pack's own rule (numbers in whole minor units) ──▶ a helper here ──▶ the same answer shape for every country
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note [BOOKS · COUNTRY HELPERS] what every country pack does the same way, written once (DESIGN-COUNTRY-ENGINE-SPLIT R1, v1.51.0).
  // @stage-note A pack is its own engine; it calls these. A change here re-runs every country's golden (tests/golden.test.js).
  /**
   * pack-kit.js — THE COUNTRY HELPERS (R1). Athi, 2026-10-16: "each country should have its own engine … if there are shared functionalities,
   * that has to be handled as a helper functions" and "if there is a change to the helper function, then every engine should be tested."
   *
   * Lifted VERBATIM from reg-in / reg-au / reg-ae; what differed between the copies (a unit word, a head name, a sentence) is now an argument.
   *   refuse(why)                              → an Error marked `refused` (the one way a pack says no)
   *   pad2(n) · ymd(y, m, d) · lastDay(y, m)   → calendar strings, UTC, no clock
   *   int(v, where, unit)                      → a ledger amount as a whole number of `unit` ('cents', 'fils'), else refused
   *   netOf(rows, role, side, unit)            → the net of the rows with a role, in whole minor units (JP, MY)
   *   straightLine(rows, ctx)                  → straight-line depreciation for one asset class, refuses an asset with no cost or value (JP, MY)
   *   lineExtras(r, g, pack)                   → { group_name, line, line_label, statement } from pack.presentation.lines (IFRS-worded packs)
   *   inclusiveTaxMinor(gross, rate)          → the tax inside a tax-inclusive total, rounded once, half away from zero (NZ box totals)
   *   singleHeadSetOff(o, minor, { head, negative, leftover }) → { utilised, payable, carried, [leftover] } for a ONE-head tax (GST AU, VAT AE)
   *   noCreditSetOff(o, minor, { head, negative }) → { utilised: [], payable, carried } for a SINGLE-STAGE tax with NO input credit (SST, US sales tax): the whole output is payable
   *   moneyUnit(minor, unit, decimals?)        → an amount in a sentence as the pack writes it, grouped: moneyUnit(13043546052, 'NZ$') = 'NZ$130,435,460.52'; a negative reads '-NZ$1,234.50' (W-86)
   *   returnRow(code, label, amount, tax, roles, note)  → one box of a return in the shape gst-returns.returnFor hands a screen (R2)
   *
   * ── ZERO DEPENDENCIES · NO CLOCK · NO STORAGE ──────────────────────────────────────────────────────────────
   */
  function refuse(why) {
    var e = new Error(why);
    e.refused = true;
    return e;
  }
  function pad2(n) {
    return String(n).padStart(2, '0');
  }
  function ymd(y, m, d) {
    return y + '-' + pad2(m) + '-' + pad2(d);
  }
  function lastDay(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  function int(v, where, unit) {
    /* VERIFY-TAX-01 row 25: a blank string is no amount (Number('') is 0); an absent amount (null / undefined) is still 0, a ledger row may carry one side only */
    if (typeof v === 'string' && v.trim() === '') throw refuse('A ledger amount is a whole number of ' + unit + ' — ' + where + ' is blank.');
    var n = v == null ? 0 : Number(v);
    if (!Number.isInteger(n)) throw refuse('A ledger amount is a whole number of ' + unit + ' — ' + where + ' is not.');
    return n;
  }
  /** the current / non-current `term` of a ledger: its own, else its group's, else its statement line's, else null (unclassified — never guessed) */
  function termOf(r, g, line) {
    return r.term || g.term || (line && line.term) || null;
  }
  function lineExtras(r, g, pack) {
    const p = pack,
      key = r.line || g.line;
    const line = p.presentation && p.presentation.lines && Object.prototype.hasOwnProperty.call(p.presentation.lines, key) ? p.presentation.lines[key] : null;
    return { group_name: g.name, line: key, line_label: line ? line.label : null, statement: line ? line.st : null, term: termOf(r, g, line) };
  }
  /** netOf(rows, role, side, unit) → the whole-minor-unit total of the rows with this role: credit less debit for side 'cr', debit less credit for 'dr' (moved from reg-jp / reg-my, VERIFY-TAX-01 row 24) */
  function netOf(rows, role, side, unit) {
    return (rows || [])
      .filter(function (item) {
        return item.role === role;
      })
      .reduce(function (total, item) {
        var d = int(item.dr_minor, role, unit),
          c = int(item.cr_minor, role, unit);
        return total + (side === 'cr' ? c - d : d - c);
      }, 0);
  }
  /**
   * straightLine(rows, ctx) → { total, rate, per } for ONE asset class: cost (or opening value) over the life, pro rata by days, never below nil.
   * An asset with neither cost nor opening value (null OR absent) is refused, never NaN (VERIFY-TAX-01 row 24; moved from reg-jp / reg-my).
   */
  function straightLine(rows, ctx) {
    var c = rows[0].c,
      diy = ctx.diy,
      rate = Math.round(10000 / c.life) / 100;
    var entries = rows.map(function (item) {
      if (item.cost == null && item.wdv == null) throw refuse('Depreciation needs the cost or the opening value of asset ' + item.id + '.');
      var open = item.wdv != null ? item.wdv : item.cost,
        cost = item.cost != null ? item.cost : open;
      var ch = Math.min((cost * item.days) / diy / c.life, Math.max(0, open));
      return Math.round(Number(ch.toPrecision(15)));
    });
    return {
      total: entries.reduce(function (total, item) {
        return total + item;
      }, 0),
      rate: rate,
      per: entries
    };
  }
  /** a return's box as one row: { code, label, amount_minor, tax_minor, roles, note } — moved from gst-returns.row_ (R2); a BAS label has one figure, a VAT201 box two */
  function returnRow(code, label, amount, tax, roles, note) {
    return {
      code: String(code),
      label: label,
      amount_minor: amount == null ? null : amount,
      tax_minor: tax == null ? null : tax,
      roles: roles || [],
      note: note || null
    };
  }
  /**
   * inclusiveTaxMinor(grossMinor, rate) → the tax inside a TAX-INCLUSIVE whole number of minor units, rounded ONCE half away from zero, in integers: round(gross x rate / (100 + rate)).
   * It is the form's rule for a BOX TOTAL (NZ GST101A Boxes 8 and 12: x 3 / 23 = x 15 / 115), where tax.determine rounds per line: the two can differ by a few cents on many small bills.
   */
  function moneyUnit(minor, unit, decimals) {
    var places = decimals == null ? 2 : decimals,
      whole = Math.abs(Number(minor)) / Math.pow(10, places);
    return (Number(minor) < 0 ? '-' : '') + unit + whole.toLocaleString('en', { minimumFractionDigits: places, maximumFractionDigits: places });
  }
  function inclusiveTaxMinor(grossMinor, rate) {
    var g = Number(grossMinor), r = Number(rate);
    if (!Number.isInteger(g)) throw refuse('A tax-inclusive amount is a whole number of minor units.');
    if (!(r >= 0)) throw refuse('A tax rate is a number of percent, not below nil.');
    var den = 100 + r, neg = g < 0, a = Math.abs(g), q = Math.floor((2 * a * r + den) / (2 * den));
    return neg ? -q : q;
  }
  function singleHeadSetOff(o, minor, w) {
    var h = w.head,
      out = minor((o.output || {})[h]),
      inp = minor((o.input || {})[h]);
    if (out < 0 || inp < 0) throw refuse(w.negative);
    var a = Math.min(inp, out),
      used = a > 0 ? [{ from: h, against: h, amount: a }] : [];
    var r = { utilised: used, payable: {}, carried: {} };
    r.payable[h] = out - a;
    r.carried[h] = inp - a;
    if (w.leftover) r[w.leftover] = inp - a; /* a pack that names no leftover key gets none (it wrote the key "undefined") */
    return r;
  }

  function noCreditSetOff(o, minor, w) {
    var h = w.head,
      out = minor((o.output || {})[h]),
      inp = minor((o.input || {})[h]);
    if (out < 0 || inp < 0) throw refuse(w.negative);
    var r = { utilised: [], payable: {}, carried: {} };
    r.payable[h] = out;
    r.carried[h] = 0;
    return r;
  }

  /**
   * ⭐ ACC-290 part A — the `unknown` supply-kind row of a pack's return map (read-only; posting and the boxes never change). A sale at 0% that names no
   * supply kind lands on the plain sales ledger, so the boxes of the kinds that need a named kind (BAS G3, VAT201 boxes 4 and 5 …) cannot count it. The row says so
   * in one shape for every pack: `role` is the ledger the unnamed sale is on, `kinds` the kinds the owner picks from, `ask` the question, `why` the sentence.
   * Never defaults 0% to a free kind (DECISIONS.md:1497): the supply stays unknown until the owner answers.
   */
  function unknownKind(o) {
    return Object.freeze({
      id: 'unknown',
      name: o.name,
      role: o.role || 'sales',
      kinds: Object.freeze(o.kinds.slice()),
      boxes: Object.freeze((o.boxes || []).slice()),
      ask: o.ask,
      why: o.why,
      cite: o.cite
    });
  }

  /**
   * methodLaw(prev, decl) → the depreciation member of a NEW pack version that declares who chooses the method (REQ-DEPRECIATION-METHOD, v1.112.0). A released pack version never changes, so the
   * declaration is a new version built on the earlier one: `prev` is the earlier depreciation member (its compute stays the ONE arithmetic). decl { base: fields added to every entity basis that
   * lists `methods` (owner_must_choose, source, source_status, from), aliases: { legacyWord: packMethod } read ONLY for a shop's preselect, fixed: { className: { method, source } } a class the law
   * gives ONE method }. The returned compute refuses a missing method, a method the basis does not list and a class that does not allow it: it never defaults and never switches a method.
   */
  function methodLaw(prev, decl) {
    var bases = {};
    Object.keys(prev.entityBases).forEach(function (name) {
      var one = prev.entityBases[name];
      bases[name] = one.methods ? Object.assign({}, one, decl.base) : one;
    });
    var classes = prev.assetClasses.map(function (one) {
      var fixed = decl.fixed && decl.fixed[one.class];
      return fixed ? Object.assign({}, one, { fixed_method: fixed.method, fixed_source: fixed.source }) : one;
    });
    function compute(list, base, ctx) {
      var method = ctx && ctx.method;
      if (base.methods) {
        if (!method) throw refuse('Depreciation needs its method — ' + base.methods.join(' or ') + '.');
        if (base.methods.indexOf(method) < 0) throw refuse('"' + String(method).slice(0, 40) + '" is not a depreciation method here — ' + base.methods.join(' or ') + '.');
      }
      var one = list[0].c;
      if (method && one.methods && one.methods.indexOf(method) < 0) throw refuse('The ' + one.class + ' class allows only ' + one.methods.join(' or ') + ', not ' + method + '.');
      return prev.compute(list, base, ctx);
    }
    return Object.assign({}, prev, { assetClasses: classes, entityBases: bases, methodAliases: decl.aliases || {}, compute: compute });
  }

  /** methodVersion(pack, version, decl) → the NEXT version of a pack: the same pack with the depreciation member of methodLaw (and the two top-level tables that mirror it), the earlier versions kept in `previous` */
  function methodVersion(pack, version, decl) {
    var law = methodLaw(pack.depreciation, decl);
    return Object.assign({}, pack, { version: version, depreciation: law, asset_classes: law.assetClasses, entity_bases: law.entityBases, previous: Object.freeze((pack.previous || []).concat([pack])) });
  }

  const EXPORTS = {
    methodVersion: methodVersion,
    methodLaw: methodLaw,
    noCreditSetOff: noCreditSetOff,
    refuse: refuse,
    pad2: pad2,
    ymd: ymd,
    lastDay: lastDay,
    int: int,
    netOf: netOf,
    straightLine: straightLine,
    lineExtras: lineExtras,
    termOf: termOf,
    singleHeadSetOff: singleHeadSetOff,
    inclusiveTaxMinor: inclusiveTaxMinor,
    moneyUnit: moneyUnit,
    returnRow: returnRow,
    unknownKind: unknownKind
  };

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBPackKit (loaded before any pack). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBPackKit = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.99.0 · reg-in-bank · sha256 c388d77f0d28f176c01d42168aca2678213e32d6770873e61b61b0bd91f7f8f8 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-in-bank. Edited ONLY in chitbridge-engines/src/reg-in-bank.js; every platform adopts a released version of it. */
/*
 * OWNS      India's bank-statement data for the regulation pack: the amount prefixes, the minor unit, the header cells each bank prints (presets, verify:true until checked against a real file) and the whole words a narration uses. DATA only; no code path.
 * CALLED BY reg-in.js (pack.bank: read by bank-recon.js parse, match and suggest). Moved out of reg-in.js unchanged (v1.98.0 file-size ceiling).
 * FLOW      reg-in.js requires this file ──▶ BANK ──▶ pack.bank
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note India's bank presets and keywords, moved out of reg-in.js with no change of data.
  /* ⭐ BANK STATEMENTS (b7) — India's banks: the header cells each prints (PRESETS, verify:true until checked against a real file) and the whole words a narration uses (RULES), moved verbatim from bank-recon. */
  const BANK_PRESETS = {
    sbi: {
      bank: 'State Bank of India',
      verify: true,
      note: 'Txn Date · Value Date · Description · Ref No./Cheque No. · Debit · Credit · Balance',
      map: {
        date: ['Txn Date'],
        value_date: ['Value Date'],
        narration: ['Description'],
        ref: ['Ref No./Cheque No.', 'Ref No'],
        debit: ['Debit'],
        credit: ['Credit'],
        balance: ['Balance']
      }
    },
    hdfc: {
      bank: 'HDFC Bank',
      verify: true,
      note: 'Date · Narration · Chq./Ref.No. · Value Dt · Withdrawal Amt. · Deposit Amt. · Closing Balance',
      map: {
        date: ['Date'],
        narration: ['Narration'],
        ref: ['Chq./Ref.No.', 'Chq/Ref No'],
        value_date: ['Value Dt'],
        debit: ['Withdrawal Amt.'],
        credit: ['Deposit Amt.'],
        balance: ['Closing Balance']
      }
    },
    icici: {
      bank: 'ICICI Bank',
      verify: true,
      note: 'S No. · Value Date · Transaction Date · Cheque Number · Transaction Remarks · Withdrawal Amount (INR ) · Deposit Amount (INR ) · Balance (INR )',
      map: {
        date: ['Transaction Date'],
        value_date: ['Value Date'],
        cheque_no: ['Cheque Number'],
        narration: ['Transaction Remarks'],
        debit: ['Withdrawal Amount (INR )'],
        credit: ['Deposit Amount (INR )'],
        balance: ['Balance (INR )']
      }
    },
    axis: {
      bank: 'Axis Bank',
      verify: true,
      note: 'SRL NO · Tran Date · CHQNO · PARTICULARS · DR · CR · BAL · SOL',
      map: { date: ['Tran Date'], cheque_no: ['CHQNO'], narration: ['PARTICULARS'], debit: ['DR'], credit: ['CR'], balance: ['BAL'] }
    },
    kotak: {
      bank: 'Kotak Mahindra Bank',
      verify: true,
      note: 'Sl. No. · Transaction Date · Value Date · Description · Chq / Ref No. · Debit · Credit · Dr / Cr · Balance (balance carries a Dr / Cr marker)',
      map: {
        date: ['Transaction Date'],
        value_date: ['Value Date'],
        narration: ['Description'],
        ref: ['Chq / Ref No.', 'Chq/Ref No'],
        debit: ['Debit'],
        credit: ['Credit'],
        balance: ['Balance']
      }
    }
  };
  const BANK_KEYWORDS = {
    default: {
      charges: [
        'CHRG',
        'CHRGS',
        'CHARGES',
        'CHARGE',
        'CHG',
        'CHGS',
        'SMS CHG',
        'GST ON CHG',
        'GST ON CHARGES',
        'SERVICE CHARGE',
        'AMC',
        'ANNUAL FEE',
        'DEBIT CARD FEE',
        'MIN BAL',
        'MAINTENANCE CHARGES'
      ],
      interest: ['INT', 'INTEREST', 'INTEREST CR', 'INT CR', 'INT.PD', 'INT PD', 'CREDIT INTEREST', 'SB INT', 'INT PAID'],
      atm: ['ATM', 'ATM WDL', 'CASH WDL', 'CASH WITHDRAWAL', 'NFS', 'ATM CASH', 'SELF WITHDRAWAL'],
      cash_deposit: ['CASH DEPOSIT', 'CASH DEP', 'CDM', 'BY CASH'],
      cheque_return: ['RTN', 'RETURN', 'RETURNED', 'CHQ RET', 'CHQ RTN', 'CHEQUE RETURN', 'INWARD RETURN', 'I/W RETURN', 'BOUNCE', 'DISHONOUR', 'DISHONOURED'],
      transfer: ['UPI', 'NEFT', 'IMPS', 'RTGS']
    },
    sbi: { charges: ['SMS ALERT CHARGES', 'ATM AMC'], interest: ['CREDIT INTEREST'] },
    hdfc: { charges: ['CHQ BOOK ISSUE', 'FUNDS TRANSFER CHARGES'], interest: ['INT.PD'] },
    icici: { charges: ['GST-', 'SMS CHARGES'], interest: ['INT.PD'] },
    axis: { charges: ['SERVICE CHRG'], interest: ['INT.PD'] },
    kotak: { charges: ['CHG'], interest: ['INTEREST CREDITED'] }
  };
  const BANK = { amountPrefixes: ['₹', 'rs.', 'rs', 'inr'], minorUnit: 'paise', presets: BANK_PRESETS, keywords: BANK_KEYWORDS };

  var EXPORTS = BANK;
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegINBank (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegINBank = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.0 · reg-in-movein · sha256 9152fdb8e3248df22e0eb57392ed488b3d025df5cd26e9e5a59574603dbc65a6 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-in-movein. Edited ONLY in chitbridge-engines/src/reg-in-movein.js; every platform adopts a released version of it. */
/*
 * OWNS      India's move-in map for the regulation pack, TAX CODES ONLY: which of a Tally or Zoho tax name is which GST rate (0 · 5 · 12 · 18 · 28) or which supply kind (exempt · nil-rated · non-GST). DATA and small readers; guesses nothing.
 * CALLED BY reg-in.js (pack.moveIn: read by the api's move-in importer, lib/move-in, through the same readers the Australian map has: supplyKindFor · groupFor · roleFor)
 * FLOW      reg-in.js requires this file ──▶ moveIn(TAX_IN.supplyKinds) ──▶ pack.moveIn
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AL-F-02 (walk AL, 21 Nov 2026): India's Tally / Zoho tax-code map for the move-in registry, tax codes only; the chart's account groups are not mapped yet (groupFor and roleFor answer null: the row is skipped and said, never guessed).
  /**
   * ⭐ MOVE IN FROM TALLY / ZOHO BOOKS (AL-F-02) — THE TAX-CODE TABLE, AS DATA. A GST rate here is a RATE, not a supply kind (India's rate comes from the HSN slab), so a rate code answers a row
   * { id: 'gst18', name: 'GST', rate: 18 } and the three lines with no GST answer the pack's own supply kind (nil · exempt · non_gst, handed in). A code this table does not know answers undefined
   * (the person picks; the importer HOLDS the item, never 0%). A half-rate head (CGST 9% on its own) is NOT mapped: it is one head of a rate, not the rate.
   * ⚠️ The code NAMES a Tally or Zoho export writes (GST 18% · GST@18% · IGST18 · Exempt · Nil Rated · Non-GST Supply) are matched case-, space- and punctuation-insensitively from the shape of the name;
   *    they are NOT yet checked against a real Tally or Zoho export (a file from the first auditor client settles that): the table has no source URL, and none is claimed.
   *   supplyKindFor(source, code) → { id, name, rate } · the pack's supply kind · or undefined when the code is not one this table knows
   *   groupFor / roleFor           → null (the chart is not mapped for India yet)
   */
  var RATES = [0, 5, 12, 18, 28];
  var KIND_BY_NAME = {
    EXEMPT: 'exempt',
    EXEMPTED: 'exempt',
    EXEMPTSUPPLY: 'exempt',
    NIL: 'nil',
    NILRATED: 'nil',
    NILRATEDSUPPLY: 'nil',
    NONGST: 'non_gst',
    NONGSTSUPPLY: 'non_gst'
  };
  var SOURCES = ['tally', 'zoho'];
  /** "GST @ 18 %" · "IGST18" · "Non-GST Supply" → letters and digits only, upper case */
  function key_(s) {
    return String(s == null ? '' : s)
      .toUpperCase()
      .replace(/[^A-Z0-9.]+/g, '');
  }
  function supplyKindFor(source, code, supplyKinds) {
    if (SOURCES.indexOf(String(source == null ? '' : source).trim().toLowerCase()) < 0) return undefined;
    var k = key_(code);
    if (Object.prototype.hasOwnProperty.call(KIND_BY_NAME, k)) return supplyKinds[KIND_BY_NAME[k]];
    var m = /^(?:I?GST)?(\d+(?:\.\d+)?)$/.exec(k);
    var rate = m ? Number(m[1]) : NaN;
    return RATES.indexOf(rate) >= 0 ? { id: 'gst' + rate, name: 'GST', rate: rate } : undefined;
  }
  /** the move-in map as the pack carries it (`moveIn`): the readers, with the pack's supply kinds the three no-GST names resolve to */
  function moveIn(supplyKinds) {
    return {
      sources: SOURCES.slice(),
      groupFor: function () {
        return null;
      },
      roleFor: function () {
        return null;
      },
      supplyKindFor: function (source, code) {
        return supplyKindFor(source, code, supplyKinds);
      },
      cite: 'none yet: the code names are the shape of a Tally / Zoho export, to be confirmed against a real file'
    };
  }
  var EXPORTS = { moveIn: moveIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegINMoveIn (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegINMoveIn = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.152.0 · reg-in-filing · sha256 2b151906b44ff62a22b9efa8e47a644782cd73ad1afe24ad3fb7a5f94a55f288 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-in-filing.js — India's GST filing-period choices and the quarterly turnover limit as a dated row (pack 1.1.4)
 * Edited ONLY in chitbridge-engines/src/reg-in-filing.js; every platform adopts a released version of it.
 * OWNER     cb-accounting
 * OWNS      India's GST filing-period facts for the regulation pack (IN 1.1.4, 14 Dec 2026): the CHOICE the owner is asked (monthly or quarterly), the kinds of shop it is not asked of (composition), and the quarterly turnover limit as a DATED ROW. Data only.
 * CALLED BY reg-in.js (pack 1.1.4: `returns.periodChoices` · `returns.periodNotAskedFor` · `returns.periodLimits`); the api's lib/country-asks.js periodAsk reads `returns.periodChoices` (the same key AU, NZ and AE use: no second reader); tax-packs.rowAsOf reads the limit rows (the ONE dated-row reader).
 * FLOW      reg-in.js requires this file ──▶ next(PACK 1.1.3) ──▶ the 1.1.4 members; 1.1.3 stays as written in `previous`.
 * RISK      tax: the question a shop is asked and the limit it is told. No figure of any period moves.
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note IN-new-5 / DATED-RULES-REQUIREMENT-2026-12-14: the filing period is ASKED, never assumed; the limit is a dated parameter with its source, not code.
  /**
   * MONTHLY is the legal default (CGST Act s.39(1): a return "for every calendar month"); QUARTERLY is the choice of a registered person with aggregate turnover up to Rs 5 crore in the PRECEDING financial year who has opted
   * (s.39(1) proviso; Rule 61A, Notification 82/2020-CT; Notification 84/2020-CT, from 1 Jan 2021). The pack asks; it never fills monthly in for a shop that did not answer (`periodDefault.asked`).
   * A COMPOSITION taxpayer is apart from this choice (a yearly return, GSTR-4: CGST Act s.39(2); a quarterly statement, CMP-08: Rule 62(1)), so `periodNotAskedFor` names it: the reader that knows the shop's registration kind skips the question for these kinds.
   * NOT stated here: the opt-in / opt-out windows (Rule 61A(1): Apr-Jun 1 Feb to 30 Apr; Jul-Sep 1 May to 31 Jul; Oct-Dec 1 Aug to 31 Oct; Jan-Mar 1 Nov to 31 Jan) and the rule that a change holds from a QUARTER's first month: nothing reads them now; they belong to IN-PERIOD-1 (the choice gets a valid-from month at a quarter start).
   * The limit INFORMS (level 'warn'): the pack holds no PAN-wide turnover, so nothing is refused by it. verified_on is EMPTY: the row needs a person's check of the official text (the Rules were read as on 1 Jan 2022; a later change to rules 59, 61, 61A or the limit is neither confirmed nor ruled out; Notification 05/2026-CT of 26 Oct 2026 was read and does not touch them).
   * No `id`, no `periods`, no `short` here on purpose: country.returnInfo, gst-returns.periodsFor / returnFor and the api's tax close all read `returns.id` / `returns.periods`, so India still builds no return from the books, as before. `frequencies` is listed because the choices use it (tests/period-choices.test.js); country.returnInfo and filingOf_ read it only behind `returns.id`, so they still answer null for India.
   */
  var SOURCE = Object.freeze({
    title: 'CGST Notification 84/2020-Central Tax (10 Nov 2020): quarterly return for a registered person with aggregate turnover up to five crore rupees in the preceding financial year who has opted; Rule 61A (Notification 82/2020-CT)',
    url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-84-central-tax-english-2020.pdf',
    notification: '84/2020-Central Tax',
    date: '2020-11-10',
    primary: true
  });
  var RETURNS = Object.freeze({
    frequencies: Object.freeze(['monthly', 'quarterly']) /* the frequencies the choices below use (W-43: a pack that states periodChoices lists them); read only behind `returns.id`, which India does not have */,
    periodChoices: Object.freeze([
      Object.freeze({ value: 'monthly', label: 'Every month', frequency: 'monthly' }),
      Object.freeze({ value: 'quarterly', label: 'Every three months (quarterly)', frequency: 'quarterly' })
    ]),
    periodDefault: Object.freeze({ value: 'monthly', cite: 'CGST Act s.39(1): a return for every calendar month', asked: true }),
    periodNotAskedFor: Object.freeze(['composition']),
    periodLimits: Object.freeze([
      Object.freeze({
        key: 'in.filing.quarterly_turnover',
        from: '2021-01-01',
        to: null,
        value: 5000000000,
        unit: 'minor',
        currency: 'INR',
        compare: 'at_or_below',
        basis: 'turnover_preceding_year',
        basis_words: 'aggregate turnover of the PRECEDING financial year, all India, for all registrations on the same PAN; reverse-charge inward supplies and taxes are left out (CGST Act s.2(6))',
        applies_to: Object.freeze({ registration: 'regular', choice: 'quarterly' }),
        level: 'warn',
        cite: 'Rs 5 crore in the preceding financial year; above it the person files monthly from the first month of the next quarter (Notification 84/2020-CT para 2; Rule 61A(2))',
        source: SOURCE,
        verified_on: ''
      })
    ])
  });
  /** next(base) → the members pack 1.1.4 adds to the pack `base` (1.1.3): the version, the returns and `previous` with `base` kept as written */
  function next(base) {
    return { version: '1.1.4', returns: RETURNS, previous: Object.freeze((base.previous || []).concat([base])) };
  }
  var EXPORTS = { next: next, RETURNS: RETURNS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegINFiling (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegINFiling = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.176.0 · reg-in · sha256 ebc965a159dd42a3696181a0f7b815749d6ee804ce44fffec2f4e957d93e87ff — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-in. Edited ONLY in chitbridge-engines/src/reg-in.js; every platform adopts a released version of it. */
/*
 * OWNS      the India regulation pack: its chart, Schedule III lines, depreciation, GST tax pack (rates, dated rate menu, dated price bands, dated late fee, return calendar), e-invoice and records rules, as data.
 * CALLED BY regulation.js (the registry), tax-packs.js (its tax member), gst-returns.js and einvoice.js (the dated rows), the api and the web (adopted copies).
 * FLOW      loaded by the registry ──▶ validated against the country standard ──▶ handed to the accounting core and the tax engines as one frozen object
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  /* R1 (v1.51.0): the shared country helpers — src/pack-kit.js, loaded before this pack; a change there re-runs every country's golden */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse;
  /* India's bank-statement presets and words (src/reg-in-bank.js), loaded before this pack */
  var BANK = (root && root.CBRegINBank) || (typeof require === 'function' ? require('./reg-in-bank') : null);
  /* India's Tally / Zoho move-in map, tax codes only (src/reg-in-movein.js, AL-F-02), loaded before this pack */
  var MOVE_IN_MAP = (root && root.CBRegINMoveIn) || (typeof require === 'function' ? require('./reg-in-movein') : null);
  // @stage tested
  // @stage-note [BOOKS · REGULATION PACK] India: the chart of accounts, Schedule III lines, the GST tax pack and, as the core-vs-packs steps land,
  // @stage-note every rule that is Indian law and not accounting principle. DATA first; the rule functions arrive one area at a time (b1-b7).
  /**
   * reg-in.js — THE INDIA REGULATION PACK (core-vs-packs step a2, v1.21.0, 2026-10-03).
   *
   * Athi, 2026-10-03: *"principle should be segregated from governance, say context of the country, we will implement for two countries and
   * ensure that switch is possible"* — and: *"segregate what is pure accounting and what are pure regulations … same package for another
   * country."* docs/design/core-vs-packs/PLAN.md. The accounting CORE (posting, ledger, period, receivables …) holds double entry and the
   * mechanisms; everything that is the law of ONE country lives in a pack like this one, handed to the core as an object (ctx.pack).
   *
   * ⭐ AS-IS: this file is accounts-packs.js (the chart, Schedule III, depreciation tables) and tax-packs.js (the GST pack) MOVED — the same
   * literals, the same freezing, cut and pasted. The India answers do not change; tests/in-snapshot.test.js proves it against
   * tests/fixtures/in-v1.20.0.json. accounts-packs.PACKS.IN and tax-packs.PACKS.IN are these very objects.
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate).
   *
   * ── ZERO DEPENDENCIES · DATA (and, from b1, small rule functions) ───────────────────────────────────────────
   */

  /* ── Schedule III (Division I) lines, as keys — statement 'bs' | 'pl' — and the label a CA reads ── */
  const SCH3 = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment', term: 'non_current' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories', term: 'current' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Trade receivables', term: 'current' },
    cash_equivalents: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents', term: 'current' },
    short_term_loans_advances: { st: 'bs', side: 'assets', label: 'Short-term loans and advances', term: 'current' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets', term: 'current' },
    share_capital: { st: 'bs', side: 'equity', label: "Share capital / Owners' funds" },
    reserves_surplus: { st: 'bs', side: 'equity', label: 'Reserves and surplus' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Trade payables', term: 'current' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities', term: 'current' },
    short_term_provisions: { st: 'bs', side: 'liabilities', label: 'Short-term provisions', term: 'current' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    branch: { st: 'bs', side: 'liabilities', label: 'Branch / divisions (eliminated)' },
    revenue_operations: { st: 'pl', side: 'income', label: 'Revenue from operations' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    purchases_stock: { st: 'pl', side: 'expense', label: 'Purchases of stock-in-trade' },
    cost_materials: { st: 'pl', side: 'expense', label: 'Cost of materials consumed' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories of finished goods, work-in-progress and stock-in-trade' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortization expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  const GROUPS_IN = [
    /* ── the 15 primary groups ── */
    { code: 'capital', name: 'Capital Account', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], sch3: 'share_capital' },
    {
      code: 'current_assets',
      name: 'Current Assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      sch3: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current Liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      sch3: 'other_current_liabilities'
    },
    { code: 'fixed_assets', name: 'Fixed Assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], sch3: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], sch3: 'investments' },
    {
      code: 'loans_liability',
      name: 'Loans (Liability)',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      sch3: 'borrowings'
    },
    {
      code: 'misc_expenses_asset',
      name: 'Misc. Expenses (ASSET)',
      type: 'nominal',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1900, 1999],
      sch3: 'other_current_assets'
    },
    { code: 'suspense', name: 'Suspense A/c', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], sch3: 'suspense' },
    {
      code: 'branch_divisions',
      name: 'Branch / Divisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [9000, 9999],
      sch3: 'branch'
    },
    {
      code: 'direct_expenses',
      name: 'Direct Expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [5100, 5999],
      sch3: 'cost_materials'
    },
    {
      code: 'direct_incomes',
      name: 'Direct Incomes',
      type: 'nominal',
      nature: 'income',
      side: 'cr',
      parent: null,
      range: [4100, 4199],
      sch3: 'revenue_operations'
    },
    {
      code: 'indirect_expenses',
      name: 'Indirect Expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      sch3: 'other_expenses'
    },
    {
      code: 'indirect_incomes',
      name: 'Indirect Incomes',
      type: 'nominal',
      nature: 'income',
      side: 'cr',
      parent: null,
      range: [4200, 4999],
      sch3: 'other_income'
    },
    {
      code: 'purchase_accounts',
      name: 'Purchase Accounts',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [5000, 5099],
      sch3: 'purchases_stock'
    },
    {
      code: 'sales_accounts',
      name: 'Sales Accounts',
      type: 'nominal',
      nature: 'income',
      side: 'cr',
      parent: null,
      range: [4000, 4099],
      sch3: 'revenue_operations'
    },
    /* ── the 13 sub-groups ── */
    {
      code: 'bank_accounts',
      name: 'Bank Accounts',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1500, 1599],
      sch3: 'cash_equivalents'
    },
    {
      code: 'bank_od',
      name: 'Bank OD A/c',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'loans_liability',
      range: [2020, 2029],
      sch3: 'borrowings',
      term: 'current' /* loans repayable on demand from banks sit under Short-term borrowings: Schedule III Division I Part I */
    },
    {
      code: 'cash_in_hand',
      name: 'Cash-in-Hand',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1400, 1499],
      sch3: 'cash_equivalents'
    },
    {
      code: 'deposits_asset',
      name: 'Deposits (Asset)',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1600, 1699],
      sch3: 'short_term_loans_advances'
    },
    {
      code: 'duties_taxes',
      name: 'Duties & Taxes',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      sch3: 'other_current_liabilities'
    },
    {
      code: 'loans_advances_asset',
      name: 'Loans & Advances (Asset)',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      sch3: 'short_term_loans_advances'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      sch3: 'short_term_provisions'
    },
    {
      code: 'reserves_surplus',
      name: 'Reserves & Surplus',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'capital',
      range: [3200, 3999],
      sch3: 'reserves_surplus'
    },
    {
      code: 'secured_loans',
      name: 'Secured Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'loans_liability',
      range: [2000, 2009],
      sch3: 'borrowings'
    },
    {
      code: 'stock_in_hand',
      name: 'Stock-in-Hand',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1200, 1299],
      sch3: 'inventories'
    },
    {
      code: 'sundry_creditors',
      name: 'Sundry Creditors',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      sch3: 'trade_payables'
    },
    {
      code: 'sundry_debtors',
      name: 'Sundry Debtors',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      sch3: 'trade_receivables'
    },
    {
      code: 'unsecured_loans',
      name: 'Unsecured Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'loans_liability',
      range: [2010, 2019],
      sch3: 'borrowings'
    }
  ];

  /**
   * ⭐ THE LEDGERS THE POSTING RULES NAME (by role). A shop may add its own (a second bank, a named expense) — these are the
   * ones every shop starts with, so a rule can always find its account. Parties are NOT listed: a customer is a line on
   * `debtors` carrying the party's id (a sub-ledger — SAP reconciliation account, ERPNext party_type/party, Odoo partner_id),
   * a supplier a line on `creditors`, exactly as Tally's bill-wise party ledgers sit under Sundry Debtors / Creditors.
   */
  const LEDGERS_IN = [
    { role: 'stock', code: '1200', name: 'Stock-in-hand', group: 'stock_in_hand' },
    { role: 'ppe_buildings', code: '1010', name: 'Buildings', group: 'fixed_assets' },
    { role: 'accdep_buildings', code: '1011', name: 'Accumulated depreciation — buildings', group: 'fixed_assets' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and machinery', group: 'fixed_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and machinery', group: 'fixed_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'fixed_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'fixed_assets' },
    { role: 'ppe_vehicles', code: '1040', name: 'Vehicles', group: 'fixed_assets' },
    { role: 'accdep_vehicles', code: '1041', name: 'Accumulated depreciation — vehicles', group: 'fixed_assets' },
    { role: 'ppe_office', code: '1050', name: 'Office equipment', group: 'fixed_assets' },
    { role: 'accdep_office', code: '1051', name: 'Accumulated depreciation — office equipment', group: 'fixed_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'fixed_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'fixed_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Sundry Debtors)', group: 'sundry_debtors' },
    { role: 'cash', code: '1400', name: 'Cash', group: 'cash_in_hand' },
    { role: 'bank', code: '1500', name: 'Bank', group: 'bank_accounts' },
    { role: 'upi', code: '1510', name: 'UPI collections', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepaid expenses', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Income accrued but not received', group: 'current_assets' },
    /* v1.85.0 (ACC-336 slice 0) - tax paid in advance: a cash payment above the period's net tax, held per head in its own asset (never input credit). Codes, roles and names MUST equal api migrations/b850_advance_account_backfill.sql. */
    { role: 'tax_advance_cgst', code: '1830', name: 'CGST paid in advance', group: 'current_assets' },
    { role: 'tax_advance_sgst', code: '1831', name: 'SGST paid in advance', group: 'current_assets' },
    { role: 'tax_advance_igst', code: '1832', name: 'IGST paid in advance', group: 'current_assets' },
    { role: 'tax_advance_cess', code: '1833', name: 'Cess paid in advance', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'loans_advances_asset' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Sundry Creditors)', group: 'sundry_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans (term loans)', group: 'secured_loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'unsecured_loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft / cash credit', group: 'bank_od' },
    { role: 'output_cgst', code: '2200', name: 'Output CGST', group: 'duties_taxes' },
    { role: 'output_sgst', code: '2201', name: 'Output SGST', group: 'duties_taxes' },
    { role: 'output_igst', code: '2202', name: 'Output IGST', group: 'duties_taxes' },
    { role: 'input_cgst', code: '2210', name: 'Input CGST', group: 'duties_taxes' },
    { role: 'input_sgst', code: '2211', name: 'Input SGST', group: 'duties_taxes' },
    { role: 'input_igst', code: '2212', name: 'Input IGST', group: 'duties_taxes' },
    /* v1.16.0 — GST Compensation Cess Act 2017: its own pair, beside the three heads (cess credit pays ONLY cess, s.11(2)). Under Duties & Taxes, so Schedule III reads them like the GST heads. */
    { role: 'output_cess', code: '2203', name: 'Output Cess', group: 'duties_taxes' },
    { role: 'input_cess', code: '2213', name: 'Input Cess', group: 'duties_taxes' },
    /* v1.20.0 — REVERSE CHARGE: the tax the BUYER owes on a notified supply (s.9(3) / 9(4)), its own ledger per head so it can never be set off against input credit (s.49(4), Rule 86(2)): paid in cash by the challan (gst_payment's `rcm`). */
    { role: 'rcm_cgst', code: '2204', name: 'RCM payable — CGST', group: 'duties_taxes' },
    { role: 'rcm_sgst', code: '2205', name: 'RCM payable — SGST', group: 'duties_taxes' },
    { role: 'rcm_igst', code: '2206', name: 'RCM payable — IGST', group: 'duties_taxes' },
    { role: 'tds_payable', code: '2220', name: 'TDS payable', group: 'duties_taxes' },
    { role: 'customer_advance', code: '2400', name: 'Advances from customers', group: 'current_liabilities' },
    { role: 'outstanding_expenses', code: '2410', name: 'Outstanding expenses', group: 'current_liabilities' },
    { role: 'salary_payable', code: '2420', name: 'Salary and wages payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: 'Capital', group: 'capital' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'capital' },
    { role: 'retained', code: '3900', name: 'Profit and loss (retained)', group: 'reserves_surplus' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales_accounts' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns', group: 'sales_accounts' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'indirect_incomes' },
    { role: 'gain_on_disposal', code: '4250', name: 'Profit on sale of fixed assets', group: 'indirect_incomes' },
    {
      role: 'fx_gain_loss',
      code: '4260',
      name: 'Exchange gain or loss',
      group: 'indirect_incomes'
    } /* v1.45.0 (FX1): Ind AS 21 ¶28/¶23 — realised and unrealised, one ledger; its balance may be either side */,
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchase_accounts' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchase_accounts' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories of stock-in-trade', group: 'purchase_accounts', sch3: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discount allowed', group: 'indirect_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'indirect_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'indirect_expenses', sch3: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on sale of fixed assets', group: 'indirect_expenses' },
    { role: 'round_off', code: '6900', name: 'Round off', group: 'indirect_expenses' }
  ];

  /** ⭐ what a shop pays for that is not stock — the drawer's "expense" chit carries one of these (SPEC-books §6) */
  const EXPENSE_CLASSES_IN = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'indirect_expenses', sch3: 'employee_benefits' },
    { role: 'freight_inward', code: '5110', name: 'Freight and cartage inward', group: 'direct_expenses' },
    { role: 'packing', code: '5120', name: 'Packing materials', group: 'direct_expenses' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'indirect_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'indirect_expenses', sch3: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'indirect_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'indirect_expenses' },
    { role: 'transport', code: '6050', name: 'Transport and delivery', group: 'indirect_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'indirect_expenses' },
    { role: 'stationery', code: '6070', name: 'Printing and stationery', group: 'indirect_expenses' },
    { role: 'fuel', code: '6080', name: 'Fuel', group: 'indirect_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest on loans', group: 'indirect_expenses', sch3: 'finance_costs' },
    { role: 'bank_charges', code: '6090', name: 'Bank charges', group: 'indirect_expenses', sch3: 'finance_costs' },
    { role: 'commission_paid', code: '6100', name: 'Commission paid', group: 'indirect_expenses' },
    { role: 'advertising', code: '6110', name: 'Advertising', group: 'indirect_expenses' },
    { role: 'professional', code: '6120', name: 'Professional fees', group: 'indirect_expenses' },
    { role: 'staff_welfare', code: '6130', name: 'Staff welfare', group: 'indirect_expenses', sch3: 'employee_benefits' },
    /* v1.16.0 (year-journey gap 3): Insurance is a standard indirect expense in Tally's and Zoho's charts; 6140 is the free code between 6130 and 6150 in the group's own 6000-6999 range (nextCode finds 6000 first, which the group keeps for itself). Schedule III: Other expenses (the group's line). */
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'indirect_expenses' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'indirect_expenses' }
  ];

  /** ⭐ money that comes in and is not a sale — the `income` chit's classes (SPEC-books §6). interest_received IS the ledger 4200. */
  const INCOME_CLASSES_IN = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'indirect_incomes' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'indirect_incomes' },
    { role: 'rent_received', code: '4220', name: 'Rent received', group: 'indirect_incomes' },
    { role: 'discount_received', code: '4230', name: 'Discount received', group: 'indirect_incomes' },
    { role: 'scrap_sales', code: '4240', name: 'Scrap sales', group: 'indirect_incomes' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'indirect_incomes' }
  ];

  /**
   * ⭐ v1.14.0 (books-rules R2) — THE DEPRECIATION RATES, AS DATA. Per asset class: the ledger pair (cost, accumulated), the
   * Income-tax Act Appendix I block rate on WDV (`it_rate`, per cent) and the Companies Act Schedule II useful life
   * (`life`, years). Buildings are the non-residential / non-factory case (10% · 60 years); a shop with another kind adds
   * its own class. posting.depreciationFor reads these — no rate lives in a rule.
   */
  const ASSET_CLASSES_IN = [
    { class: 'buildings', cost_role: 'ppe_buildings', acc_role: 'accdep_buildings', it_rate: 10, life: 60 },
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', it_rate: 15, life: 15 },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', it_rate: 10, life: 10 },
    { class: 'vehicles', cost_role: 'ppe_vehicles', acc_role: 'accdep_vehicles', it_rate: 15, life: 8 },
    { class: 'office', cost_role: 'ppe_office', acc_role: 'accdep_office', it_rate: 15, life: 5 },
    { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', it_rate: 40, life: 3 }
  ];
  /** the basis a depreciation follows, by entity type: a company → Schedule II; everyone else → Income-tax Act WDV */
  const ENTITY_BASES_IN = {
    company: { basis: 'schedule_ii', methods: ['slm', 'wdv'], residual_pct: 5, prorata: 'days' },
    proprietor: { basis: 'it_act_wdv' },
    partnership: { basis: 'it_act_wdv' },
    llp: { basis: 'it_act_wdv' },
    huf: { basis: 'it_act_wdv' },
    trust: { basis: 'it_act_wdv' }
  };

  /* ── the India tax pack (CGST/IGST Act, GSTN schemas): the object tax-packs.PACKS.IN is ── */
  const TAX_IN = Object.freeze({
    country: 'IN',
    scheme: 'GST',
    supply: 'state',
    /* TAX-02 (c) (VERIFY-MONEY-01): CGST Act s.17(5) — the input credit a shop may NOT claim, as the pack's own list (id · the shopkeeper's words · the section text). The texts moved here unchanged from api lib/gst-returns BLOCKED_REASONS; the api shows a blocked-credit choice only when the pack has this key. status 'unconfirmed': the clause letters are as the api carried them, not re-read on the primary page in this lane. */
    blocked_credit: Object.freeze({
      section: 'CGST Act 2017 s.17(5)',
      status: 'unconfirmed',
      items: Object.freeze([
        Object.freeze({ id: 'motor_vehicle', word: 'a motor vehicle, vessel or aircraft', text: 'CGST Act s.17(5)(a)/(aa): motor vehicles, vessels and aircraft not used for the permitted purposes' }),
        Object.freeze({ id: 'food_beverage', word: 'food, drink, catering, beauty or health services', text: 'CGST Act s.17(5)(b)(i): food and beverages, outdoor catering, beauty treatment, health services, cosmetic and plastic surgery' }),
        Object.freeze({ id: 'club_fitness', word: 'a club or fitness membership', text: 'CGST Act s.17(5)(b)(ii): membership of a club, health and fitness centre' }),
        Object.freeze({ id: 'employee_travel', word: 'employee holiday travel', text: 'CGST Act s.17(5)(b)(iii): travel benefits to employees on vacation' }),
        Object.freeze({ id: 'works_contract', word: 'a works contract', text: 'CGST Act s.17(5)(c): works contract for immovable property (other than plant and machinery)' }),
        Object.freeze({ id: 'own_construction', word: 'building your own immovable property', text: 'CGST Act s.17(5)(d): goods or services for construction of immovable property on own account' }),
        Object.freeze({ id: 'composition', word: 'a composition-scheme supplier', text: 'CGST Act s.17(5)(e): tax paid under the composition scheme' }),
        Object.freeze({ id: 'non_resident', word: 'a non-resident taxable person', text: 'CGST Act s.17(5)(f): non-resident taxable person (other than imports)' }),
        Object.freeze({ id: 'personal_use', word: 'personal use', text: 'CGST Act s.17(5)(g): goods or services for personal consumption' }),
        Object.freeze({ id: 'lost_gifted', word: 'goods lost, gifted or given as free samples', text: 'CGST Act s.17(5)(h): goods lost, stolen, destroyed, written off or disposed of by gift or free samples' }),
        Object.freeze({ id: 'fraud_penalty', word: 'tax paid on fraud, seizure or detention', text: 'CGST Act s.17(5)(i): tax paid under s.74, 129 or 130' })
      ])
    }),
    /* TAX-02 (b): the sentence tax.determine prints when a sale STATES an export to a buyer abroad (isExport) — the citation is India's, so it lives here, not in tax.js */
    zero_rated: Object.freeze({
      export_stated_note:
        'Export stated: zero-rated (Integrated Goods and Services Tax Act 2017 s.16(1)(a); supplied under a Letter of Undertaking, Central Goods and Services Tax Rules 2017 r.96A, without payment of integrated tax). The rate is stated for the record; no tax is charged. Keep the shipping bill / proof of export.'
    }),
    /* l16-country (ACC-352, v1.98.0): what a shop's registration and tax-id screens read from the pack instead of a typed country: the schemes a registered shop can be on, the second ids beside the tax id, the licence rows only this country has,
       the tax-id schemes a party may carry (partyIds), whether its tax id is checked by the profile map, whether its return is read from the rail, and the vault tags whose length hint applies here. India: GST regular or composition (CGST Act s.10), PAN beside the GSTIN, IEC / LUT / AD code for exporters. */
    registrationForm: { partyIds: ['GSTIN', 'PAN', 'TAN', 'TRN', 'ABN', 'VAT', 'TIN', 'CIN', 'UDYAM'], schemes: ['regular', 'composition'], idCheck: 'profilemap', secondIds: [['PAN', 'pan']], extraIds: ['iec', 'lut', 'ad_code'], hintTags: ['gstin'], railReturn: true },
    /* ⭐ TIMING (l16-aupack, 16 Nov 2026): WHEN the tax on a sale or a purchase is reported — the shop's own basis (`gst_basis`, one value per shop, read by tax-packs.openingCarry) decides what an open invoice or bill carried in at the start date does on payment. UNCONFIRMED: no primary page was read (ato.gov.au 403; see RULE-WATCH). */
    timing: Object.freeze({
      bases: Object.freeze(["accrual"]),
      opening: Object.freeze({"accrual":"already_reported"}),
      cite: "CGST Act 2017 s.12 (time of supply of goods) and s.13 (services): liability arises at invoice/payment/supply, never on later receipt of money; ITC under s.16(2) with Rule 37 (180 days unpaid reverses); no cash basis in the Act",
      status: 'unconfirmed'
    }),
    /* `rates` is the menu as FIRST WRITTEN (in force to 21 Sep 2025). It stays byte-equal so every adopted reader keeps its answer;
       the dated truth is `rate_menu` below, read through tax-packs.menuAsOf(pack, asOf). */
    rates: Object.freeze([0, 0.25, 3, 5, 12, 18, 28]),
    /* ⭐ v1.72.0 (ACC-2 / W-IN-1, DECISIONS 2026-10-18 and 2026-10-24 "yes F5"): THE MENU IS DATED. A row is the rates a shop may TYPE between
       `from` and `to` (null = still in force), with the notification it comes from. A slab or bill dated in a row's window is checked against
       THAT row, never against today's — so an issued 12% bill of 2024 is never flagged, and a 40% slab of 2026 is not refused.
       ⚠️ A MENU, NOT A MAPPING: which rate a product attracts is per HSN and the merchant's (or their CA's). `only` names a rate the row
       keeps for a narrow class of goods. ⭐ v1.81.0 (CTRY-68): every row carries `source` {title, url, notification, date, primary} and `status` 'confirmed' | 'unconfirmed' — confirmed only when
       a PRIMARY page (gstcouncil.gov.in, gst.gov.in, cbic.gov.in) was read for it on 2026-11-08; a new notification is a new row, never a code edit. */
    rate_menu: Object.freeze([
      Object.freeze({
        from: '2017-07-01',
        to: '2025-09-21',
        rates: Object.freeze([0, 0.25, 3, 5, 12, 18, 28]),
        cite: 'Notification 1/2017-Central Tax (Rate) dated 28-06-2017 (goods, Schedules I-VI) and 11/2017-Central Tax (Rate) dated 28-06-2017 (services), as amended to 21 Sep 2025',
        note: '1.5% (cut and polished diamonds, Notification 6/2022-Central Tax (Rate), from 18 Jul 2022) was never on this menu; CA to confirm before it is added here',
        source: Object.freeze({
          title: 'Recommendations of the 56th GST Council (press release): the 4-tier structure it replaced (12% and 28% reductions); notification 9/2025-CT(Rate) supersedes 01/2017-CT(Rate)',
          url: 'https://gstcouncil.gov.in/sites/default/files/2025-09/press_release_press_information_bureau_0.pdf',
          notification: '1/2017-Central Tax (Rate)',
          date: '2017-06-28',
          primary: true
        }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        from: '2025-09-22',
        to: '2026-01-31',
        rates: Object.freeze([0, 0.25, 1.5, 3, 5, 18, 28, 40]),
        only: Object.freeze({ 28: 'Schedule VII (14% CGST): pan masala and tobacco products only, with compensation cess, until the cess ended on 31 Jan 2026' }),
        cite: 'Notification 9/2025-Central Tax (Rate) dated 17-09-2025, from 22 Sep 2025 (56th GST Council, 3 Sep 2025): Schedules I 2.5% · II 9% · III 20% · IV 1.5% · V 0.125% · VI 0.75% · VII 14% CGST, i.e. 5 · 18 · 40 · 3 · 0.25 · 1.5 · 28; services by Notification 15/2025-Central Tax (Rate) dated 17-09-2025',
        source: Object.freeze({
          title: '56th GST Council recommendations (3 Sep 2025): 5% merit, 18% standard, 40% de-merit, from 22 Sep 2025; GST Council newsletter Sep 2025: 9/2025-CTR (goods) and 15/2025-CTR (services) both dated 17.09.2025',
          url: 'https://gstcouncil.gov.in/sites/default/files/2025-09/press_release_press_information_bureau_0.pdf',
          notification: '9/2025-Central Tax (Rate) goods; 15/2025-Central Tax (Rate) services',
          date: '2025-09-17',
          primary: true,
          also: Object.freeze(['https://gstcouncil.gov.in/sites/default/files/2025-10/september_newsletter.pdf', 'https://courier.cbic.gov.in/ECCS/advisory/2025/NOTIFICATION%20NO.%209_2025-INTEGRATED%20TAX%20(RATE)%20-1759486719.pdf'])
        }),
        status: 'confirmed'
      }),
      Object.freeze({
        from: '2026-02-01',
        to: null,
        rates: Object.freeze([0, 0.25, 1.5, 3, 5, 18, 40]),
        cite: 'Notification 19/2025-Central Tax (Rate) dated 31-12-2025, from 1 Feb 2026: Schedule VII goods (pan masala, tobacco) move to 40%, bidi to 18%; the GST compensation cess on them ends the same day (an additional excise duty and a health cess take its place, outside GST)',
        source: Object.freeze({
          title: 'GST Council newsletter Dec 2025: 19/2025-CT(Rate) dated 31.12.2025 amends 9/2025; pan masala and tobacco to Schedule III (20% CGST), biris to Schedule II (9%), Schedule VII (14%) omitted, from 1 Feb 2026',
          url: 'https://gstcouncil.gov.in/sites/default/files/2026-01/monthly_newsletter_december_2025_1_0.pdf',
          notification: '19/2025-Central Tax (Rate)',
          date: '2025-12-31',
          primary: true
        }),
        status: 'confirmed'
      })
    ]),
    /* ⭐ CTRY-139 / W-IN-14 (dated pack data, Athi 11 Nov 2026): THE RATE BY PRICE PER PIECE IS DATED DATA. For the goods a row names (`codes` prefixes minus `except`), the rate is read
       from the value of ONE PIECE, as of the bill date: `rate_up_to` when the value per piece is at or below `up_to_minor` (minor units, so exactly the limit is the LOWER rate),
       `rate_above` when it is over. Read by tax-packs.bandFor / rateInBand and applied by tax.determine to the lines it names; it REPLACES the rate such a line carried (the shop's slab) and the
       invoice says so (APPLIED AUTOMATICALLY: it is law, not a suggestion). A new notification is a new row, never a code edit.
       `basis: 'taxable_unit_value'`: the value tested is the TRANSACTION value of one piece after discount, EXCLUDING the tax, not the retail price: SETTLED by the CBIC GST Rates FAQ 33 (opened on
       cbic-gst.gov.in): "The sale value referred to in the said entries refers to the transaction value and not the retail sale price" (its example: Rs 950 per piece from a wholesaler is 5%, the same
       piece sold by the retailer at Rs 1,100 is 12%). That FAQ is written for the Rs 1,000 entries; the Rs 2,500 entries use the same words ("sale value"), so the reading carries over (the FAQ page
       for 2,500 was not found). A tax-INCLUSIVE price is compared on the taxable value it holds at the LOWER rate (inclusive Rs 2,625.00 = taxable 2,500.00 = 5%). ⚠️ NOT SETTLED: an inclusive
       price between Rs 2,625.00 and Rs 2,950.00 has a taxable value over the limit at 5% and under it at 18%; it takes the upper rate here (recommendation: the shop states the exclusive price).
       Rows are 'unconfirmed' until a person has read the gazette originals (cbic-gst.gov.in). Footwear (chapter 64) is the same shape per PAIR (Athi 11 Nov: added). */
    price_bands: Object.freeze([
      Object.freeze({
        id: 'apparel',
        from: '2017-07-01',
        to: '2025-09-21',
        codes: Object.freeze(['61', '62', '63']),
        except: Object.freeze(['630532', '630533', '6309', '6310']),
        per: 'piece',
        basis: 'taxable_unit_value',
        up_to_minor: 1000 * 100,
        limit_words: 'Rs 1,000 per piece',
        rate_up_to: 5,
        rate_above: 12,
        cite: 'Notification 1/2017-Central Tax (Rate) dated 28-06-2017, apparel and clothing accessories of sale value not exceeding Rs 1000 per piece at 5%, above at 12% (as amended to 21 Sep 2025); secondary sources only, the entry text was not read',
        source: Object.freeze({
          title: 'the pre-22-Sep-2025 apparel limit (Rs 1000 per piece), named by the RULE-WATCH 8b audit and by the 56th GST Council newsletter; the 1/2017 entry text was not opened',
          url: null,
          notification: '1/2017-Central Tax (Rate)',
          date: '2017-06-28',
          primary: false
        }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        id: 'apparel',
        from: '2025-09-22',
        to: null,
        codes: Object.freeze(['61', '62', '63']),
        except: Object.freeze(['630532', '630533', '6309', '6310']),
        per: 'piece',
        basis: 'taxable_unit_value',
        up_to_minor: 2500 * 100,
        limit_words: 'Rs 2,500 per piece',
        rate_up_to: 5,
        rate_above: 18,
        cite: 'Notification 9/2025-Central Tax (Rate) dated 17-09-2025 (the integrated-tax twin 9/2025-Integrated Tax (Rate) read, entries 388 to 390: chapters 61 and 62 apparel and 63 other made-up textile articles of sale value not exceeding Rs 2500 per piece, 5%; the same goods exceeding Rs 2500 per piece, 18%), from 22 Sep 2025; chapters 6305 32 00, 6305 33 00, 6309 and 6310 are not in the entry',
        source: Object.freeze({
          title: 'Notification 9/2025-Integrated Tax (Rate) dated 17-09-2025 [as corrected 18-09-2025], text read from the cbic courier copy (an ICAI-formatted update); the gazette original on cbic-gst.gov.in not opened',
          url: 'https://courier.cbic.gov.in/ECCS/advisory/2025/NOTIFICATION%20NO.%209_2025-INTEGRATED%20TAX%20(RATE)%20-1759486719.pdf',
          notification: '9/2025-Integrated Tax (Rate); twin 9/2025-Central Tax (Rate)',
          date: '2025-09-17',
          primary: false
        }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        id: 'footwear',
        from: '2017-07-01',
        to: '2025-09-21',
        codes: Object.freeze(['64']),
        except: Object.freeze(['6406']),
        per: 'pair',
        basis: 'taxable_unit_value',
        up_to_minor: 1000 * 100,
        limit_words: 'Rs 1,000 per pair',
        rate_up_to: 5,
        rate_above: 12,
        cite: 'Notification 1/2017-Central Tax (Rate) dated 28-06-2017, footwear of sale value not exceeding Rs 1000 per pair at 5%, above at 12% (as amended to 21 Sep 2025); recalled from secondary sources, the entry text was not read',
        source: Object.freeze({
          title: 'the pre-22-Sep-2025 footwear limit (Rs 1000 per pair); secondary only, the 1/2017 entry text was not opened',
          url: null,
          notification: '1/2017-Central Tax (Rate)',
          date: '2017-06-28',
          primary: false
        }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        id: 'footwear',
        from: '2025-09-22',
        to: null,
        codes: Object.freeze(['64']),
        except: Object.freeze(['6406']),
        per: 'pair',
        basis: 'taxable_unit_value',
        up_to_minor: 2500 * 100,
        limit_words: 'Rs 2,500 per pair',
        rate_up_to: 5,
        rate_above: 18,
        cite: 'Notification 9/2025-Central Tax (Rate) dated 17-09-2025 (the integrated-tax twin 9/2025-Integrated Tax (Rate) read, entry 392: chapter 64, footwear of sale value not exceeding Rs 2500 per pair, 5%; footwear above that limit is taxed at 18% by the residual Schedule II footwear headings 6401 to 6405 of the same notification; heading 6406, parts of footwear, is a separate entry and is not in the band), from 22 Sep 2025',
        source: Object.freeze({
          title: 'Notification 9/2025-Integrated Tax (Rate) dated 17-09-2025 [as corrected 18-09-2025], text read from the cbic courier copy (an ICAI-formatted update); the gazette original on cbic-gst.gov.in not opened',
          url: 'https://courier.cbic.gov.in/ECCS/advisory/2025/NOTIFICATION%20NO.%209_2025-INTEGRATED%20TAX%20(RATE)%20-1759486719.pdf',
          notification: '9/2025-Integrated Tax (Rate); twin 9/2025-Central Tax (Rate)',
          date: '2025-09-17',
          primary: false
        }),
        status: 'unconfirmed'
      })
    ]),
    /* ⭐ CTRY-141 / W-IN-15 (dated pack data): THE GSTR-3B LATE FEE AS DATED DATA (CGST Act s.47(1) read with Notification 19/2021-Central Tax, 1 Jun 2021): a day count from the day
       after the due date to the day filed, at `per_day_minor` (a nil return `nil_per_day_minor`), stopped at a cap by the PRECEDING-year aggregate turnover (`caps`, ascending,
       `up_to_minor` inclusive, null = no upper limit) or `nil_cap_minor` for a nil return. `from`/`to` are the first and last DUE DATE a row applies to. Read by
       gst-returns.lateFeeFor. All sums are minor units (paise). Both figures are secondary (the RULE-WATCH 8b audit; the gstcouncil PDF came back unreadable): 'unconfirmed'. */
    late_fee: Object.freeze([
      Object.freeze({
        from: '2021-06-01',
        to: null,
        per_day_minor: 50 * 100,
        nil_per_day_minor: 20 * 100,
        nil_cap_minor: 500 * 100,
        caps: Object.freeze([
          Object.freeze({ up_to_minor: 1.5e7 * 100, cap_minor: 2000 * 100 }),
          Object.freeze({ up_to_minor: 5e7 * 100, cap_minor: 5000 * 100 }),
          Object.freeze({ up_to_minor: null, cap_minor: 10000 * 100 })
        ]),
        basis: 'aggregate turnover of the preceding financial year',
        cite: 'CGST Act 2017 s.47(1) and Notification 19/2021-Central Tax dated 01-06-2021: Rs 50 a day (Rs 20 for a nil return); caps Rs 500 nil, Rs 2,000 up to Rs 1.5 crore, Rs 5,000 from Rs 1.5 to 5 crore, Rs 10,000 above Rs 5 crore',
        source: Object.freeze({
          title: 'RULE-WATCH 8b (11 Nov 2026), secondary: Notification 19/2021-Central Tax (1 Jun 2021); the gstcouncil.gov.in PDF was unreadable binary to the runner and the gazette text is not opened',
          url: null,
          notification: '19/2021-Central Tax',
          date: '2021-06-01',
          primary: false
        }),
        status: 'unconfirmed'
      })
    ]),
    /* ⭐ v1.72.0 (F5 E1, DECISIONS 2026-10-24 "yes F5" (a)): SUGGESTED rates by SAC / HSN prefix, for a screen to OFFER with its citation. The shop
       taps "Use" or does not; nothing here is ever applied by itself, and tax-slab.resolve NEVER reads this list (tests/tax-slab-input.test.js
       proves it). Rows carry the same `codes` prefix shape as rcm.categories and are matched by the same tax-packs.byCode. Each row: id · codes ·
       rate · itc · name · note (the one short line that says when another rate applies) · from · cite · status. Only codes that can be cited
       exactly are here; the list grows by a CA's say-so, never by guesswork. */
    suggest: Object.freeze([
      Object.freeze({
        id: 'restaurant',
        codes: Object.freeze(['996331']),
        rate: 5,
        itc: false,
        name: 'Restaurant service (eating out, takeaway, delivery)',
        note: '18% with input tax credit only in "specified premises": a hotel whose room tariff was above Rs 7,500 a night in the previous year, or one that declared itself so',
        from: '2025-04-01',
        cite: 'Notification 11/2017-Central Tax (Rate) dated 28-06-2017, entry 7(ii) (5%, no ITC) and 7(vi) (18% with ITC at specified premises), as amended; "specified premises" by Notification 05/2025-Central Tax (Rate) dated 16-01-2025, from 1 Apr 2025; unchanged by 15/2025-Central Tax (Rate)',
        status: 'CA to confirm before ship'
      }),
      Object.freeze({
        id: 'hotel_room',
        codes: Object.freeze(['996311']),
        rate: 5,
        itc: false,
        name: 'Hotel accommodation, room tariff up to Rs 7,500 a night',
        note: '18% with input tax credit when the tariff is above Rs 7,500 a night',
        from: '2025-09-22',
        cite: 'Notification 11/2017-Central Tax (Rate) entry 7 (hotel accommodation), as amended by Notification 15/2025-Central Tax (Rate) dated 17-09-2025, from 22 Sep 2025: the 12% band (Rs 1,001 to 7,500) moved to 5% without ITC',
        status: 'CA to confirm before ship'
      }),
      Object.freeze({
        id: 'butter_ghee',
        codes: Object.freeze(['0405']),
        rate: 5,
        itc: true,
        name: 'Butter, ghee, dairy spreads',
        note: '12% before 22 Sep 2025',
        from: '2025-09-22',
        cite: 'Notification 9/2025-Central Tax (Rate) dated 17-09-2025, Schedule I (2.5% CGST), heading 0405, from 22 Sep 2025',
        status: 'CA to confirm before ship'
      })
    ]),
    /* ⭐ TO THE PAISA (Athi, 2026-10-02: "keep it up to paisa … one computation and one value"). The total is the sum
       of its declared components; a rupee-rounded figure, if ever shown, is displayed beside it — never posted. */
    invoice_round_to: 0.01,
    prices_include_tax: true /* v1.65.0: the shelf price convention — MRP includes all taxes (Legal Metrology) */,
    /* ⭐ REVERSE CHARGE AS DATA (v1.20.0). s.9(3) CGST Act: the Government notifies categories whose tax the RECIPIENT pays; s.9(4):
       the same where an UNREGISTERED supplier supplies a registered recipient. tax.determine reads this table; nothing in tax.js
       names a category. Each row: id · kind · section · name · codes (SAC / HSN prefixes, matched left to right) · rates (the legal
       rate options, with whether credit is allowed at that rate; a line that gives no rate takes the first) · always (true: the
       recipient pays whoever the supplier is; false: only when the supplier is unregistered) · supplier / recipient (who must be what)
       · notification (number and date) and serial. ⚠️ The serials and rates are as notified when written (2026-10); the notification
       is the authority — confirm against the Gazette before filing a return. Goods rows carry rate null: the line's own HSN rate stands. */
    rcm: Object.freeze({
      source:
        'CGST Act 2017 s.9(3), s.9(4); IGST Act 2017 s.5(3), s.5(4); Notification 13/2017-Central Tax (Rate) dated 28-06-2017 (services) and Notification 4/2017-Central Tax (Rate) dated 28-06-2017 (goods), each as amended; Rule 86(2) and s.49(4) for the cash-only payment',
      categories: Object.freeze([
        Object.freeze({
          id: 'gta',
          kind: 'service',
          section: '9(3)',
          name: 'Goods transport agency (GTA) service, goods by road',
          codes: Object.freeze(['9965', '9967']),
          rates: Object.freeze([
            Object.freeze({ rate: 5, itc: false, note: 'without input tax credit on goods and services used in the supply' }),
            Object.freeze({ rate: 18, itc: true, note: 'with credit; the GTA opts by declaration (from 22-09-2025; 12% before)' })
          ]),
          always: true,
          supplier: 'goods transport agency',
          recipient: 'a registered person, factory, society, co-operative society, body corporate, partnership firm or casual taxable person',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: '1'
        }),
        Object.freeze({
          id: 'legal',
          kind: 'service',
          section: '9(3)',
          name: 'Legal services by an advocate or a firm of advocates',
          codes: Object.freeze(['9982']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'an individual advocate (including a senior advocate) or a firm of advocates',
          recipient: 'any business entity',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: '2'
        }),
        Object.freeze({
          id: 'arbitral',
          kind: 'service',
          section: '9(3)',
          name: 'Services of an arbitral tribunal',
          codes: Object.freeze(['9982']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'an arbitral tribunal',
          recipient: 'any business entity',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: '3'
        }),
        Object.freeze({
          id: 'sponsorship',
          kind: 'service',
          section: '9(3)',
          name: 'Sponsorship services',
          codes: Object.freeze(['9983', '998397']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'any person',
          recipient: 'a body corporate or a partnership firm',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: '4'
        }),
        Object.freeze({
          id: 'govt_services',
          kind: 'service',
          section: '9(3)',
          name: 'Services by the Central or a State Government, Union territory or local authority to a business entity (the notified exceptions apart)',
          codes: Object.freeze(['9991']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'the Central Government, a State Government, a Union territory or a local authority',
          recipient: 'any business entity',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: '5'
        }),
        Object.freeze({
          id: 'director',
          kind: 'service',
          section: '9(3)',
          name: 'Services by a director of a company or body corporate to that company or body corporate',
          codes: Object.freeze([]),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'a director',
          recipient: 'the company or body corporate',
          notification: '13/2017-CT(Rate) dated 28-06-2017, as amended by 29/2018-CT(Rate)',
          serial: null
        }),
        Object.freeze({
          id: 'insurance_agent',
          kind: 'service',
          section: '9(3)',
          name: 'Services by an insurance agent to a person carrying on insurance business',
          codes: Object.freeze(['9971']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'an insurance agent',
          recipient: 'a person carrying on insurance business',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'recovery_agent',
          kind: 'service',
          section: '9(3)',
          name: 'Services by a recovery agent to a bank, financial institution or non-banking financial company',
          codes: Object.freeze(['9971']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'a recovery agent',
          recipient: 'a bank, financial institution or NBFC',
          notification: '13/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'security',
          kind: 'service',
          section: '9(3)',
          name: 'Security services (other than by a body corporate) to a registered person',
          codes: Object.freeze(['9985']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: true,
          supplier: 'any person other than a body corporate',
          recipient: 'a registered person',
          notification: '13/2017-CT(Rate) dated 28-06-2017, as amended by 29/2018-CT(Rate)',
          serial: null
        }),
        Object.freeze({
          id: 'rent_unregistered',
          kind: 'service',
          section: '9(4)',
          name: 'Renting of immovable property by an unregistered person to a registered person',
          codes: Object.freeze(['9972']),
          rates: Object.freeze([Object.freeze({ rate: 18, itc: true })]),
          always: false,
          supplier: 'an unregistered person',
          recipient: 'a registered person',
          notification: '13/2017-CT(Rate) dated 28-06-2017, as amended by 5/2022-CT(Rate) dated 13-07-2022',
          serial: null
        }),
        Object.freeze({
          id: 'cashew',
          kind: 'goods',
          section: '9(3)',
          name: 'Cashew nuts, not shelled or peeled, from an agriculturist',
          codes: Object.freeze(['0801']),
          rates: Object.freeze([Object.freeze({ rate: null, itc: true })]),
          always: true,
          supplier: 'an agriculturist',
          recipient: 'a registered person',
          notification: '4/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'raw_cotton',
          kind: 'goods',
          section: '9(3)',
          name: 'Raw cotton from an agriculturist',
          codes: Object.freeze(['5201']),
          rates: Object.freeze([Object.freeze({ rate: null, itc: true })]),
          always: true,
          supplier: 'an agriculturist',
          recipient: 'a registered person',
          notification: '4/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'tobacco_leaves',
          kind: 'goods',
          section: '9(3)',
          name: 'Tobacco leaves from an agriculturist',
          codes: Object.freeze(['2401']),
          rates: Object.freeze([Object.freeze({ rate: null, itc: true })]),
          always: true,
          supplier: 'an agriculturist',
          recipient: 'a registered person',
          notification: '4/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'bidi_wrapper_leaves',
          kind: 'goods',
          section: '9(3)',
          name: 'Bidi wrapper leaves (tendu)',
          codes: Object.freeze(['1404']),
          rates: Object.freeze([Object.freeze({ rate: null, itc: true })]),
          always: true,
          supplier: 'any person',
          recipient: 'a registered person',
          notification: '4/2017-CT(Rate) dated 28-06-2017',
          serial: null
        }),
        Object.freeze({
          id: 'silk_yarn',
          kind: 'goods',
          section: '9(3)',
          name: 'Silk yarn made out of raw silk or silk worm cocoons, by a manufacturer of silk yarn',
          codes: Object.freeze(['5004', '5005', '5006']),
          rates: Object.freeze([Object.freeze({ rate: null, itc: true })]),
          always: true,
          supplier: 'a manufacturer of silk yarn',
          recipient: 'a registered person',
          notification: '4/2017-CT(Rate) dated 28-06-2017',
          serial: null
        })
      ])
    }),
    /* ⭐ v1.81.0 (CTRY-68): THE RETURN CALENDAR AS DATA. A due date is law that moves by notification, so it is a row here, never a number inside
       gst-returns.js. `rules`: the form, the scheme (monthly | qrmp), and `day` of the month AFTER the period (for qrmp, the period is a quarter-end month for
       GSTR-1 and GSTR-3B; PMT-06 is paid for the first two months of the quarter, IFF is the optional invoice facility for those months). `from`/`to` null = the
       start/end is not asserted. `groups`: the QRMP GSTR-3B state group, by 2-digit GST state code (the portal advisory's table). `overrides`: a ONE-OFF dated extension
       { form, period 'YYYY-MM', scheme?, group?, due 'YYYY-MM-DD', source, status } — add a row, change no code. gst-returns.returnsDue is the ONE reader.
       ⚠️ The 11th/13th GSTR-1 and the 20th/22nd/24th GSTR-3B are read from the portal pages (gst.gov.in); the notification numbers behind them (QRMP: 82/2020 and 85/2020-CT are
       cited by the GSTN FAQ) were not read, so they are not claimed. A holiday that falls on the date is the portal's calendar, not this table. */
    filing_calendar: Object.freeze({
      rules: Object.freeze([
        Object.freeze({ form: 'GSTR-1', scheme: 'monthly', when: 'month_after_period', day: 11, from: null, to: null, source: Object.freeze({ title: 'GST portal FAQ, Form GSTR-1: due date 11th of the succeeding month (monthly), 13th after the quarter (quarterly)', url: 'https://tutorial.gst.gov.in/userguide/returns/GSTR_1.htm', notification: null, date: null, primary: true }), status: 'confirmed' }),
        Object.freeze({ form: 'GSTR-3B', scheme: 'monthly', when: 'month_after_period', day: 20, from: null, to: null, source: Object.freeze({ title: 'GST portal FAQ, Form GSTR-3B: 20th of the month following (monthly); 22nd or 24th as notified for different States/UTs (quarterly)', url: 'https://tutorial.gst.gov.in/userguide/returns/GSTR3B.htm', notification: null, date: null, primary: true }), status: 'confirmed' }),
        Object.freeze({ form: 'GSTR-1', scheme: 'qrmp', when: 'month_after_period', day: 13, from: null, to: null, source: Object.freeze({ title: 'GSTN advisory on the Quarterly Return with Monthly Payment (QRMP) scheme, Q28 table and eligibility', url: 'https://tutorial.gst.gov.in/offlineutilities/returns/QRMP_Advisory.pdf', notification: null, date: null, primary: true }), status: 'confirmed' }),
        Object.freeze({ form: 'IFF', scheme: 'qrmp', optional: true, when: 'month_after_period', day: 13, from: null, to: null, source: Object.freeze({ title: 'GSTN FAQ on QRMP and IFF: IFF closes on the 13th of the next month; the PMT-06 challan is due on the 25th of the next month', url: 'https://tutorial.gst.gov.in/downloads/news/faq_on_qrmp_iff.pdf', notification: null, date: null, primary: true }), status: 'confirmed' }),
        Object.freeze({ form: 'PMT-06', scheme: 'qrmp', on_months: Object.freeze([1, 2]), when: 'month_after_period', day: 25, from: null, to: null, source: Object.freeze({ title: 'GSTN FAQ on QRMP and IFF: IFF closes on the 13th of the next month; the PMT-06 challan is due on the 25th of the next month', url: 'https://tutorial.gst.gov.in/downloads/news/faq_on_qrmp_iff.pdf', notification: null, date: null, primary: true }), status: 'confirmed' }),
        Object.freeze({ form: 'GSTR-3B', scheme: 'qrmp', when: 'month_after_period', day_by_group: Object.freeze({ A: 22, B: 24 }), from: null, to: null, source: Object.freeze({ title: 'GSTN advisory on the Quarterly Return with Monthly Payment (QRMP) scheme, Q28 table and eligibility', url: 'https://tutorial.gst.gov.in/offlineutilities/returns/QRMP_Advisory.pdf', notification: null, date: null, primary: true }), status: 'confirmed' })
      ]),
      qrmp_eligible_up_to_minor: 5e7 * 100,
      qrmp_eligibility_source: Object.freeze({ title: 'GSTN advisory on the Quarterly Return with Monthly Payment (QRMP) scheme, Q28 table and eligibility', url: 'https://tutorial.gst.gov.in/offlineutilities/returns/QRMP_Advisory.pdf', notification: null, date: null, primary: true }),
      groups: Object.freeze({
        A: Object.freeze({ day: 22, states: Object.freeze(["22","23","24","25","26","27","29","30","31","32","33","34","35","36","37"]), names: 'Chhattisgarh, Madhya Pradesh, Gujarat, Maharashtra, Karnataka, Goa, Kerala, Tamil Nadu, Telangana, Andhra Pradesh, Daman and Diu and Dadra and Nagar Haveli, Puducherry, Andaman and Nicobar Islands, Lakshadweep' }),
        B: Object.freeze({ day: 24, states: Object.freeze(["01","02","03","04","05","06","07","08","09","10","11","12","13","14","15","16","17","18","19","20","21","38"]), names: 'Himachal Pradesh, Punjab, Uttarakhand, Haryana, Rajasthan, Uttar Pradesh, Bihar, Sikkim, Arunachal Pradesh, Nagaland, Manipur, Mizoram, Tripura, Meghalaya, Assam, West Bengal, Jharkhand, Odisha, Jammu and Kashmir, Ladakh, Chandigarh, Delhi' })
      }),
      overrides: Object.freeze([])
    }),
    /* ⭐ v1.19.0 — COMPLIANCE THRESHOLDS AS DATA, each with the notification it comes from (a threshold is law, not code: it
       changes by notification, so it is a row here and never a number inside einvoice.js). All money is in PAISE.
       Re-check at filing / GSP-connection time; `from` is the first day the row applies, the latest row not after `asOf` wins. */
    einvoice: Object.freeze({
      /* e-invoicing (IRN) is mandatory for a registered person whose aggregate turnover in ANY financial year from 2017-18 onward
         EXCEEDS the limit — Rule 48(4) CGST Rules, limits notified under it. B2B, export, SEZ, deemed export only; never a B2C bill. */
      aato_thresholds: Object.freeze([
        Object.freeze({
          from: '2020-10-01',
          to: '2020-12-31',
          above_minor: 500e7 * 100,
          cite: 'Notification 61/2020-Central Tax (30 Jul 2020): above Rs 500 crore',
          source: Object.freeze({ title: 'an earlier limit, kept for history; not re-read on a primary page in this round', url: null, notification: '61/2020-Central Tax', date: '2020-07-30', primary: false }),
          status: 'unconfirmed'
        }),
        Object.freeze({
          from: '2021-01-01',
          to: '2021-03-31',
          above_minor: 100e7 * 100,
          cite: 'Notification 88/2020-Central Tax (10 Nov 2020): above Rs 100 crore',
          source: Object.freeze({ title: 'an earlier limit, kept for history; not re-read on a primary page in this round', url: null, notification: '88/2020-Central Tax', date: '2020-11-10', primary: false }),
          status: 'unconfirmed'
        }),
        Object.freeze({
          from: '2021-04-01',
          to: '2022-03-31',
          above_minor: 50e7 * 100,
          cite: 'Notification 5/2021-Central Tax (8 Mar 2021): above Rs 50 crore',
          source: Object.freeze({ title: 'an earlier limit, kept for history; not re-read on a primary page in this round', url: null, notification: '5/2021-Central Tax', date: '2021-03-08', primary: false }),
          status: 'unconfirmed'
        }),
        Object.freeze({
          from: '2022-04-01',
          to: '2022-09-30',
          above_minor: 20e7 * 100,
          cite: 'Notification 1/2022-Central Tax (24 Feb 2022): above Rs 20 crore',
          source: Object.freeze({ title: 'an earlier limit, kept for history; not re-read on a primary page in this round', url: null, notification: '1/2022-Central Tax', date: '2022-02-24', primary: false }),
          status: 'unconfirmed'
        }),
        Object.freeze({
          from: '2022-10-01',
          to: '2023-07-31',
          above_minor: 10e7 * 100,
          cite: 'Notification 17/2022-Central Tax (1 Aug 2022): above Rs 10 crore',
          source: Object.freeze({ title: 'an earlier limit, kept for history; not re-read on a primary page in this round', url: null, notification: '17/2022-Central Tax', date: '2022-08-01', primary: false }),
          status: 'unconfirmed'
        }),
        Object.freeze({
          from: '2023-08-01',
          to: null,
          above_minor: 5e7 * 100,
          cite: 'Notification 10/2023-Central Tax (10 May 2023): above Rs 5 crore',
          source: Object.freeze({ title: 'GST Council notification page: e-invoicing for aggregate turnover exceeding Rs 5 Cr from 01 August 2023', url: 'https://gstcouncil.gov.in/node/4365', notification: '10/2023-Central Tax', date: '2023-05-10', primary: true }),
          status: 'confirmed'
        })
      ]),
      /* who is outside it whatever the turnover: Notification 13/2020-Central Tax (21 Mar 2020) as amended — insurers, banks, NBFCs,
         GTAs, passenger transport, multiplex admission, SEZ units (other than SEZ developers), a government department / local
         authority. The caller says `exempt_class`; the engine does not guess a business's class. */
      exempt_note:
        'Notification 13/2020-Central Tax (as amended): insurer, bank / NBFC, GTA, passenger transport, multiplex admission, SEZ unit, government department / local authority',
      /* an invoice must be REPORTED to the IRP within this many days of its date, for this turnover — the IRP rejects an older one.
         ⚠️ an IRP / GSTN advisory (13 Dec 2024), not a notification; it said 30 days from 1 Apr 2025 for aggregate turnover Rs 10 crore and above. */
      reporting_window: Object.freeze([
        Object.freeze({
          from: '2025-04-01',
          at_least_minor: 10e7 * 100,
          days: 30,
          cite: 'GSTN advisory, 13 Dec 2024 (IRP): 30 days from the invoice date, turnover Rs 10 crore and above, from 1 Apr 2025'
        })
      ]),
      /* the document types an IRN is issued for, and the schema's own codes (INV-01 DocDtls.Typ) */
      doc_types: Object.freeze({ invoice: 'INV', credit_note: 'CRN', debit_note: 'DBN' }),
      /* SupTyp values that an e-invoice is issued for (INV-01 TranDtls.SupTyp). B2C is not among them. */
      sup_types: Object.freeze(['B2B', 'SEZWP', 'SEZWOP', 'EXPWP', 'EXPWOP', 'DEXP']),
      schema: 'GSTN e-invoice schema INV-01, version 1.1 (einvoice1.gst.gov.in, "e-Invoice Schema version 1.1")'
    }),
    /* HSN digits an invoice must carry, by the supplier's aggregate turnover of the PRECEDING financial year:
       up to Rs 5 crore: 4 digits · above Rs 5 crore: 6 digits — Notification 78/2020-Central Tax (15 Oct 2020), from 1 Apr 2021;
       and the schema accepts only 4, 6 or 8. */
    hsn_digits: Object.freeze([
      Object.freeze({ from: '2021-04-01', above_minor: 0, digits: 4, cite: 'Notification 78/2020-Central Tax (15 Oct 2020): 4 digits up to Rs 5 crore' }),
      Object.freeze({
        from: '2021-04-01',
        above_minor: 5e7 * 100,
        digits: 6,
        cite: 'Notification 78/2020-Central Tax (15 Oct 2020): 6 digits above Rs 5 crore'
      })
    ]),
    /* the e-way bill: CGST Rules 2017 r.138 (s.68 CGST Act). */
    ewb: Object.freeze({
      /* r.138(1): a consignment whose value EXCEEDS Rs 50,000 needs an e-way bill before it moves. The value is the invoice total
         (transaction value plus every tax and cess, r.138(1) Explanation). A State may notify a different limit for movement
         WITHIN that State (r.138(14) proviso): it is passed in by the caller (`state_threshold_minor`), never guessed here. */
      value_threshold_minor: 50000 * 100,
      threshold_cite: 'CGST Rules 2017, r.138(1): consignment value exceeding Rs 50,000',
      /* movements that are not decided by value alone. `always` → required whatever the value (r.138(1) provisos); `by` → who generates it. */
      movements: Object.freeze({
        supply: Object.freeze({ always: false, by: 'consignor', cite: 'r.138(1): supply of goods' }),
        sales_return: Object.freeze({ always: false, by: 'consignor', cite: 'r.138(1): return of goods' }),
        inward_unregistered: Object.freeze({
          always: false,
          by: 'recipient',
          cite: 'r.138(3): inward supply from an unregistered person; the registered recipient generates it'
        }),
        job_work_inter_state: Object.freeze({
          always: true,
          by: 'principal',
          cite: 'r.138(1) proviso: goods sent by a principal to a job worker in another State, whatever the value'
        }),
        handicraft_inter_state: Object.freeze({
          always: true,
          by: 'consignor',
          cite: 'r.138(1) proviso: handicraft goods moved inter-State by a person exempt from registration, whatever the value'
        })
      }),
      /* r.138(10): validity — one day for each 200 km (20 km for an over-dimensional cargo), part of a day counts as a day */
      validity_km_per_day: 200,
      validity_km_per_day_odc: 20,
      max_distance_km: 4000,
      /* the portal's transport-mode codes and subtype / document codes (e-way bill JSON, offline bulk format and API v1.03) */
      modes: Object.freeze({ road: 1, rail: 2, air: 3, ship: 4 }),
      doc_types: Object.freeze({ invoice: 'INV', bill_of_supply: 'BIL', bill_of_entry: 'BOE', delivery_challan: 'CHL', credit_note: 'CNT', other: 'OTH' }),
      sub_supply_types: Object.freeze({ supply: 1, import: 2, export: 3, job_work: 4, own_use: 5, job_work_returns: 6, sales_return: 7, others: 8 }),
      schema: 'NIC e-way bill system, "Generate e-way bill by JSON" (bulk upload format 1.0.0621, the field names of API v1.03)'
    }),
    /* ⭐ v1.73.0 (invoice reader): WHAT THE DOCUMENT MUST BE, as data — read by taxInvoice() below (docs/COUNTRY-STANDARD.md `tax.taxInvoice`). */
    taxInvoice: Object.freeze({
      buyer_identity_from_minor: 5000000 /* Rs 50,000 of TAXABLE value: r.46(e) names an unregistered recipient (name, address, State) from here — this value and above, exactly Rs 50,000.00 included */,
      within_days: 30 /* services: r.47 (30 days from the supply); goods: at or before removal / delivery, s.31(1) */,
      composition_words: 'composition taxable person, not eligible to collect tax on supplies' /* r.5(1)(f): at the top of a composition dealer's bill of supply */,
      cite: 'CGST Act 2017 s.31(1)-(3), s.32(1); CGST Rules 2017 r.46(d) (name, address and GSTIN of a registered recipient), r.46(e) (name, address and State of an unregistered recipient where the taxable value is Rs 50,000 or more), r.46A (invoice-cum-bill of supply), r.47 (services: 30 days), r.49 (bill of supply: name, address and GSTIN of the recipient when registered), r.5(1)(f) (the composition words); letters corrected 12 Nov 2026 (were r.46(e) and r.46(f))'
    }),
    source:
      'CGST Act 2017 + IGST Act 2017 ss.7-8 (intra vs inter-state by place of supply); GSTN e-invoice schema INV-01; the rate menu as the engine has carried it since 2026-09-03'
  });

  /**
   * ⭐ VOUCHER_SERIES (v1.16.0; Athi, 2026-10-02: "Follow the standard") — Tally's voucher types and the prefix of each one's own number series.
   * 'MJ' is the single series for a person's OWN entry of any kind ("as long as we know that it is manual without too much of interpretation");
   * the entry keeps its voucher type beside it as a field.
   */
  const VOUCHER_SERIES_IN = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES_IN = 'MJ';

  /**
   * ⭐ accountExtras(row, group, pack) → the fields of a chart account that are India's own: the Tally group's name, the Schedule III line the ledger lands on (the row's, else its
   * group's) with that line's label and statement ('bs' | 'pl'), and the SAF-T-shaped grouping. chart.accountOf adds these to the neutral fields — the same keys, the same values as ever.
   */
  function accountExtras(r, g, pack) {
    const p = pack || PACK,
      sch3 = r.sch3 || g.sch3;
    const line = p.sch3 && Object.prototype.hasOwnProperty.call(p.sch3, sch3) ? p.sch3[sch3] : null;
    return {
      tally_group: g.name,
      sch3: sch3,
      sch3_line: line ? line.label : null,
      statement: line ? line.st : null,
      term: KIT.termOf(r, g, line),
      saft: { category: g.nature.toUpperCase(), code: sch3 }
    };
  }

  /**
   * ⭐ THE TAX HEADS (b2). The heads, in the order their lines are written (that order keeps India's lines byte-identical), and the ledger each lands on for the
   * output tax a sale charges, the input tax a purchase pays and the reverse-charge tax the buyer owes (null: this head has no reverse-charge ledger).
   * `payHeads` are the heads a statutory payment may name; `optionalHeads` are the ones a summary shows only when they carry an amount.
   */
  const TAX_HEADS = ['cgst', 'sgst', 'igst', 'cess'];
  const TAX_LEDGERS = {
    cgst: { output: 'output_cgst', input: 'input_cgst', rcm: 'rcm_cgst', advance: 'tax_advance_cgst' },
    sgst: { output: 'output_sgst', input: 'input_sgst', rcm: 'rcm_sgst', advance: 'tax_advance_sgst' },
    igst: { output: 'output_igst', input: 'input_igst', rcm: 'rcm_igst', advance: 'tax_advance_igst' },
    cess: { output: 'output_cess', input: 'input_cess', rcm: null, advance: 'tax_advance_cess' }
  };

  /**
   * ⭐ setOff({ output, input }, minor) → { utilised: [{ from, against, amount }], payable, carried } — THE ORDER OF SET-OFF, India's (b3). The balances are handed in as they came and
   * read by `minor` (the core's one amount reader), so the answer is in MINOR units. Moved verbatim from posting.gstSetOff_: CGST Act s.49A / s.49(5) — IGST credit first (→ IGST, CGST,
   * SGST); CGST credit → CGST, then IGST; SGST credit → SGST, then IGST; CGST and SGST never cross; and, v1.16.0, GST Compensation Cess Act s.11(2): cess credit pays ONLY cess, and
   * cess is paid ONLY by cess credit. Reverse-charge tax is never set off (s.49(4), Rule 86(2)): the core pays it in cash and never hands it here.
   */
  function setOff(o, minor) {
    var output = o.output,
      input = o.input;
    var out = {},
      inp = {};
    TAX_HEADS.forEach(function (item) {
      out[item] = minor((output || {})[item]);
      inp[item] = minor((input || {})[item]);
      if (out[item] < 0 || inp[item] < 0)
        throw refuse_('A GST balance is never negative here — pass the credit balance of output and the debit balance of input.');
    });
    var used = [];
    var use = function (from, against) {
      var a = Math.min(inp[from], out[against]);
      if (a > 0) {
        inp[from] -= a;
        out[against] -= a;
        used.push({ from: from, against: against, amount: a });
      }
    };
    use('igst', 'igst');
    use('igst', 'cgst');
    use('igst', 'sgst');
    use('cgst', 'cgst');
    use('cgst', 'igst');
    use('sgst', 'sgst');
    use('sgst', 'igst');
    use('cess', 'cess');
    return { utilised: used, payable: out, carried: inp };
  }
  /** a stored event keeps the type name it was posted under; the core's rule is the neutral one */
  const EVENT_ALIASES = { gst_setoff: 'tax_setoff', gst_payment: 'tax_payment' };
  /** the sentences a refusal says when it has to name this country's own terms */
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: no input credit meets an output tax it may pay (s.49).',
    payHeadUnknown: 'A GST payment is per head — cgst, sgst, igst (and cess).',
    rcmHeadUnknown: 'Reverse-charge tax is paid per head — cgst, sgst, igst.',
    paymentEmpty: 'A GST payment needs a head with an amount (cgst, sgst, igst, cess).',
    rcmNotBuilt: { cess: 'Cess under reverse charge is not built — post it as a manual entry.' },
    /* v1.48.0 (W2-BOOKS): the words a statutory tax PAYMENT is recorded under — the reference the authority gave (India: the challan's CPIN, GST portal
     → PMT-06) and the narration the entry carries. ONE word per country, read by the platform's close & pay (never "challan" typed for another pack). */
    paymentRef: { label: 'Challan number', ask: 'Which challan? Give its number (the CPIN).', hint: 'The CPIN on the challan', narration: 'GST challan' },
    setOffNarration: 'GST set-off',
    /* v1.85.0 (ACC-336 s0) - the authority's own term for the balance a cash payment leaves with it: a TEXT KEY, never typed in code. Source read 9 Nov 2026: GST portal tutorial 'View the Cash balance' (major heads IGST, CGST, SGST/UTGST, CESS). PROPOSED; cb-ux-locale places it on screens, Athi approves. */
    taxAdvance: { label: 'Cash Balance as on date', source: 'https://tutorial.gst.gov.in/userguide/ledgers/View_the_Cash_balance.htm', status: 'confirmed' }
  };

  /** records — Companies Act 2013 s.128(5): books of account kept in good order for not less than EIGHT financial years immediately preceding; CGST Act 2017 s.36:
   *  accounts and records kept 72 months from the due date of the annual return for the year they belong to (longer while an appeal or investigation runs) */
  const RECORDS = {
    years: { standard: 8, gst_months: 72 },
    cite: "Companies Act 2013 s.128(5); CGST Act 2017 s.36 (72 months from the annual return's due date; s.36 proviso: a year after an appeal or investigation ends)"
  };

  /**
   * ⭐ depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — India's law, moved verbatim from posting.depreciationFor (b4). `rows` are the assets of the class
   * ({ id, c (the class row), cost, wdv (opening written-down value), days (in use this year), added (bought this year), proceeds }), amounts in MINOR units; `base` the entity's basis; ctx { method, diy
   * (days in the year) }. Income-tax Act WDV (it_act_wdv): the block rate on the written-down value, an addition put to use under 180 days before the year end takes half the rate (s.32(1)(ii)
   * second proviso), sale proceeds come off the block, the older part first. Companies Act Schedule II (schedule_ii): the useful life, a 5% residual, straight-line or written-down, additions pro rata
   * by days. The class total is the block's for the Income-tax basis, the sum of the assets' for Schedule II; the core adds any rounding drift to the first asset.
   */
  function depreciationCompute(list, base, ctx) {
    var x = { method: ctx.method },
      diy = ctx.diy,
      c = list[0].c,
      total = 0,
      rate = 0,
      per = [];
    var half = function (r) {
      return r.added && r.days < 180;
    };
    if (base.basis === 'it_act_wdv') {
      var O = 0,
        F = 0,
        count = 0,
        S = 0;
      list.forEach(function (item) {
        if (!item.added) O += item.wdv;
        else if (half(item)) count += item.cost;
        else F += item.cost;
        S += item.proceeds;
      });
      var older = O + F,
        left = Math.max(0, older - S),
        halfLeft = Math.max(0, count - Math.max(0, S - older));
      total = Math.round((left * c.it_rate) / 100 + (halfLeft * c.it_rate) / 200);
      rate = !left && halfLeft ? c.it_rate / 2 : c.it_rate;
      per = list.map(function (item) {
        return Math.round(item.added ? (item.cost * c.it_rate) / (half(item) ? 200 : 100) : (item.wdv * c.it_rate) / 100);
      });
    } else {
      var life = c.life,
        res = (base.residual_pct || 0) / 100;
      rate = x.method === 'slm' ? Math.round(((1 - res) / life) * 10000) / 100 : Math.round((1 - Math.pow(res, 1 / life)) * 10000) / 100;
      per = list.map(function (item) {
        var cost = item.cost,
          ch;
        if (x.method === 'slm') {
          if (cost === null) throw refuse_('Schedule II straight-line needs the cost of asset ' + item.id + '.');
          ch = (((cost - cost * res) / life) * item.days) / diy;
          if (item.wdv !== null) ch = Math.min(ch, Math.max(0, item.wdv - cost * res));
        } else {
          ch = (item.wdv !== null ? item.wdv : (cost * item.days) / diy) * (1 - Math.pow(res, 1 / life));
        }
        return Math.round(Number(ch.toPrecision(15)));
      });
      total = per.reduce(function (sum, item) {
        return sum + item;
      }, 0);
    }
    return { total: total, rate: rate, per: per };
  }

  /**
   * ⭐ THE STATEMENTS' FORM (b5) — Schedule III Division I Part I and Ind AS 1 para 32, as the ledger presents them. `lines` is the Schedule III table (the same object as `sch3`), in statement
   * order; `lineOf / labelOf / placed` read and set the statement-line fields of a ledger record (they are India's: `sch3`, `sch3_line`); `taxNetting` names, per head, the output and input ledgers
   * that are netted (s.49 sets credit against output within a head; cess nets within its own head only, s.11(2)) and the roles and names the netted entry takes; a net debit goes to `creditLine`
   * (Other current assets — "Balances with government authorities"), a net credit stays under `payableLine`; `profitLine` takes the year's profit to date; `ownerCapitalBases` are the entity
   * bases whose capital is shown as one account (ICAI final accounts of a non-company); `ageing` is the Schedule III bucket table (Division I, as amended 24 Mar 2021), moved verbatim.
   */
  const GST_PAIRS = [
    ['output_cgst', 'input_cgst', 'cgst', 'CGST'],
    ['output_sgst', 'input_sgst', 'sgst', 'SGST'],
    ['output_igst', 'input_igst', 'igst', 'IGST'],
    ['output_cess', 'input_cess', 'cess', 'Cess']
  ];
  /** SCHEDULE III AGEING — trade receivables: not due · < 6 months · 6 months–1 year · 1–2 years · 2–3 years · > 3 years, each split undisputed / disputed; trade payables: not due · < 1 year · 1–2 · 2–3 · > 3 years. */
  const AGE_RECEIVABLE_IN = [
    ['not_due', null],
    ['lt_6m', [0, 6]],
    ['m6_1y', [6, 12]],
    ['y1_2', [12, 24]],
    ['y2_3', [24, 36]],
    ['gt_3y', [36, null]]
  ];
  const AGE_PAYABLE_IN = [
    ['not_due', null],
    ['lt_1y', [0, 12]],
    ['y1_2', [12, 24]],
    ['y2_3', [24, 36]],
    ['gt_3y', [36, null]]
  ];
  /** the current / non-current `term` of a statement line (a ledger or a group may carry its own, which wins): Companies Act 2013 Schedule III Division I Part I, the Balance Sheet form (Non-current assets / Current assets, Non-current liabilities / Current liabilities) and its General Instructions on what is current. A line that holds both (borrowings, investments) carries NO term — shown unclassified, never guessed. */
  const TERM_CITE_IN = 'Companies Act 2013 Schedule III Division I Part I (Balance Sheet: non-current / current)';
  /**
   * ⭐ THE STATEMENT NOTE (ACC-355, v1.98.0): India's balance sheet carries an AGEING SCHEDULE of trade receivables and of trade payables — Schedule III Division I Part I (as amended 24 Mar 2021),
   * the buckets above, undisputed and disputed apart, counted from the DUE date. A pack that names `statementAgeing` has the note; a pack without it has none (AU and AE: AASB 7 / IFRS 7 para 37
   * ask for an age analysis of what is past due but prescribe no table). `labels` are the column words; the dues screens stay days past due everywhere (FIN-72) and never read this.
   */
  const STATEMENT_AGEING_IN = {
    cite: 'Companies Act 2013 Schedule III Division I Part I, as amended 24 Mar 2021 (trade receivables / trade payables ageing schedule)',
    receivable: {
      title: 'Trade receivables ageing',
      labels: { not_due: 'Not due', lt_6m: 'Less than 6 months', m6_1y: '6 months to 1 year', y1_2: '1 to 2 years', y2_3: '2 to 3 years', gt_3y: 'More than 3 years' }
    },
    payable: {
      title: 'Trade payables ageing',
      labels: { not_due: 'Not due', lt_1y: 'Less than 1 year', y1_2: '1 to 2 years', y2_3: '2 to 3 years', gt_3y: 'More than 3 years' }
    }
  };
  const PRESENTATION = {
    lines: SCH3,
    lineOf: function (a) {
      return a.sch3;
    },
    labelOf: function (a) {
      return a.sch3_line;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { sch3: key });
    },
    taxNetting: GST_PAIRS.map(function (item) {
      return {
        output: item[0],
        input: item[1],
        creditRole: 'gst_credit_' + item[2],
        payableRole: 'gst_payable_' + item[2],
        creditName: 'Balances with government authorities — ' + item[3] + ' credit',
        payableName: 'GST payable — ' + item[3]
      };
    }),
    creditLine: 'other_current_assets',
    payableLine: 'other_current_liabilities',
    profitLine: 'reserves_surplus',
    ownerCapitalBases: ['proprietor', 'partnership'],
    ageing: { receivable: AGE_RECEIVABLE_IN, payable: AGE_PAYABLE_IN },
    termCite: TERM_CITE_IN,
    statementAgeing: STATEMENT_AGEING_IN,
    labels: {
      advancesFromCustomers: 'Advances from customers',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Reserves and surplus',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: 'Capital account',
      openingStock: 'Opening stock',
      closingStock: 'Closing stock'
    }
  };
  /** the payment modes an Indian shop is offered, in order — every id is a key of CHART.paymentModes (tests/country-payments.test.js). A cheque posts when it clears, so it is not offered at the till. */
  const PAYMENTS = Object.freeze([
    Object.freeze({ id: 'cash', label: 'Cash' }),
    Object.freeze({ id: 'bank', label: 'Bank' }),
    Object.freeze({ id: 'upi', label: 'UPI' }),
    Object.freeze({ id: 'card', label: 'Card' })
  ]);
  /** the groups the core reads by KIND: Tally's group codes (loans, cash, bank are used by posting from b6) */
  const CHART = {
    paymentModes: {
      cash: 'cash',
      bank: 'bank',
      upi: 'upi',
      card: 'card',
      cheque: 'bank'
    } /* how a payment mode lands: the REAL account money comes into. A cheque posts only on clearing, into the bank (C3). */,
    kinds: {
      tax: 'duties_taxes',
      stock: 'stock_in_hand',
      cash: 'cash_in_hand',
      bank: 'bank_accounts',
      loans: ['loans_liability', 'secured_loans', 'unsecured_loans', 'bank_od'],
      sales: 'sales_accounts',
      purchases: 'purchase_accounts',
      directIncome: 'direct_incomes',
      directExpense: 'direct_expenses',
      indirectIncome: 'indirect_incomes',
      indirectExpense: 'indirect_expenses'
    }
  };

  /** the words a refusal quotes (b6): the standard behind a rule */
  const CITE = { inventoryFormula: 'AS 2 para 16', lowerOfCostNrv: 'AS 2 para 5' };
  /** the ledger an accrued expense is owed on: wages, salaries and staff welfare (Schedule III: employee benefits expense) are salary payable; the rest are outstanding expenses */
  function accrualPayableFor(a) {
    return a && a.sch3 === 'employee_benefits' ? 'salary_payable' : 'outstanding_expenses';
  }

  /**
   * ⭐ checks.msme(balances, asOf, opt, day) → the open debits older than they may be — ⚠️ FOR A CA TO CONFIRM (spec §12). MSMED Act s.15: a buyer pays a micro/small supplier within the agreed period, never
   * beyond 45 days; IT s.43B(h) disallows the buyer's deduction for dues paid late. Flags every open debit older than min(its credit days, 45) on asOf. Moved verbatim from receivables.msmeFlags (b7);
   * `day` is the core's date reader. Each option is off until the supplier turns it on (null).
   */
  function msmeCheck(bs, asOf, opt, day) {
    var o = opt || {};
    if (!o.on) return null;
    var cap = Number(o.days) > 0 ? Number(o.days) : 45,
      today = day(asOf);
    return ((bs && bs.debits) || [])
      .filter(function (item) {
        return item.balance > 0;
      })
      .map(function (item) {
        var agreed = Math.min(cap, Math.max(0, day(item.due) - day(item.date))),
          age = today - day(item.date);
        return { debit: item.id, party: item.party, age_days: age, limit_days: agreed, beyond: age > agreed };
      })
      .filter(function (item) {
        return item.beyond;
      });
  }


  /**
   * ⭐ EXPORT RULES (b7) — what India's book pack says that is India's: the code book's columns (the Tally group, the Schedule III line, the SAF-T grouping), the tax lines of a SAF-T-shaped file (a GST line:
   * a ledger under Duties & Taxes whose role is output_/input_ + cgst|sgst|igst|cess; CGST and SGST are each HALF the bill's rate) and Tally's import XML (moved verbatim from bookpack.tallyXml;
   * ⚠️ 'not yet run against TallyPrime'). `kit` is what bookpack hands it: { c (the context), pos, codeBook(), billwise, dec, xml, day }.
   */
  const EXPORT = {
    codeBookColumns: ['code', 'role', 'name', 'group', 'tally_group', 'nature', 'statement', 'sch3', 'sch3_line', 'saft_category', 'saft_code'],
    codeBookRow: function (a) {
      return {
        code: a.code,
        role: a.role || '',
        name: a.name,
        group: a.group,
        tally_group: a.tally_group,
        nature: a.nature,
        statement: a.statement,
        sch3: a.sch3,
        sch3_line: a.sch3_line,
        saft_category: a.saft.category,
        saft_code: a.saft.code
      };
    },
    groupName: function (row) {
      return row.tally_group;
    } /* the group name trial_balance.csv prints beside a code */,
    taxScheme: 'GSTIN',
    taxTable: { TaxType: 'GST', Description: 'Goods and Services Tax' },
    taxLine: function (a) {
      var m = /^(output|input)_(cgst|sgst|igst|cess)$/.exec(a.role || '');
      return m && a.group === 'duties_taxes' ? { dir: m[1], code: m[2].toUpperCase() } : null;
    },
    taxPercentage: function (t, rate) {
      var n = Number(rate);
      return t.code === 'CESS' ? null : rate == null || rate === '' || !Number.isFinite(n) ? null : String(t.code === 'IGST' ? n : n / 2);
    },
    taxCodeDescription: function (a) {
      return a.name.replace(/^(Output|Input)\s+/, '');
    },
    tallyXml: function (kit) {
      var c = kit.c,
        pos = kit.pos,
        dp = c.dp,
        P = c.P,
        codeBook = kit.codeBook,
        billwise_ = kit.billwise,
        dec = kit.dec,
        xml_ = kit.xml,
        day_ = kit.day;
      var deb = P.accountOf(c.pack, 'debtors').code,
        cre = P.accountOf(c.pack, 'creditors').code;
      /* Tally: a DEBIT is a negative amount with ISDEEMEDPOSITIVE Yes */
      var amt = function (netDr) {
        return dec(-netDr, dp);
      };
      var partyName = function (id) {
        var p = c.parties[String(id)];
        return p ? p.name + ' (' + (p.party_no || id) + ')' : String(id);
      }; /* an unknown party's ledger is its id — the same name its master gets below */
      var ledgerName = function (a, party) {
        return party && (a.code === deb || a.code === cre) ? partyName(party) : a.name;
      };
      var masters = [];
      codeBook().forEach(function (item) {
        if (item.code === deb || item.code === cre) return;
        var o = (pos.open.accounts[item.code] || { net_minor: 0 }).net_minor;
        masters.push(
          '<TALLYMESSAGE><LEDGER NAME="' +
            xml_(item.name) +
            '" ACTION="Create"><NAME.LIST><NAME>' +
            xml_(item.name) +
            '</NAME><NAME>' +
            xml_(item.code) +
            '</NAME></NAME.LIST>' +
            '<PARENT>' +
            xml_(item.tally_group) +
            '</PARENT><OPENINGBALANCE>' +
            amt(o) +
            '</OPENINGBALANCE></LEDGER></TALLYMESSAGE>'
        );
      });
      Object.keys(c.parties)
        .sort()
        .forEach(function (item) {
          var p = c.parties[item],
            code = p.side === 'supplier' ? cre : deb,
            a = P.accountOf(c.pack, code);
          var o = ((pos.open.parties[code] || {})[item] || { net_minor: 0 }).net_minor,
            gst = (p.tax_ids || []).find(function (entry) {
              return entry.scheme === 'GSTIN';
            });
          masters.push(
            '<TALLYMESSAGE><LEDGER NAME="' +
              xml_(partyName(item)) +
              '" ACTION="Create"><NAME.LIST><NAME>' +
              xml_(partyName(item)) +
              '</NAME></NAME.LIST>' +
              '<PARENT>' +
              xml_(a.tally_group) +
              '</PARENT><ISBILLWISEON>Yes</ISBILLWISEON>' +
              (gst ? '<PARTYGSTIN>' + xml_(gst.value) + '</PARTYGSTIN>' : '') +
              (p.state_code ? '<LEDSTATENAME>' + xml_(p.state_code) + '</LEDSTATENAME>' : '') +
              '<OPENINGBALANCE>' +
              amt(o) +
              '</OPENINGBALANCE></LEDGER></TALLYMESSAGE>'
          );
        });
      /* M7a: no ghost ledgers — a party a voucher names but `parties` does not list still gets its master, under its control account's group */
      c.unknown.forEach(function (item) {
        var code = item.side === 'supplier' ? cre : deb,
          a = P.accountOf(c.pack, code),
          o = ((pos.open.parties[code] || {})[item.party_id] || { net_minor: 0 }).net_minor;
        masters.push(
          '<TALLYMESSAGE><LEDGER NAME="' +
            xml_(partyName(item.party_id)) +
            '" ACTION="Create"><NAME.LIST><NAME>' +
            xml_(partyName(item.party_id)) +
            '</NAME></NAME.LIST>' +
            '<PARENT>' +
            xml_(a.tally_group) +
            '</PARENT><ISBILLWISEON>Yes</ISBILLWISEON><OPENINGBALANCE>' +
            amt(o) +
            '</OPENINGBALANCE></LEDGER></TALLYMESSAGE>'
        );
      });
      var byEntry = Object.create(null),
        order = [];
      c.moves.forEach(function (item) {
        var k = item.jv_no || item.entry_id;
        if (!byEntry[k]) {
          byEntry[k] = [];
          order.push(k);
        }
        byEntry[k].push(item);
      });
      order.sort(function (first, second) {
        var a = byEntry[first][0],
          b = byEntry[second][0];
        return day_(a.date) - day_(b.date) || String(first).localeCompare(String(second));
      });
      var vouchers = order.map(function (item) {
        var list = byEntry[item],
          h = list[0];
        return (
          '<TALLYMESSAGE><VOUCHER VCHTYPE="Journal" ACTION="Create"><DATE>' +
          h.date.replace(/-/g, '') +
          '</DATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>' +
          '<VOUCHERNUMBER>' +
          xml_(item) +
          '</VOUCHERNUMBER>' +
          (h.narration ? '<NARRATION>' + xml_(h.narration) + '</NARRATION>' : '') +
          list
            .map(function (entry) {
              var a = c.acct(entry),
                net = Number(entry.dr_minor || 0) - Number(entry.cr_minor || 0);
              var bills = entry.party && (a.code === deb || a.code === cre) ? billwise_(c, entry, net) : [];
              return (
                '<ALLLEDGERENTRIES.LIST><LEDGERNAME>' +
                xml_(ledgerName(a, entry.party)) +
                '</LEDGERNAME><ISDEEMEDPOSITIVE>' +
                (net > 0 ? 'Yes' : 'No') +
                '</ISDEEMEDPOSITIVE>' +
                '<AMOUNT>' +
                amt(net) +
                '</AMOUNT>' +
                bills
                  .map(function (element) {
                    return (
                      '<BILLALLOCATIONS.LIST><NAME>' +
                      xml_(element.name) +
                      '</NAME><BILLTYPE>' +
                      element.type +
                      '</BILLTYPE><AMOUNT>' +
                      amt(element.minor) +
                      '</AMOUNT></BILLALLOCATIONS.LIST>'
                    );
                  })
                  .join('') +
                '</ALLLEDGERENTRIES.LIST>'
              );
            })
            .join('') +
          '</VOUCHER></TALLYMESSAGE>'
        );
      });
      var e = c.x.entity || {};
      return (
        '<?xml version="1.0" encoding="UTF-8"?>\r\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>' +
        '<REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>' +
        xml_(e.name || '') +
        '</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>' +
        '<REQUESTDATA>\r\n' +
        masters.concat(vouchers).join('\r\n') +
        '\r\n</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\r\n'
      );
    }
  };

  /** the fiscal year: April to March, written '2026-27' */
  const FISCAL_YEAR = { startMonth: 4, label: 'split' };

  /**
   * v1.45.0 (FX1) — FOREIGN CURRENCY: the rate the TAX value of a foreign-currency supply uses, and the accounting standard the books follow. A rate is evidence the
   * owner enters or imports (source + date on every entry that used it) — the pack names WHICH rate the law wants, never a number.
   */
  const FX_IN = {
    standard:
      'Ind AS 21 / AS 11: a foreign-currency transaction at the spot rate of its date; monetary items at the closing rate; differences to profit or loss',
    tax_rate_source: 'official',
    tax_rate_rule:
      'CGST Rules r.34: goods at the rate notified by CBIC under s.14 Customs Act on the time of supply; services at the RBI reference rate (GAAP)',
    official_name: 'CBIC customs exchange rate notification'
  };

  /**
   * ⭐ THE PACK. The first block is the shape accounts-packs.PACKS.IN has always had (the chart rows keep their top-level names because
   * withAccounts and every caller read them there); the rest is the regulation contract (regulation.js). One object, one source.
   */
  /**
   * ⭐ taxInvoice(total_minor, { buyer_registered, seller_reg, taxable_minor, taxable_lines, exempt_lines }) → what the document for this supply must be,
   * read from TAX_IN.taxInvoice (CGST Act s.31 · s.32; CGST Rules r.46 · r.46A · r.47 · r.49 · r.5(1)(f)):
   *   { required, kind: 'tax' | 'combined' | 'supply' | null, buyer_tax_id, buyer_identity, buyer_needs[], buyer_why, must[], why, cite, status? }
   *   kind 'tax'       a registered regular seller, a taxable supply — r.46
   *        'combined'  the same seller, taxable AND exempted lines on ONE document to an UNREGISTERED person: "invoice-cum-bill of supply" — r.46A
   *        'supply'    every line exempted (r.49), or a composition seller (s.31(3)(c); the words of r.5(1)(f) go at the top)
   *        null        an unregistered seller issues no tax invoice and collects no tax — s.32(1): a plain bill
   *   buyer_tax_id     the recipient's name, address and GSTIN go on it — r.46(d), a registered recipient (r.49 asks the same of a bill of supply, only when the recipient is registered)
   *   buyer_identity   the recipient's name, address and State go on it — r.46(e), an unregistered recipient, taxable value Rs 50,000 or more
   * ⚠️ r.46A names an UNREGISTERED recipient only. Taxable and exempt lines to a REGISTERED recipient answer 'tax' and SAY the exempt lines ride on it,
   *    status 'CA to confirm' — one document or two is the CA's call, never decided here.
   */
  function taxInvoice(totalMinor, opt) {
    var t = TAX_IN.taxInvoice,
      o = opt || {};
    var reg = String(o.seller_reg || 'regular')
      .trim()
      .toLowerCase();
    var base = { required: true, kind: 'tax', buyer_tax_id: false, buyer_identity: false, buyer_needs: [], buyer_why: null, must: [], why: null, cite: t.cite };
    if (reg === 'composition')
      return Object.assign(
        base,
        {
          required: false,
          kind: 'supply',
          must: [t.composition_words],
          why: 'Composition dealer: a bill of supply, never a tax invoice; no tax is collected (s.31(3)(c), s.10(4); r.49) — the words "' + t.composition_words + '" go at the top (r.5(1)(f)).'
        },
        supplyBuyerRule_(!!o.buyer_registered)
      );
    if (reg === 'unregistered')
      return Object.assign(base, { required: false, kind: null, why: 'A person who is not registered issues no tax invoice and collects no tax (s.32(1)).' });
    var taxable = Number(o.taxable_lines) || 0,
      exempt = Number(o.exempt_lines) || 0,
      registered = !!o.buyer_registered;
    if (!taxable && exempt) return Object.assign(base, { required: false, kind: 'supply', why: 'Every line is an exempted supply: a bill of supply (r.49).' }, supplyBuyerRule_(registered));
    if (!registered && taxable && exempt)
      return Object.assign(
        base,
        { kind: 'combined', why: 'Taxable and exempted lines to an unregistered person on one document: an invoice-cum-bill of supply (r.46A).' },
        buyerRule_(t, o, registered)
      );
    var out = Object.assign(base, buyerRule_(t, o, registered));
    if (registered && exempt) {
      out.why = 'Exempted lines ride on this tax invoice to a registered recipient; r.46A covers an unregistered recipient only — one document or two is for the CA to say.';
      out.status = 'CA to confirm';
    }
    return out;
  }
  /** r.49 (bill of supply): the recipient's name, address and GSTIN go on it ONLY when the recipient is registered — a recipient who is not registered, or a buyer NOT STATED (the engine reads an absent buyer as not registered, an older state of this reader: a later item), is asked for nothing, so a GSTIN is never invented */
  function supplyBuyerRule_(registered) {
    if (!registered) return {};
    return { buyer_tax_id: true, buyer_needs: ['name', 'address', 'tax_id'], buyer_why: "The recipient's name, address and GSTIN go on a bill of supply to a registered person (r.49)." };
  }
  /** who the paper must name: a registered recipient's name, address and GSTIN (r.46(d); r.49 for a bill of supply); an unregistered one's name, address and State from Rs 50,000 taxable (r.46(e)) */
  function buyerRule_(taxRules, options, registered) {
    if (registered)
      return {
        buyer_tax_id: true,
        buyer_needs: ['name', 'address', 'tax_id'],
        buyer_why: "The recipient's name, address and GSTIN go on a tax invoice to a registered person (r.46(d)).",
        /* R6-02: r.46(g) asks the HSN code of every line; the digit count is einvoice.hsnDigitsFor (Notification 78/2020-CT, the pack's cite; 79/2020-CT, named by the CBIC page, unread). The B2C relief is unread, so it is asked of a registered recipient only. */
        hsn_needed: true,
        hsn_why: 'no HSN (or SAC) code, or too few digits: a tax invoice to a registered person carries the code of every line (CGST Rules r.46(g))'
      };
    /* an ABSENT taxable amount is not 'under Rs 50,000' (no value = failure, Athi 21 Nov; TAX-ZERO-SWEEP): the identity is asked, the cautious side of r.46(e); only a stated amount below the line passes */
    var stated = options.taxable_minor != null && options.taxable_minor !== '' && isFinite(Number(options.taxable_minor)),
      over = !stated || Number(options.taxable_minor) >= taxRules.buyer_identity_from_minor;
    if (!over) return { buyer_needs: [], buyer_why: null };
    return {
      buyer_identity: true,
      buyer_needs: ['name', 'address', 'state'],
      buyer_why: 'From Rs 50,000 of taxable value a tax invoice to an unregistered person names the recipient, their address and State (r.46(e)).'
    };
  }

  /* ⭐ IN pack 1.1.0 (21 Nov 2026): the members that are NEW in this version. Pack 1.0.0 stays registered exactly as it was written, so a book stamped 1.0.0 resolves and reads as filed. */
  const KIND_RULES_1_1 = {
  /* ⭐ SUPPLY KIND (AE-F-11, 21 Nov 2026): why a 0% line is 0, as the pack's own table: the three words GSTR-1 Table 8 and GSTR-3B 3.1(c) / (e) already read (`nil_kind` on a slab saved
     before this is read as the same word, one to one). Zero-rated (export / SEZ) stays a fact of the DOCUMENT, not a line kind. `credit` false is the flag the input-tax note reads;
     the apportionment itself is the shop's CA's (the rule is unread here). Table and box names are the forms' own; no Act section is cited (unread). */
  supplyKinds: Object.freeze({
    nil: Object.freeze({ id: 'nil', name: 'Nil-rated supply', short: 'Nil-rated', rate: 0, credit: false, why: 'Nil-rated: no GST is charged on this line. It is filed under nil-rated supplies (GSTR-1 Table 8, GSTR-3B 3.1(c)).', cite: 'GSTR-1 Table 8 · GSTR-3B 3.1(c) (the forms; Act section unread)' }),
    exempt: Object.freeze({ id: 'exempt', name: 'Exempt supply', short: 'Exempt', rate: 0, credit: false, why: 'Exempt: no GST is charged on this line. It is filed under exempted supplies (GSTR-1 Table 8, GSTR-3B 3.1(c)).', cite: 'GSTR-1 Table 8 · GSTR-3B 3.1(c) (the forms; Act section unread)' }),
    non_gst: Object.freeze({ id: 'non_gst', name: 'Non-GST supply', short: 'Non-GST', rate: 0, credit: false, why: 'Outside GST: no GST is charged on this line. It is filed under non-GST supplies (GSTR-1 Table 8, GSTR-3B 3.1(e)).', cite: 'GSTR-1 Table 8 · GSTR-3B 3.1(e) (the forms; Act section unread)' })
  }),
  /* ⭐ WHAT AN UNANSWERED 0% LINE IS (Athi 21 Nov 2026, Q2: ASK THE OWNER). DATED: a document dated up to `to` reads as it was first filed (an unanswered 0% line is nil-rated, the old default);
     from 2027-01-01 it waits for the owner's answer and is filed in no Table 8 / 3.1(c) row, but NAMED in the return (`unanswered`) and in the accounts note. Read by tax-packs.rowAsOf only.
     The effective date is the pack's data: cb-country confirms it before the engine tag. */
  zero_kind_rule: Object.freeze([
    Object.freeze({ from: '2017-07-01', to: '2026-12-31', unanswered: 'nil' }),
    Object.freeze({ from: '2027-01-01', to: null, unanswered: 'ask' })
  ]),
  unknownKind: KIT.unknownKind({
    name: 'Sale at 0% with no kind',
    kinds: ['nil', 'exempt', 'non_gst'],
    boxes: ['Table 8', '3.1(c)', '3.1(e)'],
    ask: 'Is this sale nil-rated, exempt or outside GST?',
    why: 'A sale at 0% that names no kind is filed in no nil-rated, exempt or non-GST row until you say which it is. We never assume nil-rated: the owner answers.',
    cite: 'GSTR-1 Table 8 · GSTR-3B 3.1(c) and 3.1(e) (the forms)'
  })
  };
  const TAX_IN_1_1 = Object.freeze(Object.assign({}, TAX_IN, KIND_RULES_1_1));

  const PACK_1_0 = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title
       v1.73.0: `combined` (r.46A) and `held` (a bill saved while it could not be a tax invoice: no rate on a line, the shop's details at odds, the buyer
       not named — the words the counter printed since M41, now the pack's) */
    slip: Object.freeze({
      'langs': ['en'],
      'titles': {
        'tax': { 'en': 'Tax invoice' },
        'supply': { 'en': 'Bill of supply' },
        'combined': { 'en': 'Invoice-cum-bill of supply' },
        'credit_note': { 'en': 'Credit note' },
        'held': { 'en': 'Bill — not a tax invoice' },
        'plain': { 'en': 'Cash memo' }
      },
      'cite': 'CGST Rule 53 (credit note) · CGST Rules 46 (tax invoice) · 46A (invoice-cum-bill of supply) · 49 (bill of supply)'
    }),
    id: 'IN',
    version: '1.0.0',
    name: 'India · GST',
    verified: true,
    country: 'IN',
    basis: "Tally's 28 predefined groups · Schedule III Division I",
    currency: 'INR',
    fy_start_month: FISCAL_YEAR.startMonth,
    sch3: SCH3,
    groups: GROUPS_IN,
    ledgers: LEDGERS_IN,
    expense_classes: EXPENSE_CLASSES_IN,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'indirect_expenses', sch3: 'employee_benefits' }],
    income_classes: INCOME_CLASSES_IN,
    asset_classes: ASSET_CLASSES_IN,
    entity_bases: ENTITY_BASES_IN,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    payments: PAYMENTS /* v1.90.0: the tenders a shop here is offered, ids of chart.paymentModes */,
    depreciation: { assetClasses: ASSET_CLASSES_IN, entityBases: ENTITY_BASES_IN, compute: depreciationCompute },
    checks: { msme: msmeCheck },
    bank: BANK,
    export: EXPORT,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    taxInvoice: taxInvoice /* v1.73.0: what the document must be (r.46 · 46A · 49) — read by invoice.build */,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: ['cess'],
    taxLedgers: TAX_LEDGERS,
    rcmSettlement:
      'cash' /* v1.48.1: reverse-charge tax is paid in CASH, never set off against credit (s.49(4), Rule 86(2)) — the core's `rcm` option is this rule */,
    voucherSeries: VOUCHER_SERIES_IN,
    manualSeries: MANUAL_SERIES_IN,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX_IN,
    fx: FX_IN,
    /* v1.48.0 (W2-BOOKS): how long the law keeps the books — read by the platform's book packs (delete_after) and screens; was a typed 8 in the api */
    records: RECORDS,
    retentionYears: 8 /* Companies Act 2013 s.128(5): eight financial years */,
    /* v1.42.0 (CS2): the country's own locale (BCP 47 format tag, the languages offered, the usual currency — the row CBLocale.REGIONS.IN carried) and its IANA zones (one: the
     Country setup step sets identities.timezone from it without asking; a multi-zone country asks). docs/COUNTRY-STANDARD.md A1 `locale`, A3 `timeZones`. */
    locale: { format: 'en-IN', langs: ['en', 'hi', 'ta', 'te', 'bn', 'mr', 'gu', 'kn', 'ml', 'pa'], cur: ['INR'] },
    timeZones: ['Asia/Kolkata'],
    /* v1.68.0 (move-in W1.11, DECISIONS 2026-10-18:83): no `moveIn` map yet, but the lanes that carry NO tax (contacts · items without a tax field) may move in;
     every lane with a tax code stays refused until the IN map exists. Read through country.moveInFor().noTax; the api decides which lanes carry no tax. */
    moveInNoTax: true,
    /* v1.41.0 (CPS1): what this pack LEAVES OUT and why, in its own words — read by tools/country-matrix.cjs (docs/COUNTRY-STANDARD.md A10); a key names a member of the standard */
    scope: {
      out: {
        'tax.standard_rate': 'GST is slab-rated — the rate menu IS the law; there is no one standard rate (the sample cart bills at the highest slab)',
        'tax.supplyKinds': "a line's rate comes from its HSN slab (the tax-slab engine), not from a supply kind named on the line",
        supplyKindOf: 'the same: the slab decides, by HSN code (tax-slab.resolve)',
        payroll: 'no payroll engine exists yet; PF · ESI · TDS on salary are named here so they are not forgotten'
      },
      partial: {}
    }
  };
  /* the registered pack is the latest; `previous` lists the versions kept so a book stamped with one still resolves (regulation.builtIns_ registers them first). ⭐ 1.1.1 (RC11, 28 Nov 2026): `ageingSets` — extra NAMED ageing definitions the ledger ages by (msme: days since the BILL date, the 45-day rule); 1.1.0 stays as written */
  const SCOPE_1_1 = { out: Object.assign({}, PACK_1_0.scope.out), partial: {} };
  delete SCOPE_1_1.out['tax.supplyKinds'];
  const PACK_1_1 = Object.assign({}, PACK_1_0, { version: '1.1.0', tax: TAX_IN_1_1, scope: SCOPE_1_1, moveIn: MOVE_IN_MAP.moveIn(TAX_IN_1_1.supplyKinds) /* AL-F-02: Tally / Zoho tax codes → GST rate or supply kind; pack 1.0.0 stays as written, without it */, previous: Object.freeze([PACK_1_0]) });
  const PACK = Object.assign({}, PACK_1_1, { version: '1.1.1', ageingSets: { msme: { title: 'MSME (45-day)', basis: 'bill', cite: 'MSMED Act 2006 s.15 (buyer pays within the agreed period, never beyond 45 days); Income-tax Act s.43B(h)', buckets: [['0_30', [null, 30]], ['31_45', [31, 45]], ['46_60', [46, 60]], ['60_plus', [61, null]]] } }, previous: Object.freeze([PACK_1_0, PACK_1_1]) });

  /* ⭐ IN pack 1.1.2 (1 Dec 2026, REQ-DEPRECIATION-METHOD): 1.1.1 stays as written in `previous`; a company's depreciation declares that the OWNER chooses slm or wdv (no default). The arithmetic is 1.1.1's compute. */ const PACK_1_1_2 = KIT.methodVersion(PACK, '1.1.2', { base: { owner_must_choose: true, source: 'Companies Act 2013 Schedule II, straight-line or written-down value (section numbers NOT verified: official text not read)', source_status: 'unverified', from: null } });
  /* ⭐ IN pack 1.1.3 (11 Dec 2026, ACC-514; Athi 11 Dec, ATHI-DECISIONS): `tax.default_rate` = the rate a new sales invoice or bill STARTS on for a GST-registered shop (the owner may set another; an item's own rate always wins). It is a starting CONVENTION, not a statutory rate: India has no one standard rate (so `standard_rate` stays absent and nothing is stamped on a new product); 18 is the common slab ('18% standard', 56th GST Council, 3 Sep 2025, from 22 Sep 2025, the same primary source as the rate_menu rows). It must be a member of the rate menu in force (guard: tests/in-default-rate.test.js). `default_rate_on_bill: supplier_number` = a typed or picked BILL starts on it only when the supplier's tax number is on file (Athi 11 Dec); otherwise the box starts on No GST, because a bill's tax is claimed as input credit. 1.1.2 stays as written in `previous`. */ const PACK_1_1_3 = Object.assign({}, PACK_1_1_2, { version: '1.1.3', tax: Object.freeze(Object.assign({}, PACK_1_1_2.tax, { default_rate: 18, default_rate_cite: '56th GST Council (3 Sep 2025): 5% merit, 18% standard, 40% de-merit, from 22 Sep 2025 (Notification 9/2025-Central Tax (Rate)); a starting convention for a new document, not a rate the law fixes', default_rate_from: '2026-12-11', default_rate_on_bill: 'supplier_number' })), previous: Object.freeze((PACK_1_1_2.previous || []).concat([PACK_1_1_2])) }); /* ⭐ IN pack 1.1.4 (14 Dec 2026, IN-new-5): the filing period is ASKED (returns.periodChoices) and the quarterly turnover limit is a dated row: src/reg-in-filing.js; 1.1.3 stays as written in `previous` */ const PACK_1_1_4 = Object.assign({}, PACK_1_1_3, ((root && root.CBRegINFiling) || (typeof require === 'function' ? require('./reg-in-filing') : null)).next(PACK_1_1_3));
  /* ⭐ IN pack 1.1.5 (23 Dec 2026, legalforms-1223): 1.1.4 stays as written in `previous`; the one new member is legalForms (asked at Country setup). Every value is a key of entity_bases (guard: tests/legal-forms.test.js). */
  const LEGAL_FORMS_IN = Object.freeze([{ value: 'proprietor', label: 'Proprietorship (one owner)' }, { value: 'partnership', label: 'Partnership firm' }, { value: 'llp', label: 'LLP (limited liability partnership)' }, { value: 'company', label: 'Company (Private or Public Limited)' }, { value: 'huf', label: 'HUF (Hindu undivided family)' }, { value: 'trust', label: 'Trust' }].map(Object.freeze));
  const EXPORTS = Object.assign({}, PACK_1_1_4, { version: '1.1.5', legalForms: LEGAL_FORMS_IN, previous: Object.freeze(PACK_1_1_4.previous.concat([PACK_1_1_4])) });
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegIN. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegIN = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.98.0 · reg-au-movein · sha256 d7e729a109ab07919f92f8391ed9d6bcf3b9450b51991d911917e5198e2832ae — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-au-movein. Edited ONLY in chitbridge-engines/src/reg-au-movein.js; every platform adopts a released version of it. */
/*
 * OWNS      Australia's move-in map for the regulation pack: where a Xero or QuickBooks Online account type lands in the chart (a group key), which of their system accounts is one of our role ledgers, and which of their tax codes is which GST supply kind. DATA and three small readers (groupFor, roleFor, supplyKindFor); guesses nothing.
 * CALLED BY reg-au.js (pack.moveIn: read by the api's move-in importer, lib/move-in). Moved out of reg-au.js with the one change that the GST supply kinds are handed in. (v1.98.0 file-size ceiling)
 * FLOW      reg-au.js requires this file ──▶ moveIn(TAX_AU.supplyKinds) ──▶ pack.moveIn
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note Australia's Xero / QBO move-in map, moved out of reg-au.js with no change of data.
  /**
   * ⭐ MOVE IN FROM XERO / QUICKBOOKS ONLINE (IM1, v1.38.0) — THE MAPPING TABLE, IN ONE PLACE, AS DATA. An Australian practice exports a client's
   * books and ChitBridge takes them in; this is where THEIR account type lands in OUR chart (a group key of GROUPS_AU), which of their system accounts
   * IS one of our role ledgers (debtors · creditors · the GST account), and which of their tax codes is which of our three supply kinds (TAX_AU.supplyKinds).
   * Sources: the Xero Accounting OpenAPI `Account.Type` / `SystemAccount` enums and the AU default tax types (developer.xero.com › Types and Codes); the
   * QBO `Account.AccountType` list (developer.intuit.com › AccountList report) and the AU GST codes (Simpler GST and the detailed list) — research record
   * chitbridge-web docs/research/XERO-QBO-EXPORTS-2026-10.md (IM0). The importer (api lib/move-in) reads this and guesses nothing of its own.
   *   groupFor(source, type)         → the group key, or null (a type with no home here — the row is SKIPPED and said, never guessed)
   *   roleFor(source, systemOrType)  → the role ledger their control account IS (Xero SystemAccount DEBTORS → 'debtors'; QBO type AccountsReceivable → 'debtors'), or null
   *   supplyKindFor(source, code)    → the supply-kind row (taxable · gst_free · input_taxed), null when the code means "no GST applies and nothing is reported"
   *                                    (BAS Excluded · Out of Scope · GST on Imports: not a supply kind — the line carries no tax and the importer says so), or
   *                                    undefined when the code is not one this table knows (the person picks)
   * ⚠️ A QBO Simpler-GST file carries `GST` · `GST free` · `Out of Scope` only; the detailed list is here too so an older file reads. Names are matched
   *    case- and space-insensitively; Xero's TaxType CODES (OUTPUT, INPUT …) and its display NAMES (GST on Income …) both resolve.
   */
  const MOVE_IN_XERO = {
    accountTypes: {
      BANK: 'bank_accounts',
      CURRENT: 'current_assets',
      CURRLIAB: 'current_liabilities',
      DEPRECIATN: 'non_current_assets',
      DIRECTCOSTS: 'cost_of_sales',
      EQUITY: 'equity',
      EXPENSE: 'operating_expenses',
      FIXED: 'non_current_assets',
      INVENTORY: 'inventory',
      LIABILITY: 'current_liabilities',
      NONCURRENT: 'non_current_assets',
      OTHERINCOME: 'other_income',
      OVERHEADS: 'operating_expenses',
      PREPAYMENT: 'advances',
      REVENUE: 'sales',
      SALES: 'sales',
      TERMLIAB: 'non_current_liabilities',
      PAYG: 'gst_and_statutory'
    },
    /* Xero SystemAccount → the role ledger it IS. GST: Xero keeps ONE net GST account; its balance lands on GST collected (BAS 1A) and the importer says so. */
    systemAccounts: {
      DEBTORS: 'debtors',
      CREDITORS: 'creditors',
      GST: 'gst_collected',
      RETAINEDEARNINGS: 'retained',
      ROUNDING: 'round_off',
      WAGEPAYABLES: 'wages_payable'
    },
    /* TaxType code or display name → supply kind id; null = no GST and not reported (not a supply kind) */
    taxCodes: {
      OUTPUT: 'taxable',
      INPUT: 'taxable',
      'GST ON INCOME': 'taxable',
      'GST ON EXPENSES': 'taxable',
      'GST ON CAPITAL': 'taxable',
      CAPEXINPUT: 'taxable',
      EXEMPTOUTPUT: 'gst_free',
      EXEMPTEXPENSES: 'gst_free',
      EXEMPTCAPITAL: 'gst_free',
      EXEMPTEXPORT: 'gst_free',
      'GST FREE INCOME': 'gst_free',
      'GST FREE EXPENSES': 'gst_free',
      'GST FREE CAPITAL': 'gst_free',
      'GST FREE EXPORTS': 'gst_free',
      INPUTTAXED: 'input_taxed',
      'INPUT TAXED': 'input_taxed',
      BASEXCLUDED: null,
      'BAS EXCLUDED': null,
      GSTONIMPORTS: null,
      'GST ON IMPORTS': null
    },
    cite: 'developer.xero.com › Types and Codes (Account types, System accounts, AU tax types); XeroAPI OpenAPI Account.Type / SystemAccount'
  };
  const MOVE_IN_QBO = {
    accountTypes: {
      BANK: 'bank_accounts',
      ACCOUNTSRECEIVABLE: 'trade_debtors',
      OTHERCURRENTASSET: 'current_assets',
      FIXEDASSET: 'non_current_assets',
      OTHERASSET: 'non_current_assets',
      ACCOUNTSPAYABLE: 'trade_creditors',
      CREDITCARD: 'current_liabilities',
      OTHERCURRENTLIABILITY: 'current_liabilities',
      LONGTERMLIABILITY: 'non_current_liabilities',
      EQUITY: 'equity',
      INCOME: 'sales',
      OTHERINCOME: 'other_income',
      COSTOFGOODSSOLD: 'cost_of_sales',
      EXPENSE: 'operating_expenses',
      OTHEREXPENSE: 'operating_expenses'
      /* the Account List report writes the type with spaces ("Accounts receivable (A/R)", "Other Current Assets"): normalised to the keys above by typeKey_ */
    },
    /* a QBO TYPE that IS one of our role ledgers (QBO has no SystemAccount flag; the type says it) */
    systemAccounts: { ACCOUNTSRECEIVABLE: 'debtors', ACCOUNTSPAYABLE: 'creditors' },
    taxCodes: {
      GST: 'taxable',
      'GST ON CAPITAL': 'taxable',
      'GST ON NON-CAPITAL': 'taxable',
      'GST ON NONCAPITAL': 'taxable',
      'GST FREE': 'gst_free',
      'GST-FREE': 'gst_free',
      'GST FREE EXPORT': 'gst_free',
      'GST-FREE CAPITAL': 'gst_free',
      'GST FREE CAPITAL': 'gst_free',
      'GST-FREE NON-CAPITAL': 'gst_free',
      'GST FREE NON-CAPITAL': 'gst_free',
      'INPUT TAX': 'input_taxed',
      'INPUT TAXED': 'input_taxed',
      'OUT OF SCOPE': null
    },
    cite: 'developer.intuit.com › AccountList report account_type values; Intuit AU "Setting up GST" (detailed codes) and "Simpler GST" (GST · GST Free · Out of Scope)'
  };
  const MOVE_IN_SOURCES = { xero: MOVE_IN_XERO, qbo: MOVE_IN_QBO };
  /** "Accounts receivable (A/R)" · "Other Current Liability" · "ACCPAY" → one key: letters and digits only, upper case, the bracketed part dropped */
  function typeKey_(s) {
    return String(s == null ? '' : s)
      .replace(/\([^)]*\)/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '');
  }
  /** the QBO Account List report writes the PLURAL ("Other Current Assets", "Fixed Assets", "Expenses", "Other Current Liabilities"); the API enum is singular — one key for both (v1.38.1) */
  function singular_(text) {
    return text.replace(/IES$/, 'Y').replace(/S$/, '');
  }
  function lookup_(table, k) {
    if (Object.prototype.hasOwnProperty.call(table, k)) return table[k];
    var s = singular_(k);
    return s !== k && Object.prototype.hasOwnProperty.call(table, s) ? table[s] : null;
  }
  function codeKey_(s) {
    return String(s == null ? '' : s)
      .toUpperCase()
      .replace(/\s+/g, ' ')
      .trim();
  }
  function sourceOf_(source) {
    var k = String(source == null ? '' : source)
      .trim()
      .toLowerCase();
    return Object.prototype.hasOwnProperty.call(MOVE_IN_SOURCES, k) ? MOVE_IN_SOURCES[k] : null;
  }
  function groupFor(source, type) {
    var s = sourceOf_(source);
    return s ? lookup_(s.accountTypes, typeKey_(type)) : null;
  }
  function roleFor(source, sys) {
    var s = sourceOf_(source);
    return s ? lookup_(s.systemAccounts, typeKey_(sys)) : null;
  }
  function supplyKindFor(source, code, supplyKinds) {
    var s = sourceOf_(source);
    if (!s) return undefined;
    var text = codeKey_(code),
      k2 = text.replace(/-/g, ' ');
    var t = s.taxCodes;
    var id = Object.prototype.hasOwnProperty.call(t, text) ? t[text] : Object.prototype.hasOwnProperty.call(t, k2) ? t[k2] : undefined;
    if (id === undefined) return undefined;
    return id === null ? null : supplyKinds[id];
  }
  /** the move-in map as the pack carries it (`moveIn`): the tables and readers, with the GST supply kinds (TAX_AU.supplyKinds) the tax codes resolve to */
  function moveIn(supplyKinds) {
    return {
    sources: Object.keys(MOVE_IN_SOURCES),
    xero: MOVE_IN_XERO,
    qbo: MOVE_IN_QBO,
    groupFor: groupFor,
    roleFor: roleFor,
    supplyKindFor: function (source, code) {
      return supplyKindFor(source, code, supplyKinds);
    },
    cite: 'chitbridge-web docs/research/XERO-QBO-EXPORTS-2026-10.md (IM0, official sources only)'
    };
  }


  var EXPORTS = { moveIn: moveIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUMoveIn (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUMoveIn = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.15 · reg-au-adjust · sha256 d412c3239b8b320b5028ef3dbaec659d51eb45713ec2d89c6d32a24cb4ddbb2a — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-adjust.js — Australia's GST adjustment members of the regulation pack (AU 1.0.1) and the BAS label readers; edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-country
 * RISK      money
 * COUNTRY   AU
 * OWNS      Australia's GST ADJUSTMENTS for the regulation pack: the members AU pack 1.0.1 adds to 1.0.0 (tax.badDebt, returns.adjustments, the adjustment-note wording) and the two readers bas() uses to put a tagged adjustment at its BAS label
 * CALLED BY reg-au.js (overlay → the 1.0.1 pack; tallyAdjustment · adjustedLabels inside bas()). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds PACK_1_0 exactly as written ──▶ overlay(PACK_1_0) ──▶ the 1.0.1 members; bas() rows tagged adj:'adjustment' ──▶ tallyAdjustment ──▶ adjustedLabels ──▶ 1A / 1B
 * CARD      14-accounting/README
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note ACC-417 / ACC-418 / CTRY-151 (cb-country AU-RULES-UNSURE-2026-11-28 rules 1 and 2; Athi's yes, 28 Nov 2026). Pure.
  /**
   * overlay(pack10) → { tax, returns }: the members NEW in AU 1.0.1, over 1.0.0 which stays registered exactly as it was written (a book stamped 1.0.0 resolves and reads and posts as filed; the IN 1.1.0 way).
   *   tax.badDebt: a write-off of a taxable supply is a DECREASING adjustment (GST Act 1999 s.21-5(1)) of the GST actually charged on the invoice written off (its own tax lines, pro rata for a part), never a flat 1/11; its recovery an INCREASING one (s.21-10);
   *                never on cash basis (s.21-5(2)). The posting engine reads this row: no row, no tax line.
   *   returns.adjustments.events: the entry types whose tax is an ADJUSTMENT; a return reads a decreasing one at 1B and an increasing one at 1A (s.17-10; the ATO label page is a search excerpt, live page 403).
   *   tax.adjustmentNote.directions: wording only (a discount: the supplier decreases, the recipient increases).
   */
  function members(pack10) {
    var note = pack10.tax.adjustmentNote;
    return {
      tax: Object.freeze(
        Object.assign({}, pack10.tax, {
          badDebt: Object.freeze({
            head: 'gst',
            cite: 'GST Act 1999 s.21-5(1), (2) and s.21-10; GSTR 2000/2 (ATO search excerpt, page not read). The amount is the GST actually charged on the invoice (Athi, 28 Nov 2026), pro rata for a part; the Act text says 1/11 and Division 136 (mixed supplies) was not read',
            status: 'unconfirmed'
          }),
          adjustmentNote: Object.freeze(
            Object.assign({}, note, {
              directions: Object.freeze({
                increase: 'Price rise: the supplier has an increasing adjustment (s.29-20(1)); the recipient a decreasing adjustment, once it holds the note (s.29-20(3))',
                decrease: 'Price fall or discount: the supplier has a decreasing adjustment (s.29-20(3)); the recipient an increasing adjustment (s.29-20(1))'
              })
            })
          )
        })
      ),
      returns: Object.assign({}, pack10.returns, {
        adjustments: Object.freeze({
          events: Object.freeze(['return', 'credit_note', 'purchase_return', 'write_off', 'write_off_recovery']),
          cite: 'GST Act 1999 s.17-10, s.19-10, s.19-55, s.21-5, s.21-10; ato.gov.au › Making adjustments (search excerpt, live page 403)',
          status: 'unconfirmed'
        })
      })
    };
  }
  /**
   * overlay(pack10) → what the pack ships. 1138 (GATE-2, Athi 28 Nov 2026: a tax rule whose source was not read does not enter a batch): the ATO labels page answered 403, so NO return, credit note
   * or write-off is read as a GST adjustment and no bad-debt GST line is posted: events [] (splitAdjustments returns at once, no row is tagged, 1A / 1B / G1 and every drill read as on main) and tax.badDebt
   * absent (a write-off posts whole to bad debts, as on main). members() above keeps the full rules, tested, for 1141 once the ATO page is read: ship members(pack10) instead of this.
   */
  function overlay(pack10) {
    var full = members(pack10), tax = Object.assign({}, full.tax);
    delete tax.badDebt;
    return {
      tax: Object.freeze(tax),
      returns: Object.assign({}, full.returns, { adjustments: Object.freeze(Object.assign({}, full.returns.adjustments, { events: Object.freeze([]), status: 'held: ATO page unread (GATE-2), batch 1141' })) })
    };
  }
  /**
   * badDebtRelease(pack101) → { tax, returns }: the members AU pack 1.0.2 changes over 1.0.1 (cold walk 29 Nov 2026 row 9; Athi 29 Nov 2026 "fix the bad-debt issue"). ONLY the bad debt is released:
   * tax.badDebt (the posting engine splits a write-off naming its sale) and adjustments.events = the write-off and its recovery. A credit note or return is still NOT read as an adjustment
   * (ACC-417 stays held: its label page is unread). Statute read 29 Nov 2026 on legislation.gov.au (GST Act compilation 96, 1 Jan 2026): s.21-5(1)(c) written off as bad OR overdue 12 months,
   * either is enough; s.21-5(2) never on a cash basis; s.21-10 the recovery; s.29-20(1) the period of awareness. The BAS label (decreasing at 1B) is the ATO's page, still unread (403).
   */
  function badDebtRelease(pack101) {
    var full = members(pack101),
      badDebt = Object.freeze(Object.assign({}, full.tax.badDebt, {
        cite: 'GST Act 1999 s.21-5(1), (2), s.21-10 and s.29-20(1), read 29 Nov 2026 (legislation.gov.au, compilation 96, 1 Jan 2026). The amount is the GST actually charged on the sale written off (pro rata for a part, never above what is still open on it): 1/11 of the taxable consideration; a GST-free part carries none. Division 136 not read',
        status: 'statute read; BAS label 1B unconfirmed (ATO page 403)'
      }));
    return {
      tax: Object.freeze(Object.assign({}, pack101.tax, { badDebt: badDebt })),
      returns: Object.assign({}, pack101.returns, {
        adjustments: Object.freeze({
          events: Object.freeze(['write_off', 'write_off_recovery']),
          cite: 'GST Act 1999 s.17-10, s.21-5, s.21-10 (read 29 Nov 2026); ato.gov.au › Making adjustments (decreasing at 1B, increasing at 1A: search excerpt, live page 403)',
          status: 'bad debt released 1.0.2; return, credit note and purchase return held (ACC-417)'
        })
      })
    };
  }
  /** a row the host tagged adj:'adjustment' (the tax of a credit note, a purchase return, a write-off or its recovery) adds to `adjusted` by the side it moved the tax; int(v, where) is the pack's whole-minor reader.
   *  GROSS PER SIDE (AU BAS, 28 Nov 2026): only the DEBIT of output tax (a decreasing adjustment, 1B) and the CREDIT of input tax (an increasing adjustment, 1A) are read; the opposite side of the same row (a recovery, a later payment) already
   *  sits at its own label and is never netted against it (ATO: increasing at 1A, decreasing at 1B; page 403 to us, status unconfirmed). The host hands ONE tagged row per role summed over all adjustment events, so gross means per side, not per event. */
  function tallyAdjustment(adjusted, item, int) {
    if (item.adj !== 'adjustment') return;
    if (item.role === 'gst_collected') adjusted.decreasing += int(item.dr_minor, item.role);
    if (item.role === 'gst_paid') adjusted.increasing += int(item.cr_minor, item.role);
  }
  /** the tagged adjustments leave the plain sums and re-enter by direction: a net DEBIT on tagged output tax or a net CREDIT on tagged input tax is a decreasing adjustment (1B), the other way an increasing one (1A); a wrong-sign remainder goes the other way, never dropped. 1A minus 1B is what it was. → { oneA, labelB } */
  function adjustedLabels(adjusted, netCollected, oneB) {
    var decreasing = Math.max(adjusted.decreasing, 0) + Math.max(-adjusted.increasing, 0),
      increasing = Math.max(adjusted.increasing, 0) + Math.max(-adjusted.decreasing, 0);
    return { oneA: netCollected + adjusted.decreasing + increasing, labelB: oneB + adjusted.increasing + decreasing };
  }

  var EXPORTS = { overlay: overlay, members: members, badDebtRelease: badDebtRelease, tallyAdjustment: tallyAdjustment, adjustedLabels: adjustedLabels };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUAdjust (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUAdjust = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.128.0 · reg-au-v104 · sha256 199fde66d9e903998463c7f71d3c46bbaf4a2ad78f7e1d14ec7ba339f69e2614 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v104.js — Australia's pack 1.0.4 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-country
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.4 adds to 1.0.3: bank.suggest (W-18: a plain bank account fee line is SUGGESTED as input-taxed), returns.outside_rows (the periods before the books start are listed as outside the books) and the tax-invoice CORRECTION (more than A$82.50 incl. GST)
 * CALLED BY reg-au.js (overlay → the 1.0.4 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-adjust is.
 * FLOW      reg-au.js builds the 1.0.3 pack exactly as written ──▶ overlay(PACK_1_0_3, taxInvoice) ──▶ the 1.0.4 members; 1.0.0 to 1.0.3 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.4 (2 Dec 2026, decided by the coordinator on Athi's instruction: follow the government rule; cb-country read the Act and the Regulations on legislation.gov.au). Pure; no clock.
  /**
   * bank.suggest: what the bank line asks the owner to confirm. A SUGGESTION only (the screen preselects it and says why; nothing is posted and no kind is defaulted; a taught rule is still the only way a line is taxed by its words).
   * A row names WHOLE phrases of the narration and the words that veto it: merchant, terminal, software, subscription, overdraft, international and card fees are not plainly input-taxed (cb-critic 2 Dec: no bare "fee"). Read by bank-entry.suggestTaxKind.
   */
  var BANK_SUGGEST = Object.freeze([
    Object.freeze({
      id: 'account_fee',
      kind: 'input_taxed',
      phrases: Object.freeze(['account fee', 'account keeping fee', 'monthly account fee', 'account service fee', 'monthly service fee', 'bank account fee', 'periodic account fee']),
      not: Object.freeze(['merchant', 'terminal', 'eftpos', 'software', 'subscription', 'overdraft', 'international', 'foreign', 'card', 'gst']),
      why: 'A fee the bank charges to keep your account is a financial supply: input-taxed. No GST is charged on it and no GST credit is claimed. If this is a merchant, terminal or card fee, choose again: those can carry GST.',
      cite: 'GST Act 1999 s.40-5(1) (a financial supply is input taxed); GST Regulations 2019 reg 40-5.09(3) item 1 (an account made available by an ADI in the course of banking business)',
      status: 'read on legislation.gov.au by cb-country, 2 Dec 2026 (Act C2026C00081, Regs F2025C01015); the ATO page was not readable (403), not read'
    })
  ]);
  /**
   * THE 6095 ROW (an expense class, like 6090; bank-fee split, DECISIONS 3 Dec 2026): bank ACCOUNT fees are input-taxed (no GST credit), merchant / card fees stay on 6090 (a taxable purchase, GST credit). Additive: 6090 keeps its code and name.
   * `since_version` is the PACK version that first carries the row (the api compares it with the shop's pack version; 1.120.1 corrected an engines release number here) (a chart step adds it to a shop's books from there; no earlier posting is moved).
   */
  var LEDGER_6095 = Object.freeze({ role: 'bank_account_fees', code: '6095', name: 'Bank account fees (input-taxed)', group: 'operating_expenses', line: 'finance_costs', since_version: '1.0.4' });
  /**
   * bank.charge_classes: the ONE table that says which account a bank charge line belongs to and its supply kind. Read by bank-entry.chargeClass (the ONE enforcer): the LONGEST phrase of the narration wins, a row's `not` words veto it,
   * a tie between two kinds answers nothing (the person is asked). Words are DATA here, never a switch in code.
   */
  var CHARGE_CLASSES = Object.freeze([
    Object.freeze({
      id: 'merchant_fee',
      role: 'bank_charges',
      kind: 'taxable',
      phrases: Object.freeze(['merchant service fee', 'merchant fee', 'merchant fees', 'merchant', 'eftpos terminal', 'eftpos fee', 'terminal fee', 'terminal rental', 'card fee', 'card transaction fee', 'card processing fee', 'payment processing fee']),
      not: Object.freeze([]),
      why: 'A merchant, terminal or card fee is something you buy from the bank or its acquirer: a taxable purchase. GST is in the fee and the credit is claimed on a tax invoice.',
      cite: null,
      status: 'rule decided 3 Dec 2026 (DECISIONS); the ATO ruling GSTR 2002/2 was NOT read, so it is not cited here'
    }),
    Object.freeze({
      id: 'account_fee',
      role: 'bank_account_fees',
      kind: 'input_taxed',
      phrases: Object.freeze(['account fee', 'account keeping', 'account keeping fee', 'monthly account fee', 'monthly fee', 'account service fee', 'monthly service fee', 'bank account fee', 'periodic account fee', 'dishonour', 'dishonoured', 'dishonour fee', 'overdrawn', 'overdrawn fee']),
      not: Object.freeze(['merchant', 'terminal', 'eftpos', 'card', 'software', 'subscription', 'overdraft', 'international', 'foreign', 'gst']),
      why: 'A fee the bank charges on your account (keeping it, a month, a dishonour, an overdrawn account) is a financial supply: input-taxed. No GST is charged on it and no GST credit is claimed. If this is a merchant, terminal or card fee, choose again.',
      cite: BANK_SUGGEST[0].cite,
      status: BANK_SUGGEST[0].status
    })
  ]);
  /**
   * CORRECTION (LAW-CHANGE LOG): GST Act 1999 s.29-80(1) with GST Regulations 2019 reg 29-80.01: no tax invoice is needed when the taxable supply is worth $75 or less excluding GST, so a tax invoice is needed for MORE THAN A$82.50 including GST (at exactly A$82.50 none).
   * 1.0.0 to 1.0.3 read >= A$82.50 and stay as written (a lodged return keeps its version). The row says `exclusive: true`; taxInvoice() below asks the SAME rule (the 1.0.3 function, one calculation) one minor unit lower when the total sits exactly on an exclusive row.
   * The invoice is held when the GST return is given (s.29-10(3)); nothing is lodged.
   */
  var TAX_INVOICE = Object.freeze({
    rows: Object.freeze([
      Object.freeze({
        from: '2007-07-01',
        to: null,
        from_minor: 8250,
        exclusive: true,
        buyer_identity_from_minor: 100000,
        cite: 'GST Act 1999 s.29-80(1) with GST Regulations 2019 reg 29-80.01: no tax invoice is needed when the value of the taxable supply is $75 or less excluding GST, so a tax invoice is needed for MORE THAN A$82.50 including GST (at exactly A$82.50 none); held when the GST return is given, s.29-10(3); buyer identity or ABN from A$1,000, s.29-70(1)(c)(ii)',
        status: 'confirmed against the legislation text (Act C2026C00081, Regulations F2025C01015, cb-country 2 Dec 2026); the ATO pages were not readable (403) and are not cited'
      })
    ]),
    from_minor: 8250,
    exclusive: true,
    buyer_identity_from_minor: 100000,
    within_days: 28,
    cite: 'GST Act 1999 s.29-70(1) (contents), s.29-80(1) + GST Regulations 2019 reg 29-80.01 ($75 excl. GST: more than A$82.50 incl. GST)'
  });
  /** overlay(pack103, taxInvoice103) → { bank, tax, returns, taxInvoice }: the members new in 1.0.4 over the 1.0.3 pack; the base is handed in, never rebuilt */
  function overlay(pack103, taxInvoice103) {
    function taxInvoice(totalMinor, opt) {
      var row = opt && opt.dated ? opt.row : TAX_INVOICE.rows[TAX_INVOICE.rows.length - 1],
        m = Math.abs(Number(totalMinor) || 0),
        out = taxInvoice103(row && row.exclusive && m === row.from_minor ? m - 1 : m, opt);
      return Object.assign({}, out, { cite: row && row.cite ? row.cite : out.cite });
    }
    return {
      bank: Object.assign({}, pack103.bank, { suggest: BANK_SUGGEST, charge_classes: CHARGE_CLASSES }),
      expense_classes: pack103.expense_classes.concat([LEDGER_6095]),
      tax: Object.freeze(Object.assign({}, pack103.tax, { taxInvoice: TAX_INVOICE })),
      returns: Object.assign({}, pack103.returns, { outside_rows: Object.freeze({ listed: true }) }),
      taxInvoice: taxInvoice
    };
  }

  var EXPORTS = { overlay: overlay };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV104 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV104 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.128.0 · reg-au-v105 · sha256 c2e279cec41b0623843d61ba0ed3dfdf5ddc9ee99e146a76c346508ab4da01f8 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v105.js — Australia's pack 1.0.5 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.5 adds to 1.0.4: returns.creditWaits (a GST credit waits for the tax invoice, GST Act 1999 s.29-10(3)), the one claim-period rule (claimIn) and the BAS answer's `credit_waiting`
 * CALLED BY reg-au.js (overlay → the 1.0.5 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 is.
 * FLOW      reg-au.js builds the 1.0.4 pack exactly as written ──▶ overlay(PACK_1_0_4) ──▶ returns.bas wraps the 1.0.4 bas() and adds `credit_waiting`; 1.0.0 to 1.0.4 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.5 (4 Dec 2026, DECISIONS "Morning decisions" 4 Dec and "Re-walk decisions" (2) of 3 Dec). Pure; no clock. The host re-tags the waiting entries' GST lines to the waiting role; 1B (gst_paid) then leaves them out by itself.
  var WAITING_ROLE = 'gst_paid_waiting';
  /**
   * returns.creditWaits: the rule as DATA. A purchase over the tax-invoice threshold (tax.taxInvoice, more than A$82.50 incl. GST) with no tax invoice held is not claimed: its GST sits at `waiting_role`
   * until the invoice is held. The credit is claimed in the first period whose return is given while the invoice is held (s.29-10(3)); the 4-year limit (s.93-5) runs from the period it was FIRST attributable
   * (`limit_years`), so the host stores that period with the entry.
   */
  var CREDIT_WAITS = Object.freeze({
    tax_role: 'gst_paid',
    waiting_role: WAITING_ROLE,
    limit_years: 4,
    cite: 'GST Act 1999 s.29-10(3) (no tax invoice held when the return is given: the credit is not attributable to that period but to the first period whose return is given while you hold it); s.93-5(1) (entitlement ceases to the extent the credit has not been taken into account within 4 years after the day the return was required for the period it would be attributable to under s.29-10(1) or (2), not the period the invoice arrives in)',
    status: 's.29-10(3) and s.93-5(1) quoted by cb-country 4 Dec 2026 from the Federal Register of Legislation, Compilation No. 96, C2026C00081; s.93-10 exceptions not read; the ATO pages answered 403 and are not cited; G10 and G11 move WITH the credit (DECISIONS 4 Dec 2026, a recommendation adopted, not verified law)'
  });
  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /**
   * claimIn({ posting, held, periods }) → the key of the period whose return claims the credit, or null while it waits.
   *   posting  the entry's posting day · held  the day the tax invoice has been held since (null = not held)
   *   periods  the periods still OPEN (not closed; the tax close is the lodgement proxy, nothing stores a lodgement date), each { key, start, end }
   * DECISIONS 4 Dec 2026: the entry's OWN period (the one holding its posting day) when that period is still open (its return not yet given, so the invoice is held when it is given); else the first open period whose last day is on or after the later of posting and held.
   * A claim already stored on a close is the host's to honour first and never reaches this function.
   */
  function claimIn(input) {
    var given = input || {},
      posting = day_(given.posting),
      held = day_(given.held);
    if (!posting || !held) return null;
    var list = (given.periods || []).filter(function (p) { return p && day_(p.start) && day_(p.end); }),
      ownPeriod = list.filter(function (p) { return p.start <= posting && posting <= p.end; })[0];
    if (ownPeriod) return ownPeriod.key;
    var from = posting > held ? posting : held,
      open = list.filter(function (p) { return p.end >= from; });
    open.sort(function (a, b) { return a.end < b.end ? -1 : a.end > b.end ? 1 : 0; });
    return open.length ? open[0].key : null;
  }
  /**
   * lostBy({ first_end, due_after_days? , on }) — the four-year limit as a yes/no: `first_end` is the last day of the period the credit was first attributable to; `due` is that return's due day when the host knows it
   * (input.due), else the pack's own BAS due rule is the host's to hand in. The credit is lost when `on` is more than `limit_years` after `due`.
   */
  function lostBy(input) {
    var given = input || {},
      due = day_(given.due),
      on = day_(given.on);
    if (!due || !on) return false;
    var y = Number(due.slice(0, 4)) + CREDIT_WAITS.limit_years;
    return on > String(y) + due.slice(4);
  }
  /** overlay(pack104) → { returns }: bas() wrapped so the answer also says what waits (a role the host re-tagged), nothing else about it changes */
  function overlay(pack104) {
    var base = pack104.returns.bas;
    function basWithWaiting(options, rows) {
      var out = base(options, rows),
        waiting = 0;
      (rows || []).forEach(function (item) {
        if (item && item.role === WAITING_ROLE) waiting += Number(item.dr_minor || 0) - Number(item.cr_minor || 0);
      });
      out.credit_waiting_minor = Math.max(0, waiting);
      return out;
    }
    return { returns: Object.assign({}, pack104.returns, { bas: basWithWaiting, creditWaits: Object.assign({ claimIn: claimIn, lostBy: lostBy }, CREDIT_WAITS) }) };
  }

  var EXPORTS = { overlay: overlay, claimIn: claimIn, lostBy: lostBy, WAITING_ROLE: WAITING_ROLE };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV105 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV105 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.150.0 · reg-au-v106 · sha256 3af5be6eed61235b84c02a9890491ca4b7a4ce171728dd4503253e3e20bcdbe0 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v106.js — Australia's pack 1.0.6 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.6 adds to 1.0.5: returns.basis (CASH-BASIS GST: the ONE reader that turns documents and their payments into the ledger rows reg-au bas() reads, the held cases and their words)
 * CALLED BY reg-au.js (overlay → the 1.0.6 pack); gst-returns.returnFor reads returns.basis when opts.basis is 'cash'. Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds the 1.0.5 pack exactly as written ──▶ overlay(PACK_1_0_5) ──▶ returns.basis; 1.0.0 to 1.0.5 stay registered as written (previous)
 *           host (api) hands documents + allocations + the dated basis timeline ──▶ attribute() ──▶ { rows, waiting } ──▶ bas({ period }, rows): the box arithmetic is NOT touched
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.6 (4 Dec 2026, REQ-CASH-BASIS-GST-AU-2026-12-04). Pure; no clock. Only the READ rules are coded; every other case is HELD and named in `waiting`, never guessed.
  /**
   * THE RULES, as data. status 'read' = the text was opened by cb-country on 4 Dec 2026 (GST Act 1999, compilation 96, legislation.gov.au C2004A00446/2026-01-01);
   * status 'held' = no primary text was read (the ATO pages answered 403): no code reads them, the case is listed in `waiting` and shown in words.
   */
  var RULES = Object.freeze({
    R1: { status: 'read', cite: 's 29-5(2)(a)-(c) GST Act 1999: cash basis, GST on a taxable supply is attributable to the period of receipt, to the extent the consideration is received in it' },
    R2: { status: 'read', cite: 's 29-10(2)(a)-(c): cash basis, the input tax credit is attributable to the period in which the consideration is provided, to the extent provided' },
    R4: { status: 'page', cite: 'ATO, Identify your accounting basis (last updated 14 Sep 2026): cash reports GST, credits, sales and purchases in the period of payment or part payment' },
    R5: { status: 'read', cite: 's 21-5(2) and s 21-15(2): no bad-debt adjustment for a supply accounted on a cash basis' },
    R7: { status: 'read', cite: 's 29-40(1) (effect from the first day of the tax period chosen), s 29-50(2) (ceasing: from the first day of the next tax period)' },
    R8: { status: 'read', cite: 'Division 159: s 159-5(1) and s 159-10 (cash to accrual: the unattributed part goes to the transition period), s 159-20(1) (accrual to cash: amounts already attributable to earlier periods stay there)' }
  });
  /** the held cases: code → { rule, words }. A document in one of these states is attributed NOTHING and is listed. */
  var HELD = Object.freeze({
    mixed_part_paid: { rule: 'R10', words: 'Part paid, and the sale has more than one kind of line (taxable, GST-free or input-taxed). How a part payment is split between them is not confirmed yet (ATO GSTR 2000/29 not read), so it is not counted.' },
    credit_note: { rule: 'R9', words: 'A credit note or refund is on this document. How it counts on the cash basis, and the BAS box it goes at, is not confirmed yet (ATO adjustments page not read), so the document is not counted.' },
    reversed: { rule: 'R9', words: 'A payment or the document itself was reversed. A reversal on the cash basis is not confirmed yet, so the document is not counted.' },
    credit_wait: { rule: 'R6', words: 'A purchase with no tax invoice held. On the cash basis its credit waits and is not counted yet.' },
    opening: { rule: 'R11', words: 'Carried in from another system and not confirmed as reported on cash there, so it is not counted.' },
    unallocated: { rule: 'R13', words: 'A payment not yet allocated to an invoice (payment on account or advance). It is not counted until it is.' },
    foreign: { rule: 'R13', words: 'Paid in a foreign currency. Not counted on the cash basis yet.' },
    unbalanced: { rule: 'R13', words: 'Its lines do not add up to what is owed on it (a rounding or an extra line), so it is not counted on the cash basis.' },
    overpaid: { rule: 'R13', words: 'More was allocated to this document than it is worth. Not counted until it is corrected.' }
  });
  var TAX_ROLES = ['gst_collected', 'gst_paid'];

  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /** the day before a day: YYYY-MM-DD, by the calendar (UTC arithmetic only) */
  function before_(day) {
    var d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  /** the basis in force on a day: the last dated row whose `from` is on or before it; accrual when none (an absent value reads accrual) */
  function basisOn(timeline, day) {
    var found = 'accrual', best = '';
    (timeline || []).forEach(function (row) {
      var from = day_(row && row.from);
      if (from && from <= day && from >= best && (row.basis === 'cash' || row.basis === 'accrual')) { best = from; found = row.basis; }
    });
    return found;
  }
  /** the first day of the cash stretch that holds `day`, or null when `day` is not on cash: the dated rows are walked in order and a stretch starts at a cash row that follows accrual (or nothing) */
  function cashStart_(timeline, day) {
    var rows = (timeline || []).filter(function (r) { return day_(r && r.from) && (r.basis === 'cash' || r.basis === 'accrual'); }).sort(function (x, y) { return day_(x.from) < day_(y.from) ? -1 : 1; });
    var start = null;
    rows.forEach(function (r) {
      if (day_(r.from) > day) return;
      if (r.basis === 'cash') { if (start === null) start = day_(r.from); } else start = null;
    });
    return start;
  }
  /** round-half-up of (amount x part / whole) with BigInt (an A$90 million amount passes 2^53 once multiplied), sign kept; whole 0 → 0 */
  function share_(amount, part, whole) {
    if (!whole) return 0;
    var a = BigInt(amount), neg = a < 0n, mag = neg ? -a : a, p = BigInt(part), w = BigInt(whole),
      q = (2n * mag * p + w) / (2n * w);
    return Number(neg ? -q : q);
  }
  /** a line's amount in its natural direction: a sale's lines are credits, a purchase's are debits */
  function nat_(line, kind) {
    return kind === 'purchase' ? Number(line.dr_minor || 0) - Number(line.cr_minor || 0) : Number(line.cr_minor || 0) - Number(line.dr_minor || 0);
  }
  /** what has been paid to the document on or before `day` (never negative); null when the allocations name a reversal or an over-allocation (held) */
  function paidBy_(allocs, day) {
    var sum = 0;
    allocs.forEach(function (item) { if (day_(item.on) && day_(item.on) <= day) sum += Number(item.amount_minor || 0); });
    return sum;
  }
  /** the first day any part of the document counts on the accrual basis: the earlier of its invoice day and its first payment (s 29-5(1)) */
  function accrualDay_(doc, allocs) {
    var days = allocs.map(function (a) { return day_(a.on); }).filter(Boolean);
    days.push(day_(doc.date));
    return days.filter(Boolean).sort()[0] || null;
  }
  /** the ex-GST lines' labels: the distinct ones (a line with no label is 'taxable') */
  function labelsOf_(doc) {
    var seen = {};
    doc.lines.forEach(function (line) { if (TAX_ROLES.indexOf(line.role) < 0 && String(line.role) !== 'debtors' && String(line.role) !== 'creditors') seen[line.label || 'taxable'] = 1; });
    return Object.keys(seen);
  }
  /** the document's money lines: the ex-GST lines and the GST lines, the party control lines left out */
  function moneyLines_(doc) {
    return doc.lines.filter(function (line) { return line.role !== 'debtors' && line.role !== 'creditors'; });
  }
  /** a held code for a document, or null: the host's own flag first, then the cases the engine can see itself */
  function heldCode_(doc, allocs) {
    if (doc.held && HELD[doc.held]) return doc.held;
    if (allocs.some(function (a) { return a.reversed; }) || doc.reversed) return 'reversed';
    if (doc.gross_minor != null && Number(doc.gross_minor) !== grossOf_(doc)) return 'unbalanced';
    if (allocs.some(function (a) { return a.currency && doc.currency && a.currency !== doc.currency; })) return 'foreign';
    return null;
  }
  /**
   * documentRows_(doc, allocs, upTo, from) → the rows the document carries for the days [from..upTo]: the paid share to `upTo` minus the paid share to the day before `from`.
   * The GROSS paid is the paid amount itself; each GST line is rounded half up from its own amount; the ex-GST lines take the rest (so G1, ex-GST plus GST, equals what was paid
   * to the cent), shared out by their own sizes with the last line taking the remainder. The shares are CUMULATIVE, so every period adds up to the document exactly.
   */
  function documentRows_(doc, allocs, from, upTo, excludeBefore) {
    var lines = moneyLines_(doc), gross = 0;
    lines.forEach(function (line) { gross += nat_(line, doc.kind); });
    if (!(gross > 0)) return { rows: [], held: 'reversed' };
    var paidTo = Math.min(paidBy_(allocs, upTo), gross + 1), paidFrom = from ? paidBy_(allocs, before_(from)) : 0;
    if (paidTo > gross || paidFrom > gross) return { rows: [], held: 'overpaid' };
    var cumAt = function (paid) { return cumulative_(lines, doc.kind, gross, paid); };
    var cumulativeEnd = cumAt(paidTo), cumulativeStart = cumAt(paidFrom), rows = [];
    lines.forEach(function (line, index) {
      var delta = cumulativeEnd[index] - cumulativeStart[index];
      if (!delta) return;
      var row = { role: line.role, dr_minor: 0, cr_minor: 0, ref: doc.ref };
      if (line.for) row.for = line.for; if (line.code != null) row.code = String(line.code); /* the ledger travels with the line (BAS-G1-LINES-1) */
      var debit = (doc.kind === 'purchase') === (delta > 0);
      row[debit ? 'dr_minor' : 'cr_minor'] = Math.abs(delta);
      rows.push(row);
    });
    return { rows: rows, held: null, excludeBefore: excludeBefore };
  }
  /** the cumulative natural amount of each line once `paid` of `gross` is paid: GST lines rounded from their own amount, ex-GST lines share the rest, the last taking the remainder */
  function cumulative_(lines, kind, gross, paid) {
    var out = lines.map(function () { return 0; }), taxIdx = [], exIdx = [], taxSum = 0, exTotal = 0;
    lines.forEach(function (line, index) {
      if (TAX_ROLES.indexOf(line.role) >= 0) taxIdx.push(index); else exIdx.push(index);
    });
    taxIdx.forEach(function (index) { out[index] = share_(nat_(lines[index], kind), paid, gross); taxSum += out[index]; });
    exIdx.forEach(function (index) { exTotal += nat_(lines[index], kind); });
    var exShare = paid - taxSum, used = 0;
    exIdx.forEach(function (index, k) {
      if (k === exIdx.length - 1) out[index] = exShare - used;
      else { out[index] = share_(nat_(lines[index], kind), exShare, exTotal); used += out[index]; }
    });
    return out;
  }
  /** the amount of GST + ex-GST the document is worth (for a held document's listing) */
  function grossOf_(doc) {
    var gross = 0;
    moneyLines_(doc).forEach(function (line) { gross += nat_(line, doc.kind); });
    return gross;
  }
  /** a document dated or allocated after the period is not this period's */
  function started_(doc, allocs, end) {
    var first = accrualDay_(doc, allocs);
    return !!first && first <= end;
  }
  /**
   * attribute({ period: {start,end}, timeline: [{ from, basis }], documents: [{ ref, kind: 'sale'|'purchase', date, currency?, held?, reversed?, lines: [{ role, dr_minor, cr_minor, label?, for? }] }],
   *             allocations: [{ doc, on, amount_minor, reversed?, currency? }] })
   *   → { ok, mode: 'cash' | 'transition' | 'accrual', basis, rows, waiting: [{ ref, code, rule, words, amount_minor }], cite }
   * mode 'cash'        the period is on cash: `rows` REPLACE the period's rows of the credit documents; the host keeps the rest of its posted rows (immediate sales and purchases are cash already).
   * mode 'transition'  the period is the first after a cash stretch (s 159-5): `rows` are ADDED to the period's accrual rows (what cash left unattributed, once).
   * mode 'accrual'    nothing here: the accrual rows are the posted ones.
   * A document whose accrual day (invoice or first payment) is before the cash stretch began was attributed then and stays there (s 159-20(1)).
   */
  function attribute(input) {
    var given = input || {}, period = given.period || {}, start = day_(period.start), end = day_(period.end), timeline = given.timeline || [];
    if (!start || !end || start > end) return { ok: false, why: 'The cash basis reads one period: { start, end } as days.' };
    var basis = basisOn(timeline, start), before = basisOn(timeline, before_(start));
    var out = { ok: true, mode: 'accrual', basis: basis, rows: [], waiting: [], cite: [RULES.R1.cite, RULES.R2.cite, RULES.R8.cite] };
    if (basis === 'accrual' && before !== 'cash') return out;
    var byDoc = {};
    (given.allocations || []).forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    var cashFrom = basis === 'cash' ? cashStart_(timeline, start) : cashStart_(timeline, before_(start));
    out.mode = basis === 'cash' ? 'cash' : 'transition';
    (given.documents || []).forEach(function (doc) {
      if (!doc || !Array.isArray(doc.lines)) return;
      var allocs = byDoc[doc.ref] || [], first = accrualDay_(doc, allocs);
      if (!started_(doc, allocs, basis === 'cash' ? end : before_(start))) return;
      if (first < cashFrom) return; /* attributed on accrual before the cash stretch: it stays in those periods (s 159-20(1)) */
      var code = heldCode_(doc, allocs);
      if (!code && labelsOf_(doc).length > 1) {
        var gross = grossOf_(doc), paidEnd = paidBy_(allocs, end), paidBefore = paidBy_(allocs, before_(start));
        var whole = basis === 'cash' && paidBefore === 0 && paidEnd === gross, none = paidEnd === 0 && basis === 'cash';
        if (!whole && !none && basis === 'cash') code = 'mixed_part_paid';
      }
      if (code) { if (basis === 'cash') out.waiting.push(waiting_(doc, code)); return; }
      if (basis === 'cash') {
        var cash = documentRows_(doc, allocs, start, end);
        if (cash.held) out.waiting.push(waiting_(doc, cash.held)); else out.rows = out.rows.concat(cash.rows);
      } else {
        var rest = remainder_(doc, allocs, before_(start));
        if (rest) out.rows = out.rows.concat(rest);
      }
    });
    return out;
  }
  /** what cash left unattributed up to `through` (the day before the transition): the document's whole less its paid share, as rows (R8, s 159-5(1), s 159-10) */
  function remainder_(doc, allocs, through) {
    var lines = moneyLines_(doc), gross = grossOf_(doc);
    if (!(gross > 0)) return null;
    var paid = Math.min(paidBy_(allocs, through), gross), cumulativeEnd = cumulative_(lines, doc.kind, gross, gross), cumulativeStart = cumulative_(lines, doc.kind, gross, paid), rows = [];
    lines.forEach(function (line, index) {
      var delta = cumulativeEnd[index] - cumulativeStart[index];
      if (!delta) return;
      var row = { role: line.role, dr_minor: 0, cr_minor: 0, ref: doc.ref };
      if (line.for) row.for = line.for; if (line.code != null) row.code = String(line.code); /* the ledger travels with the line (BAS-G1-LINES-1) */
      row[(doc.kind === 'purchase') === (delta > 0) ? 'dr_minor' : 'cr_minor'] = Math.abs(delta);
      rows.push(row);
    });
    return rows;
  }
  /** one waiting entry: the document, the held code, its rule number and words, its gross */
  function waiting_(doc, code) {
    return { ref: doc.ref, code: code, rule: HELD[code].rule, words: HELD[code].words, amount_minor: grossOf_(doc) };
  }

  /**
   * pending({ asOf, timeline, documents, allocations }) → { ok, rows }: what is NOT yet attributed on the cash basis at `asOf`, as the rows the documents posted (the GST still sitting in the tax ledgers for unpaid
   * sales and purchases). The GST close reads the ledger balance, which holds all invoiced GST, so a cash shop's close takes THESE rows off the balance (balance less pending = attributed and not yet set off).
   * A held document is wholly pending; a mixed document counts only when paid in full; a document the accrual basis already attributed before the cash stretch is pending nothing (s 159-20(1)).
   */
  function pending(input) {
    var given = input || {}, asOf = day_(given.asOf), timeline = given.timeline || [];
    if (!asOf) return { ok: false, why: 'The cash basis reads pending GST as at a day.' };
    var cashFrom = cashStart_(timeline, asOf), byDoc = {}, rows = [];
    if (cashFrom === null) return { ok: true, rows: rows };
    (given.allocations || []).forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    (given.documents || []).forEach(function (doc) {
      if (!doc || !Array.isArray(doc.lines)) return;
      var allocs = byDoc[doc.ref] || [], first = accrualDay_(doc, allocs);
      if (!first || first > asOf || first < cashFrom) return;
      var held = heldCode_(doc, allocs) || (labelsOf_(doc).length > 1 && paidBy_(allocs, asOf) !== grossOf_(doc) ? 'mixed_part_paid' : null);
      var rest = remainder_(doc, held ? [] : allocs, asOf);
      if (rest) rows = rows.concat(rest);
    });
    return { ok: true, rows: rows };
  }
  /**
   * merge(movements, documents, result) → the period's rows the BAS reads. cash: the posted rows LESS the lines the credit documents posted in this period (`doc.posted`, [{ role, dr_minor, cr_minor }]),
   * PLUS the attributed rows (a sale or purchase paid at once is not a credit document: its posted rows stay, it is cash already); transition: the posted rows plus what cash left unattributed;
   * accrual: the posted rows as they are.
   */
  function merge(movements, documents, result) {
    var rows = (movements || []).slice();
    if (!result || result.mode === 'accrual') return rows;
    if (result.mode === 'cash') {
      (documents || []).forEach(function (doc) {
        (doc.posted || []).forEach(function (line) { rows.push({ role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }); });
      });
    }
    return rows.concat(result.rows);
  }
  /**
   * read(movements, given) → { ok, rows, answer: { tax_basis, cash_waiting } } | { ok: false, why }: what gst-returns.returnFor asks of opts.basis 'cash'. given = { start, end, timeline, documents, allocations };
   * rows = merge() of the posted movements; the box arithmetic stays the pack's bas(). No documents is a refusal in words.
   */
  function read(movements, given) {
    if (!given || !Array.isArray(given.documents)) return { ok: false, why: 'The cash basis reads the documents and their payments: pass opts.cash = { start, end, timeline, documents, allocations }.' };
    var result = attribute({ period: { start: given.start, end: given.end }, timeline: given.timeline, documents: given.documents, allocations: given.allocations });
    if (!result.ok) return { ok: false, why: result.why };
    var held = result.waiting || [];
    return { ok: true, rows: merge(movements || [], given.documents, result), answer: { tax_basis: result.basis, cash_waiting: { count: held.length, amount_minor: held.reduce(function (sum, item) { return sum + item.amount_minor; }, 0), items: held } } };
  }
  /** overlay(pack105) → { returns }: returns.basis added, nothing else changes; bas() is the 1.0.5 one */
  function overlay(pack105) {
    var basis = Object.freeze({ bases: Object.freeze(['accrual', 'cash']), attribute: attribute, pending: pending, merge: merge, read: read, basisOn: basisOn, rules: RULES, held: HELD, status: 'rules R1 R2 R5 R7 R8 read from the Act; R4 from the ATO page; R6 R9 R10 R11 R12 R13 held' });
    return { returns: Object.assign({}, pack105.returns, { basis: basis }) };
  }

  var EXPORTS = { overlay: overlay, attribute: attribute, pending: pending, merge: merge, basisOn: basisOn, RULES: RULES, HELD: HELD };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV106 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV106 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.128.0 · reg-au-v107 · sha256 a282ef70230f9671eca352f9c7765d366280d8ab8a77373d70c8d8f0ea755491 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v107.js — Australia's pack 1.0.7 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.7 adds to 1.0.6: BAS W1 (total salary, wages and other payments) and W2 (amount withheld) read from the lines of a PAY RUN, as a dated row (`returns.payg`)
 * CALLED BY reg-au.js (overlay → the 1.0.6 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104, v105 and v106 are.
 * FLOW      reg-au.js builds the 1.0.6 pack exactly as written ──▶ overlay(PACK_1_0_6) ──▶ returns.bas wraps the 1.0.6 bas() (the cash-basis rows pass through unchanged): rows tagged `for: 'pay_run'` are taken OUT of the rows (never the wages/PAYG ledgers' own movement) and tallied into W1 / W2; 1.0.0 to 1.0.6 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.7 (4 Dec 2026, REQ-BAS-WAGES-W1-W2, docs PR 327; Athi "follow the leaders"). Pure; no clock. Label 4 and any change to label 9 are NOT here: held for the ATO text.
  /** the tag the host puts on the lines of a pay run (the `for:` precedent of gst_paid) */
  var PAY_RUN_TAG = 'pay_run';
  var LABELS = Object.freeze({ W1: 'Total salary, wages and other payments', W2: 'Amount withheld from payments shown at W1' });
  /**
   * returns.payg: W1 / W2 as DATED rows, read by the period's first day, so a return already shown never changes. W1 = the Dr − Cr on wages and salary of the period's pay-run lines
   * (a reversal's swapped lines net it; superannuation is not W1); W2 = the Cr − Dr on PAYG withholding payable of the same lines (a remittance is not tagged, so never counted).
   */
  var PAYG = Object.freeze({
    tag: PAY_RUN_TAG,
    w1_roles: Object.freeze(['wages', 'salary']),
    w2_roles: Object.freeze(['payg_withholding_payable']),
    rows: Object.freeze([
      Object.freeze({
        from: '2026-10-01',
        to: null,
        basis: 'pay_run',
        cite: 'QuickBooks Online AU help (BAS-W1 on the wage expense line, BAS-W2 on the PAYG liability line, the journal dated to the pay day), read 4 Dec 2026. ATO PAYG withholding labels: NOT VERIFIED (ato.gov.au answered 403); the pay-day basis, super outside W1 and salary sacrifice are NOT VERIFIED against the ATO',
        status: 'unconfirmed'
      })
    ])
  });
  /** the first day of a BAS period id: '2026-Q1' (Jul-Sep 2026) → 2026-07-01 · '2027-Q3' → 2027-01-01 · '2026-07' → 2026-07-01; null when unreadable */
  function periodStart_(period) {
    var q = /^(\d{4})-Q([1-4])$/.exec(String(period)),
      m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
    if (q) return q[1] + '-' + ['07', '10', '01', '04'][Number(q[2]) - 1] + '-01';
    return m ? m[1] + '-' + m[2] + '-01' : null;
  }
  /** the PAYG row in force for a period's first day; null before the first row (no W1 / W2 is claimed) */
  function rowFor(period) {
    var day = periodStart_(period),
      found = null;
    PAYG.rows.forEach(function (row) {
      if (day != null && row.from <= day && (row.to == null || day <= row.to)) found = row;
    });
    return found;
  }
  /** a whole number of minor units, else a refusal in words (money is never a float) */
  function whole_(value, role) {
    var n = Number(value == null || value === '' ? 0 : value);
    if (!Number.isInteger(n)) throw new Error('A pay-run amount on ' + String(role).slice(0, 40) + ' must be a whole number of cents.');
    return n;
  }
  /** split the rows: the pay-run lines → { w1, w2 }, every other row goes on to the 1.0.6 bas() untouched */
  function split_(rows) {
    var rest = [],
      tally = { w1: 0, w2: 0 };
    (rows || []).forEach(function (item) {
      if (!item || item.for !== PAY_RUN_TAG) return rest.push(item);
      var net = whole_(item.dr_minor, item.role) - whole_(item.cr_minor, item.role);
      if (PAYG.w1_roles.indexOf(item.role) >= 0) tally.w1 += net;
      else if (PAYG.w2_roles.indexOf(item.role) >= 0) tally.w2 -= net;
    });
    return { rest: rest, tally: tally };
  }
  /** overlay(pack106) → { returns }: bas() wrapped so the answer also carries W1 / W2; nothing else about it changes (label 9 stays 1A − 1B) */
  function overlay(pack106) {
    var base = pack106.returns.bas;
    function basWithPayg(options, rows) {
      var parts = split_(rows),
        out = base(options, parts.rest),
        row = rowFor(options && options.period);
      if (!row) return out;
      out.labels.W1 = { label: LABELS.W1, minor: parts.tally.w1, roles: PAYG.w1_roles.slice() };
      out.labels.W2 = { label: LABELS.W2, minor: parts.tally.w2, roles: PAYG.w2_roles.slice() };
      out.payg_basis = row.basis;
      return out;
    }
    return { returns: Object.assign({}, pack106.returns, { bas: basWithPayg, payg: PAYG }) };
  }

  var EXPORTS = { overlay: overlay, rowFor: rowFor, PAY_RUN_TAG: PAY_RUN_TAG };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV107 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV107 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.136.0 · reg-au-v108 · sha256 811c909a58486c47f4bb2d58c07740d368a4b9cb089b1892c87387a01d9ff8cc — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v108.js — Australia's pack 1.0.8 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.8 adds to 1.0.7: the ATO payment also clears PAYG withholding (`remitHeads`, taxLedgers.payg_withholding) and the BAS answer carries what is owed per liability (payg_payable_minor, total_payable_minor)
 * CALLED BY reg-au.js (overlay → the 1.0.7 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 to v107 are.
 * FLOW      reg-au.js builds the 1.0.7 pack exactly as written ──▶ overlay(PACK_1_0_7) ──▶ remitHeads + the PAYG ledger on taxLedgers (taxHeads and payHeads stay ['gst']: tax determination and the set-off do not see PAYG) · returns.bas wraps the 1.0.7 bas(): payable_minor stays GST only (1A − 1B), payg_payable_minor = W2 (never negative), total_payable_minor = their sum; 1.0.0 to 1.0.7 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.8 (5 Dec 2026, W-32, Athi M6b). The ATO label numbers (4, 9, W5) are NOT VERIFIED against a primary source (ato.gov.au answered 403), so this uses only W1/W2 and the existing label 9 = 1A − 1B; no ATO citation is written here. Pure; no clock.
  /** the head a BAS payment names for the tax withheld from wages, and the chart role it clears */
  var PAYG_HEAD = 'payg_withholding';
  var PAYG_LEDGER = Object.freeze({ output: 'payg_withholding_payable', input: null, rcm: null });
  /** what one BAS answer owes by liability, in minor units: { gst, payg, total }; GST is the answer's own payable_minor, PAYG is W2 when the period claims it (a refund-side or negative W2 owes nothing) */
  function dueOf(answer) {
    var gst = Number(answer && answer.payable_minor) || 0,
      w2 = answer && answer.labels && answer.labels.W2 ? Number(answer.labels.W2.minor) || 0 : 0,
      payg = w2 > 0 ? w2 : 0;
    return { gst: gst, payg: payg, total: gst + payg };
  }
  /** overlay(pack107) → { remitHeads, taxLedgers, returns }: nothing of 1.0.7 changes except that the BAS answer also says what is owed per liability */
  function overlay(pack107) {
    var base = pack107.returns.bas;
    function basWithDue(options, rows) {
      var out = base(options, rows),
        due = dueOf(out);
      out.payg_payable_minor = due.payg;
      out.total_payable_minor = due.total;
      return out;
    }
    var ledgers = {};
    Object.keys(pack107.taxLedgers).forEach(function (head) {
      ledgers[head] = pack107.taxLedgers[head];
    });
    ledgers[PAYG_HEAD] = PAYG_LEDGER;
    return {
      remitHeads: Object.freeze([PAYG_HEAD]),
      taxLedgers: Object.freeze(ledgers),
      returns: Object.assign({}, pack107.returns, { bas: basWithDue, dueOf: dueOf, totalNote: 'Total to pay = GST + PAYG withheld (W2)' })
    };
  }

  var EXPORTS = { overlay: overlay, dueOf: dueOf, PAYG_HEAD: PAYG_HEAD };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV108 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV108 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.143.0 · reg-au-v109 · sha256 a0836955306c65452ecff9e9cb15cbc53527026068da2cdbb7a50a24db11097e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v109.js — Australia's pack 1.0.9 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      tax
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.9 adds to 1.0.8 (CTRY-149): tax.timing.eligibility (who may choose the GST cash basis: four grounds, two turnover limits, ALL UNCONFIRMED) and returns.basis.eligibility() (a pure ADVISORY that warns, never refuses)
 * CALLED BY reg-au.js (overlay → the 1.0.8 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 to v108 are.
 * FLOW      reg-au.js builds the 1.0.8 pack exactly as written ──▶ overlay(PACK_1_0_8) ──▶ tax.timing (cite corrected + eligibility) and returns.basis (the 1.0.6 members + eligibility); 1.0.0 to 1.0.8 stay registered as written (previous)
 *           host hands { ground, turnover: { previous_year_minor, likely_year_minor } } ──▶ eligibility() ──▶ { ok:true, warn:false } | { ok:true, warn:true, code, words }. NO second BAS path: it reads no ledger and moves no figure.
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.9 (10 Dec 2026, CTRY-149; Athi 10 Dec: WARN ONLY, never refuse). The two limits (A$10m aggregated, A$2m non-business) are from GST Act 1999 s 29-40 and ITAA 1997 s 328-110, text read by cb-country on 10 Dec 2026 from the Federal Register of Legislation (PM/country/AU-RULES-UNSURE-2026-11-28.md section 5a); the ATO page was not read (403). Every figure and cite carries the status 'law text read; ATO page unread'. Pure; no clock.
  var LAW_READ = 'law text read; ATO page unread';
  var CITE = 'GST Act 1999 s 29-40 (who may account on a cash basis) and ITAA 1997 s 328-110 (small business entity); text read by cb-country on 10 Dec 2026 (Federal Register of Legislation); ATO page unread';
  var GROUND_SMALL_BUSINESS = 'small_business_entity', GROUND_NO_BUSINESS = 'no_business_under_2m';
  /* over: how the ground's test is failed. SBE is "aggregated turnover LESS than $10m" so the limit itself fails it; (ab) is "NOT OVER $2m" so the limit itself passes. Both read in the Act text by cb-country on 10 Dec 2026: s 328-110(1) "less than $10 million"; s 29-40(1)(ab) "does not exceed" the s 29-40(3) threshold. */
  var GROUNDS = Object.freeze([
    Object.freeze({ id: GROUND_SMALL_BUSINESS, words: 'An entity that carries on a business and whose aggregated turnover (with connected and affiliated entities) is under A$10 million for the previous income year or likely for this one. Our books cannot see the aggregation.', cite: 'GST Act s 29-40(1)(a); ITAA 1997 s 328-110 (' + LAW_READ + ', 10 Dec 2026)', limit_minor: 1000000000, over: 'at_or_above', status: LAW_READ }),
    Object.freeze({ id: GROUND_NO_BUSINESS, words: 'Applies only where no business is carried on, and GST turnover does not exceed A$2 million.', cite: 'GST Act s 29-40(1)(ab) and (3) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: 200000000, over: 'above', status: LAW_READ }),
    Object.freeze({ id: 'receipts_method', words: 'Income tax is worked on a receipts method. Declared by the owner; never checked here.', cite: 'GST Act s 29-40(1)(b) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: null, over: null, status: LAW_READ }),
    Object.freeze({ id: 'commissioner_kind', words: 'An enterprise of a kind the Commissioner has determined. Declared by the owner; never checked here.', cite: 'GST Act s 29-40(1)(c) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: null, over: null, status: LAW_READ })
  ]);
  /** what a screen calls the GST part of the return beside its total (1A less 1B, the form's own box codes): TEXT ONLY, in no figure; the Dashboard tax tile paints it (the api sends it as cash.gst.gst_label) */
  var LINE_LABEL = 'GST 1A − 1B';
  var ELIGIBILITY = Object.freeze({ status: LAW_READ, cite: CITE, grounds: GROUNDS });
  /** the timing cite as 1.0.9 words it: s 29-40 is the CHOICE; when the tax is attributable is s 29-5(2) and s 29-10(2) (read 4 Dec, see returns.basis rules) */
  var TIMING_CITE = 'GST Act 1999 s 29-5(1) (non-cash: attributable on the earlier of invoice or payment); s 29-5(2) and s 29-10(2) (cash: attributable to the period of receipt or payment); s 29-40 (who may CHOOSE the cash basis, see eligibility); ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/accounting-for-gst-in-your-business/choosing-an-accounting-method';

  function ground_(id) {
    for (var index = 0; index < GROUNDS.length; index++) if (typeof id === 'string' && GROUNDS[index].id === id) return GROUNDS[index];
    return null;
  }
  /** a turnover figure is known only when it is a non-negative whole number of minor units; anything else (null, a string, a negative, a fraction, NaN) is UNKNOWN and never warns */
  function known_(minor) { return typeof minor === 'number' && isFinite(minor) && Math.floor(minor) === minor && minor >= 0 ? minor : null; }
  function over_(ground, minor) { return minor !== null && (ground.over === 'at_or_above' ? minor >= ground.limit_minor : minor > ground.limit_minor); }
  var OK = Object.freeze({ ok: true, warn: false });
  /**
   * eligibility({ ground, turnover: { previous_year_minor, likely_year_minor } }) → { ok:true, warn:false } | { ok:true, warn:true, code:'cash_basis_limit'|'cash_basis_ground_missing', words }. NEVER refuses (ok is always true).
   * A limit ground warns only when BOTH years are known and over the limit: either under, or either unknown, says nothing. receipts_method and commissioner_kind are never warned on. Pure.
   */
  function eligibility(input) {
    var given = input && typeof input === 'object' ? input : {},
      ground = ground_(given.ground);
    if (!ground) return { ok: true, warn: true, code: 'cash_basis_ground_missing', words: 'No cash-basis ground is on file, or it is not one this pack knows. Pick the ground you rely on and ask your accountant.' };
    if (ground.limit_minor === null) return OK;
    var turnover = given.turnover && typeof given.turnover === 'object' ? given.turnover : {},
      previous = known_(turnover.previous_year_minor),
      likely = known_(turnover.likely_year_minor);
    if (over_(ground, previous) && over_(ground, likely)) return { ok: true, warn: true, code: 'cash_basis_limit', words: 'Your recorded sales look over the limit for the ground you chose (' + ground.id + '), for both the previous year and this year. This is a warning, not a refusal: aggregated turnover includes connected entities we cannot see. Ask your accountant.' };
    return OK;
  }
  /** overlay(pack108) → { tax, returns }: tax.timing gains eligibility and a corrected cite (1.0.8 keeps its words in `previous`); returns.basis keeps every 1.0.6 member and adds eligibility; bas() and everything else are 1.0.8's */
  function overlay(pack108) {
    var timing = Object.freeze(Object.assign({}, pack108.tax.timing, { cite: TIMING_CITE, status: 'unconfirmed', eligibility: ELIGIBILITY })),
      basis = Object.freeze(Object.assign({}, pack108.returns.basis, { eligibility: eligibility }));
    return {
      tax: Object.freeze(Object.assign({}, pack108.tax, { timing: timing })),
      returns: Object.assign({}, pack108.returns, { basis: basis, lineLabel: LINE_LABEL })
    };
  }

  var EXPORTS = { overlay: overlay, eligibility: eligibility, ELIGIBILITY: ELIGIBILITY, GROUNDS: GROUNDS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV109 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV109 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.150.0 · reg-au-v1010 · sha256 d6a261087626f0d8632748dfa9fbd666bd9ea59793f708f8876a8c4e9a9db0b2 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1010.js — Australia's pack 1.0.10 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.10 adds to 1.0.9 (the 15 Dec 2026 release), each a list of DATED ROWS: returns.overpay (what a payment above the amount owed does: refuse | credit | allow) and returns.closeInOrder (the tax close takes earlier open periods first, each with its own figure)
 * CALLED BY reg-au.js (overlay → the 1.0.9 pack); the api reads both through its one reader of the pack's returns (never a country name). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds the 1.0.9 pack exactly as written ──▶ overlay(PACK_1_0_9) ──▶ returns.overpay 'refuse' · returns.closeInOrder true; 1.0.0 to 1.0.9 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.10 (15 Dec 2026; Athi's yes in PM/ATHI-DECISIONS.md 15 Dec). Flags only: no figure here moves. 'credit' is a legal value of returns.overpay that no pack uses yet (it waits for a home for the credit with the tax office).
  /** the legal values of returns.overpay: refuse (a payment above what the period owes is refused in words) · credit (kept as a credit with the tax office; no pack uses it yet) · allow (only a payment above everything the ledger holds is refused: a slip of the finger). A host reads the key itself; a pack that says nothing reads allow. */
  var OVERPAY = Object.freeze(['refuse', 'credit', 'allow']);
  /**
   * the two members as DATED ROWS (Athi 14 Dec 2026: a new limit or level is a row with from/to, a value, a level and its source, read through ONE reader in the host). from/to null = the whole time (an open start and end);
   * level: overpay 'refuse' = the payment is refused; closeInOrder 'override' = the person confirms the list, then the periods close. Product policy, no statute: the source says so.
   */
  var SOURCE = 'product policy, Athi 15 Dec 2026 (PM/ATHI-DECISIONS.md); no statute behind it';
  var OVERPAY_ROWS = Object.freeze([Object.freeze({ key: 'returns.overpay', from: null, to: null, value: 'refuse', level: 'refuse', source: SOURCE, verified_on: null })]);
  var CLOSE_ROWS = Object.freeze([Object.freeze({ key: 'returns.closeInOrder', from: null, to: null, value: true, level: 'override', source: SOURCE, verified_on: null })]);
  /**
   * the cash reader that keeps the ledger code (BAS-G1-LINES-1), as NEW members beside the frozen 1.0.6 ones (a released version never changes): the same read/merge, with the credit documents' posted lines taken
   * back WITH their ledger code, and an optional only_code that keeps one ledger's rows (the return's split by account asks for one ledger at a time).
   */
  function withCodeBasis(basis) {
    var plain = function (doc) { return Object.assign({}, doc, { posted: [] }); };
    var taken = function (documents) {
      var rows = [];
      (documents || []).forEach(function (doc) { (doc.posted || []).forEach(function (line) { var row = { role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }; if (line.code != null) row.code = String(line.code); rows.push(row); }); });
      return rows;
    };
    var only = function (rows, code) { return code == null ? rows : rows.filter(function (row) { return String(row.code) === String(code); }); };
    return Object.assign({}, basis, {
      merge: function (movements, documents, result, onlyCode) {
        var rows = basis.merge(movements, (documents || []).map(plain), result);
        return only(result && result.mode === 'cash' ? rows.concat(taken(documents)) : rows, onlyCode);
      },
      read: function (movements, given) {
        if (!given || !Array.isArray(given.documents)) return basis.read(movements, given);
        var out = basis.read(movements, Object.assign({}, given, { documents: given.documents.map(plain) }));
        if (out.ok) out.rows = only(out.answer.tax_basis === 'cash' ? out.rows.concat(taken(given.documents)) : out.rows, given.only_code);
        return out;
      }
    });
  }
  /** overlay(pack109) → { returns }: returns.overpay and returns.closeInOrder added as dated rows, and returns.basis reading the ledger code; nothing else changes */
  function overlay(pack109) {
    return { returns: Object.freeze(Object.assign({}, pack109.returns, { overpay: OVERPAY_ROWS, closeInOrder: CLOSE_ROWS, basis: withCodeBasis(pack109.returns.basis) })) };
  }
  var EXPORTS = { overlay: overlay, OVERPAY: OVERPAY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1010 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1010 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.151.0 · reg-au-movein2 · sha256 11948daafd5a3ef948c024535ea38aff87bc0a8643962db8319e6dac9004945b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-au-movein2. Edited ONLY in chitbridge-engines/src/reg-au-movein2.js; every platform adopts a released version of it. */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      Australia's move-in map as AU pack 1.0.11 carries it: the 1.0.10 map (src/reg-au-movein.js, frozen) plus the DISPLAY type names real Xero and QuickBooks exports write, and Xero DEPRECIATN read as an EXPENSE. DATA and three small readers; guesses nothing.
 * CALLED BY reg-au.js through reg-au-v1011.js (overlay → pack.moveIn: read by the api's move-in importer, lib/move-in); the frozen map is HANDED IN (a country-pack part needs nothing). reg-au-movein.js stays byte for byte what AU 1.0.0 to 1.0.10 were released with (pack-freeze hashes it as source).
 * FLOW      reg-au-v1011.overlay ──▶ moveIn(supplyKinds) ──▶ the old tables + ADDED types ──▶ groupFor / roleFor / supplyKindFor ──▶ pack.moveIn
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU move-in map v2 (15 Dec 2026): MOVEIN-DEPRECIATN-1 (P1) and MOVEIN-TYPE-NAMES-1 (P2) from the first real-book verify. Tax codes and system accounts are the frozen map's, unchanged.
  /**
   * ADDED types, each key written the way typeKey_ writes it (letters and digits, upper case, a "(...)" part dropped); a plural in a file also finds its singular key here.
   * XERO. Sources: the Xero Accounting OpenAPI Account.Type enum (BANK CURRENT CURRLIAB DEPRECIATN DIRECTCOSTS EQUITY EXPENSE FIXED INVENTORY LIABILITY NONCURRENT OTHERINCOME OVERHEADS PREPAYMENT REVENUE SALES TERMLIAB),
   * Account.Class (ASSET EQUITY EXPENSE LIABILITY REVENUE), the SDK-named payroll types WAGESEXPENSE SUPERANNUATIONEXPENSE SUPERANNUATIONLIABILITY PAYGLIABILITY, and the display names a chart export writes
   * (Xero's own words: Fixed Asset, Non-current Asset, Current Liability, Depreciation, Overhead …). developer.xero.com Types and Codes could not be rendered when this was written: the display spellings are confirmed by a real AU export (verify 15 Dec 2026).
   * ⚠️ DEPRECIATN / Depreciation is the depreciation EXPENSE (class EXPENSE); Xero's accumulated depreciation is a Fixed Asset account. The six system types (Bank Revaluations … Tracking) are NOT in a published type list: they follow the Report Code the export itself gives them (EXP.FOR*, LIA.CUR*) — a default the person can change.
   */
  var XERO_ADDED = {
    DEPRECIATN: 'operating_expenses',
    DEPRECIATION: 'operating_expenses',
    CURRENTASSET: 'current_assets',
    FIXEDASSET: 'non_current_assets',
    NONCURRENTASSET: 'non_current_assets',
    CURRENTLIABILITY: 'current_liabilities',
    NONCURRENTLIABILITY: 'non_current_liabilities',
    OVERHEAD: 'operating_expenses',
    WAGESEXPENSE: 'operating_expenses',
    SUPERANNUATIONEXPENSE: 'operating_expenses',
    SUPERANNUATIONLIABILITY: 'current_liabilities',
    PAYGLIABILITY: 'gst_and_statutory',
    BANKREVALUATIONS: 'operating_expenses',
    UNREALISEDCURRENCYGAINS: 'operating_expenses',
    REALISEDCURRENCYGAINS: 'operating_expenses',
    UNPAIDEXPENSECLAIMS: 'current_liabilities',
    HISTORICAL: 'current_liabilities',
    TRACKING: 'current_liabilities'
  };
  /** QUICKBOOKS ONLINE AU: the Account List report's display types as a real AU export writes them (a plural also finds the singular key). 'Assets' and 'Liabilities' alone are NOT mapped: current or not cannot be known. */
  var QBO_ADDED = {
    CASHANDCASHEQUIVALENTS: 'bank_accounts',
    CURRENTASSET: 'current_assets',
    NONCURRENTASSET: 'non_current_assets',
    CURRENTLIABILITY: 'current_liabilities',
    NONCURRENTLIABILITY: 'non_current_liabilities',
    OWNERSEQUITY: 'equity',
    COSTOFSALES: 'cost_of_sales'
  };
  /**
   * CHOICES (Athi 15 Dec 2026: 'make it a switch rather than changing the type completely, and it can be corrected, we never know'): for the types whose class is a DEFAULT and not a fact, the group the map answers
   * with (default; null = held and asked) and the other groups the person may flip it to, each in plain words. The importer shows them on the preview row and takes the person's pick; this table only lists them.
   * Same keys as the tables above (typeKey_). A type with no entry here has one answer.
   */
  var DEPRECIATION_CHOICE = { default: 'operating_expenses', options: [{ group: 'operating_expenses', label: 'expense' }, { group: 'non_current_assets', label: 'reduces fixed assets' }] };
  var ASSETS_CHOICE = { default: null, options: [{ group: 'current_assets', label: 'current asset' }, { group: 'non_current_assets', label: 'non-current asset' }] };
  var LIABILITIES_CHOICE = { default: null, options: [{ group: 'current_liabilities', label: 'current liability' }, { group: 'non_current_liabilities', label: 'non-current liability' }] };
  var CHOICES = {
    xero: {
      DEPRECIATN: DEPRECIATION_CHOICE,
      DEPRECIATION: DEPRECIATION_CHOICE,
      SUPERANNUATIONLIABILITY: { default: 'current_liabilities', options: [{ group: 'current_liabilities', label: 'current liability' }, { group: 'gst_and_statutory', label: 'statutory (tax office)' }] },
      ASSETS: ASSETS_CHOICE,
      LIABILITIES: LIABILITIES_CHOICE
    },
    qbo: { ASSETS: ASSETS_CHOICE, LIABILITIES: LIABILITIES_CHOICE }
  };
  function merged_(base, added) {
    return Object.assign({}, base, { accountTypes: Object.assign({}, base.accountTypes, added) });
  }
  var SOURCES = null; /* built once from the frozen map the pack hands in */
  /** "Non-current Asset" · "Accounts receivable (A/R)" · "Depreciation" → one key: letters and digits only, upper case, the bracketed part dropped (the same rule as reg-au-movein typeKey_) */
  function typeKey_(s) {
    return String(s == null ? '' : s).replace(/\([^)]*\)/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  }
  function lookup_(table, k) {
    if (Object.prototype.hasOwnProperty.call(table, k)) return table[k];
    var one = k.replace(/IES$/, 'Y').replace(/S$/, '');
    return one !== k && Object.prototype.hasOwnProperty.call(table, one) ? table[one] : null;
  }
  /** the plain top-level words 'Assets' and 'Liabilities' (current or not cannot be known): HELD and asked in 1.0.11, whatever the old plural fold would answer (Athi 15 Dec 2026) */
  var HELD = { ASSETS: true, LIABILITIES: true };
  function sourceOf_(source) {
    var k = String(source == null ? '' : source).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(SOURCES, k) ? SOURCES[k] : null;
  }
  /** a type → its group key, or null (no home here: the row is SKIPPED and said) */
  function groupFor(source, type) {
    var s = sourceOf_(source),
      k = typeKey_(type);
    return s && !HELD[k] ? lookup_(s.accountTypes, k) : null;
  }
  /** a type → { default, options: [{ group, label }] } when its class is a default the person may flip, else null */
  function choicesFor(source, type) {
    var key = String(source == null ? '' : source).trim().toLowerCase(),
      k = typeKey_(type);
    return Object.prototype.hasOwnProperty.call(CHOICES, key) && Object.prototype.hasOwnProperty.call(CHOICES[key], k) ? CHOICES[key][k] : null;
  }
  /** moveIn(base, supplyKinds): base = the frozen map (reg-au-movein moveIn(supplyKinds)) handed in by the pack; roleFor and the tax codes are its own, nothing is added to them */
  function moveIn(base, supplyKinds) {
    SOURCES = { xero: merged_(base.xero, XERO_ADDED), qbo: merged_(base.qbo, QBO_ADDED) };
    return {
      sources: base.sources,
      xero: SOURCES.xero,
      qbo: SOURCES.qbo,
      groupFor: groupFor,
      choicesFor: choicesFor,
      roleFor: base.roleFor,
      supplyKindFor: base.supplyKindFor,
      cite: base.cite + ' · v2 (AU 1.0.11): display type names from real exports, Xero DEPRECIATN = expense'
    };
  }
  var EXPORTS = { moveIn: moveIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUMoveIn2 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUMoveIn2 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.151.0 · reg-au-v1011 · sha256 1621c02be36cea036f8b8eceaf23d28c08bbe1ed4ae8682467262aac18ee3943 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1011.js — Australia's pack 1.0.11 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.11 changes from 1.0.10 (15 Dec 2026): moveIn, the Xero / QuickBooks account-type map (display names; Xero Depreciation = expense)
 * CALLED BY reg-au.js (overlay → the 1.0.10 pack)
 * FLOW      reg-au.js builds the 1.0.10 pack exactly as written ──▶ overlay(PACK_1_0_10) ──▶ moveIn from reg-au-movein2; 1.0.0 to 1.0.10 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.11: the map only. No tax figure, rate or rule moves.
  /** overlay(pack1010, map2, movein1) → { moveIn }: the new map (map2 = reg-au-movein2) built on the frozen one (movein1 = reg-au-movein), with the pack's own GST supply kinds handed in; nothing else changes */
  function overlay(pack1010, map2, movein1) {
    return { moveIn: map2.moveIn(movein1.moveIn(pack1010.tax.supplyKinds), pack1010.tax.supplyKinds) };
  }
  var EXPORTS = { overlay: overlay };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1011 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1011 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.153.0 · reg-au-v1012 · sha256 07c8260840f56645b04933d1a89b3e52c861f2b777ba891e2effd3c3eeaad219 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1012.js — Australia's pack 1.0.12 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.12 adds to 1.0.11 (16 Dec 2026, MOVEIN-GBOX-1): returns.movedin_purchases (a dated row: from which period the BAS reads the purchases a practice MOVED IN, by the GST line each carries) and the two row roles it names, `purchases_other` (G11) and `ppe_other` (G10), read by bas()
 * CALLED BY reg-au.js (overlay → the 1.0.11 pack); the api reads the row through tax-packs.rowAsOf and tags the moved-in rows with the roles the row names (never a country name in the api)
 * FLOW      reg-au.js builds the 1.0.11 pack exactly as written ──▶ overlay(PACK_1_0_11) ──▶ returns.movedin_purchases · returns.bas reads the two new roles beside its own; 1.0.0 to 1.0.11 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.12 (16 Dec 2026; Athi's yes in PM/ATHI-DECISIONS.md 16 Dec, item 1). A read of ledgers an imported book left without a role; bas() arithmetic is 1.0.11's, unchanged.
  /** the two row roles: G11 non-capital purchases on an imported expense ledger · G10 capital purchases on an imported fixed-asset ledger (no cost role of its own) */
  var PURCHASES_OTHER = 'purchases_other',
    PPE_OTHER = 'ppe_other';
  /** the role bas() 1.0.11 already counts for each: the new role is read exactly as that one (the sums and the box lists stay one definition) */
  var READ_AS = Object.freeze({ purchases_other: 'purchases', ppe_other: 'ppe_plant' });
  var SOURCE = 'MOVEIN-GBOX-1 (PM/MOVEIN-GBOX-1.md), Athi 16 Dec 2026 (PM/ATHI-DECISIONS.md, item 1): an imported ledger carries no role, so G10 / G11 read none of it; read by the GST input line of the same entry. Whether G11 counts GST-free and input-taxed purchases is ACC-351, unchanged. ATO label wording not re-fetched (ato.gov.au answered HTTP 403). The start date 2025-07-01 is a product choice (the first full year of the first moved-in books), not statute: a period before it reads G10 / G11 as before.';
  /**
   * returns.movedin_purchases: DATED ROWS read by tax-packs.rowAsOf on a period's first day. value 'gst_line' = a moved-in expense line counts at G11 (an asset line in the group `capital_group` at G10) only in an
   * entry that also carries a line on the GST input role. Wages, super, depreciation, interest and bank fees carry none. A period before `from`, or a pack without the row, is read as before.
   */
  var MOVEDIN_ROWS = Object.freeze([
    Object.freeze({
      key: 'returns.movedin_purchases',
      from: '2025-07-01',
      to: null,
      value: 'gst_line',
      level: 'read',
      roles: Object.freeze({ expense: PURCHASES_OTHER, capital: PPE_OTHER }),
      capital_group: 'non_current_assets',
      status: 'unconfirmed',
      source: SOURCE,
      verified_on: null
    })
  ]);
  /** bas(), with the two new row roles read as the roles it counts, and named in the label's `roles` list (the drill-down opens the rows by that list) */
  function withMovedInRoles(bas) {
    return function (options, rows) {
      var mapped = (rows || []).map(function (row) { return row && Object.prototype.hasOwnProperty.call(READ_AS, row.role) ? Object.assign({}, row, { role: READ_AS[row.role] }) : row; });
      var out = bas(options, mapped);
      if (out.labels.G11) out.labels.G11.roles = out.labels.G11.roles.concat([PURCHASES_OTHER]);
      if (out.labels.G10) out.labels.G10.roles = out.labels.G10.roles.concat([PPE_OTHER]);
      return out;
    };
  }
  /** overlay(pack1011) → { returns }: returns.movedin_purchases added and returns.bas reading the two new roles; nothing else changes */
  function overlay(pack1011) {
    return { returns: Object.freeze(Object.assign({}, pack1011.returns, { movedin_purchases: MOVEDIN_ROWS, bas: withMovedInRoles(pack1011.returns.bas) })) };
  }
  var EXPORTS = { overlay: overlay, PURCHASES_OTHER: PURCHASES_OTHER, PPE_OTHER: PPE_OTHER, MOVEDIN_ROWS: MOVEDIN_ROWS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1012 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1012 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.156.0 · reg-au-v1013 · sha256 998dc82897915bfb8506204ef5f81dae8a029ec43c1adce105338c35ec7dedc4 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1013.js — Australia's pack 1.0.13 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.13 changes in 1.0.12 (17 Dec 2026, G11-GST-FREE-1217): returns.g10_g11 (ONE inclusive row: the 1 Oct 2026 exclusive row is withdrawn) and returns.movedin_purchases (the tax-code reading,
 *           with the roles that are never purchases, named ONCE) · returns.bas reading G10 / G11 inclusive in every period
 * CALLED BY reg-au.js (overlay → the 1.0.12 pack); the api reads the row through tax-packs.rowAsOf (lib/books-movedin-tax.js: moved-in and posted ledgers, ONE reader) and never names a country
 * FLOW      reg-au.js builds 1.0.12 exactly as written ──▶ overlay(PACK_1_0_12) ──▶ returns.g10_g11 · returns.movedin_purchases · returns.bas reading both; 1.0.0 to 1.0.12 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.13 (17 Dec 2026; Athi 17 Dec, PM/ATHI-DECISIONS.md "follow your recommendation on both G11 questions"; spec docs/country/AU-G11-GST-FREE-PURCHASES-2026-12-17.md). bas() arithmetic is 1.0.12's; only the basis row and the exclusion list move.
  /**
   * The roles that are NEVER a purchase at G10 / G11 (pay, tax, non-cash, financing principal, the owner's own money): named ONCE here, read by the api's readers; bas() leaves them out by its own role lists (a test holds the two to the same set).
   * Interest paid and bank and merchant fees are NOT here: they FOLLOW THEIR TAX CODE (taxable, GST-free or input-taxed counts; BAS excluded or out of scope does not). 1.0.0 to 1.0.12 keep the three-role constant they were written with.
   */
  var NOT_PURCHASE_ROLES = Object.freeze([
    'wages', 'salary', 'superannuation', 'wages_payable', 'super_payable', 'payg_withholding_payable',
    'depreciation', 'accdep_buildings', 'accdep_computers', 'accdep_furniture', 'accdep_office', 'accdep_plant', 'accdep_vehicles',
    'loss_on_disposal', 'round_off', 'discount_allowed', 'bad_debts',
    'secured_loan', 'unsecured_loan', 'bank_od', 'drawings', 'capital'
  ]);
  /** the tax codes a line can carry (the move-in map's supply kinds): these COUNT at G10 / G11 · these do not · anything else is held and asked */
  var CODES = Object.freeze({
    count: Object.freeze(['taxable', 'gst_free', 'input_taxed']),
    out: Object.freeze(['bas_excluded', 'out_of_scope']),
    unknown: 'ask'
  });
  /** returns.g10_g11: ONE row, every period GST-INCLUSIVE (ATO: the amounts at G10 and G11 must include GST). The 1 Oct 2026 row of 1.0.12 (exclusive before it) is withdrawn here; 1.0.12 keeps it as written. */
  var G10_G11_ROWS = Object.freeze([
    Object.freeze({
      from: '2000-07-01',
      to: null,
      basis: 'inclusive',
      cite: 'ATO BAS instructions: the amounts reported at G10 and G11 include GST (read through search snippets; ato.gov.au answered HTTP 403). Athi 17 Dec 2026: inclusive for every period, the 1 Oct 2026 exclusive row is withdrawn (PM/ATHI-DECISIONS.md)',
      status: 'unconfirmed'
    })
  ]);
  var SOURCE = 'Athi 17 Dec 2026 (PM/ATHI-DECISIONS.md, "follow your recommendation on both G11 questions"); spec docs/country/AU-G11-GST-FREE-PURCHASES-2026-12-17.md. ATO "Step 4: calculating purchases using the calculation worksheet": everything reported at G14 (GST-free, input-taxed and other no-GST purchases) is also reported at G10 or G11 (search snippet; ato.gov.au answered HTTP 403, page not read). The roles in exclude_roles are not acquisitions from a supplier (pay, tax, non-cash, financing principal, owner money). No start date: every period that has the data.';
  /**
   * returns.movedin_purchases (1.0.13): value 'tax_code' = a role-less (moved-in or imported) expense line is decided BY ITS OWN TAX CODE, not by a GST line in the entry. codes.count counts at G11 (an asset line in the group
   * `capital_group` at G10, only with a GST line), codes.out stays out, any other code is held and asked, never guessed. A line the file gave no code is the unknown case. exclude_roles: the roles that are never purchases.
   */
  var MOVEDIN_ROWS = Object.freeze([
    Object.freeze({
      key: 'returns.movedin_purchases',
      from: '2000-07-01',
      to: null,
      value: 'tax_code',
      level: 'read',
      roles: Object.freeze({ expense: 'purchases_other', capital: 'ppe_other' }),
      capital_group: 'non_current_assets',
      exclude_roles: NOT_PURCHASE_ROLES,
      codes: CODES,
      status: 'unconfirmed',
      source: SOURCE,
      verified_on: null
    })
  ]);
  /**
   * bas() with G10 and G11 read GST-INCLUSIVE in every period. bas() itself (shared by every released version, its text frozen in the register) decides the basis from a constant dated by period, so it is not edited:
   * for a period it reads exclusive (before 1 Oct 2026) the SAME bas chain is asked once more for a period its own rows call inclusive, and ONLY G10, G11, their basis words are taken from that answer; everything else
   * (1A, 1B, 9, W1, W2, the credit waits) is the answer for the period asked. One calculation, one code path: no figure is worked out here.
   */
  function inclusiveEveryPeriod(pack1012) {
    var base = pack1012.returns.bas,
      inclusiveRow = pack1012.returns.g10_g11.filter(function (row) { return row.basis === 'inclusive'; }).pop(),
      asked = inclusiveRow ? inclusiveRow.from.slice(0, 7) : null; /* '2026-10': a monthly id that bas() dates to 1 Oct 2026 */
    return function (options, rows) {
      var out = base(options, rows);
      if (!asked || options.simpler || !/^GST-exclusive/.test(out.g10_g11_basis || '')) return out;
      var inc = base(Object.assign({}, options, { period: asked }), rows);
      out.labels.G10 = inc.labels.G10; out.labels.G11 = inc.labels.G11; out.g10_g11_basis = inc.g10_g11_basis;
      return out;
    };
  }
  /** overlay(pack1012) → { returns }: g10_g11 and movedin_purchases replaced, bas reading the basis every period; nothing else changes */
  function overlay(pack1012) {
    return { returns: Object.freeze(Object.assign({}, pack1012.returns, { g10_g11: G10_G11_ROWS, movedin_purchases: MOVEDIN_ROWS, bas: inclusiveEveryPeriod(pack1012) })) };
  }
  var EXPORTS = { overlay: overlay, NOT_PURCHASE_ROLES: NOT_PURCHASE_ROLES, CODES: CODES, G10_G11_ROWS: G10_G11_ROWS, MOVEDIN_ROWS: MOVEDIN_ROWS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1013 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1013 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.157.0 · reg-au-v1014 · sha256 55a5a9f84510379abe48e2c0f32bf89bdbbc29ac308e1d5e5a2eac1fed7e675e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1014.js — Australia's pack 1.0.14 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank-recon rules; the words are cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.14 changes in 1.0.13: bank.charge_classes and bank.suggest (the phrase 'account servicing fee': a bank ACCOUNT fee, input-taxed, no credit, on 6095) and bank.keywords.default.tax_office (the tax office by its full name)
 * CALLED BY reg-au.js (overlay → the 1.0.13 pack); bank-recon.suggest reads bank.keywords, bank-entry.chargeClass and suggestTaxKind read the two tables; no engine names a country
 * FLOW      reg-au.js builds 1.0.13 exactly as written ──▶ overlay(PACK_1_0_13) ──▶ bank words and the two fee tables widened; 1.0.0 to 1.0.13 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.14 (17 Dec 2026, lane au-bank-words-1217): a real ANZ business statement read through the reader proposed 34 of 249 lines; its four "ACCOUNT SERVICING FEE" lines named no rule. WHOLE phrases only, never a bare "fee" or "servicing" (a vehicle servicing fee on a card is not a bank charge).
  /** the words for a payment to the tax office, as the bank prints them besides the bare ATO (the pack already carries ATO, BAS, TAX OFFICE, ACTIVITY STATEMENT) */
  var TAX_OFFICE_ADDED = Object.freeze(['AUSTRALIAN TAXATION OFFICE', 'TAXATION OFFICE']);
  /** the account-fee phrase the two tax-kind tables learn: an account servicing fee is an account fee (input-taxed); the same veto words stay (merchant, terminal, card, gst ...) */
  var PHRASE_ADDED = 'account servicing fee';
  function plus(list, added) {
    return Object.freeze((list || []).concat(added.filter(function (word) { return (list || []).indexOf(word) < 0; })));
  }
  function widenRow(row) {
    return row.id === 'account_fee' ? Object.freeze(Object.assign({}, row, { phrases: plus(row.phrases, [PHRASE_ADDED]) })) : row;
  }
  /** overlay(pack1013) → { bank }: the keywords and the two fee tables widened; every other member of the bank block is the 1.0.13 one */
  function overlay(pack1013) {
    var bank = pack1013.bank,
      words = Object.assign({}, bank.keywords.default, {
        tax_office: plus(bank.keywords.default.tax_office, TAX_OFFICE_ADDED)
      });
    return {
      bank: Object.assign({}, bank, {
        keywords: Object.assign({}, bank.keywords, { default: Object.freeze(words) }),
        suggest: Object.freeze(bank.suggest.map(widenRow)),
        charge_classes: Object.freeze(bank.charge_classes.map(widenRow))
      })
    };
  }
  var EXPORTS = { overlay: overlay, TAX_OFFICE_ADDED: TAX_OFFICE_ADDED, PHRASE_ADDED: PHRASE_ADDED };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1014 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1014 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.158.0 · reg-au-v1015 · sha256 2fb3025c85800bedffcea3821006c87552d06c0f8924c99840228a56a5bcee9a — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1015.js — Australia's pack 1.0.15 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank-recon payee key; the words are cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.15 adds to 1.0.14: bank.payeeKey { lead, via, place } (the bank's own lead wording, the payment intermediaries and the place words that bank-recon.keyOf takes off a narration to name the payee)
 * CALLED BY reg-au.js (overlay → the 1.0.14 pack); bank-recon.keyOf reads bank.payeeKey; no engine names a country
 * FLOW      reg-au.js builds 1.0.14 exactly as written ──▶ overlay(PACK_1_0_14) ──▶ bank.payeeKey added; 1.0.0 to 1.0.14 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.15 (18 Dec 2026, lane payee-memory-1218, REQ-BANK-PAYEE-MEMORY B1): bank wording only, no statute; positional lead phrases (taken off at the START of a narration only), intermediaries (taken off only when a word follows) and place words.
  var PAYEE_KEY = Object.freeze({
    lead: Object.freeze(['VISA DEBIT PURCHASE CARD', 'VISA PURCHASE', 'DEBIT CARD PURCHASE', 'ANZ MOBILE BANKING PAYMENT TO', 'ANZ INTERNET BANKING BPAY', 'ANZ INTERNET BANKING PAYMENT TO', 'PAYMENT FROM', 'PAYMENT TO', 'PAYMENT REF', 'TRANSFER FROM', 'TRANSFER TO', 'EFTPOS', 'CARD ENTRY AT']),
    via: Object.freeze(['PAYPAL', 'SQ', 'SUMUP', 'ZLR']),
    place: Object.freeze(['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'AU', 'AUS', 'AUSTRALIA', 'PTY', 'LTD', 'LIMITED'])
  });
  /** overlay(pack1014) → { bank }: every member of the bank block is the 1.0.14 one, plus payeeKey */
  function overlay(pack1014) {
    return { bank: Object.assign({}, pack1014.bank, { payeeKey: PAYEE_KEY }) };
  }
  var EXPORTS = { overlay: overlay, PAYEE_KEY: PAYEE_KEY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1015 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1015 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.161.0 · reg-au-v1016 · sha256 f301395df23029cbbf35a316aa890887717cf4c2916de9c4056198f6ad70b396 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1016.js — Australia's pack 1.0.16 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank line list; the chart is cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.16 adds to 1.0.15: expense_classes gains the ledger role `purchases` (5000), so "Purchases" is listed as an answer on the bank line (FW2-01c, 19 Dec 2026)
 * CALLED BY reg-au.js (overlay → the 1.0.15 pack); bank-entry reads expense_classes; BAS G11 reads the EXPENSE_CLASSES_AU const and the role list in reg-au.js, so this row cannot count a purchase twice
 * FLOW      reg-au.js builds 1.0.15 exactly as written ──▶ overlay(PACK_1_0_15) ──▶ expense_classes + purchases; 1.0.0 to 1.0.15 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.16 (19 Dec 2026, lane au-purchases-1219): no statute; the ledger 5000 Purchases already exists in every AU chart, only the bank answer list lacked it. No since_version (every shop already holds the code).
  var PURCHASES = Object.freeze({ role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' });
  /** overlay(pack1015) → { expense_classes }: the 1.0.15 list plus Purchases */
  function overlay(pack1015) {
    return { expense_classes: pack1015.expense_classes.concat([PURCHASES]) };
  }
  var EXPORTS = { overlay: overlay, PURCHASES: PURCHASES };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1016 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1016 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.167.0 · reg-au-v1017 · sha256 fa3af8fd3d1147ffb76d9029fc6c985565d15660332dfbf76be16cf4f04d79d0 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1017.js — Australia's pack 1.0.17 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rows read by cb-country, AU-PAYROLL-ROWS-VERIFIED.md rows 1, 1a, 1b, 1c, 2, 2b, 3)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.17 adds to 1.0.16: `payrollWords` (the labels of the pay facts, read by the web) and `payroll` — the PAYG withholding coefficients (Taxation Administration (Withholding Schedules) Instrument 2026, F2026L00716, Schedules 1, 8 and 15), the super rate and the payday-super row, as DATA. Coefficients are integer ten-thousandths (0.1500 = 1500); the only non-minor numbers in the file.
 * CALLED BY reg-au.js (overlay → the 1.0.16 pack); read ONLY by src/reg-au-payg.js. Nothing in the api or the web calls it: the calculation door stays off until the owner turns a pack version on in a shop.
 * FLOW      reg-au.js builds 1.0.16 exactly as written ──▶ overlay(PACK_1_0_16) ──▶ payroll added, scope.partial.payroll added (scope.out.payroll kept); 1.0.0 to 1.0.16 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.17 (22 Dec 2026, PPL-60, lane ppl60-pack-1222). LAW-CHANGE LOG: first payroll rows; Schedules 1, 8, 15 "last updated on 1 July 2026"; instrument version 0 (start 2026-06-12) read as current and latest on api.prod.legislation.gov.au, 22 Dec 2026. Left OUT on purpose (owner decision 22 Dec, rec 7): the 27th fortnight and 53rd week extras, the Medicare levy adjustment, tax offsets, quarterly pays, lump sums, allowances, leave loading.
  /** a bracket is [upTo, a, b]: the first bracket whose upTo is above the whole dollars of the weekly equivalent x applies (null = no limit); y = a x - b, a and b in ten-thousandths */
  /** deepFreeze_(o) → o with every nested object and array frozen */
  function deepFreeze_(o) { Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === "object") deepFreeze_(o[k]); }); return Object.freeze(o); }
  var B = function (rows) { return Object.freeze(rows.map(function (r) { return Object.freeze(r); })); };
  var SCALES = Object.freeze({
    1: B([[188, 1500, 1500], [371, 2084, 110185], [515, 1790, 1066], [932, 3227, 741674], [2246, 3200, 716508], [3303, 3900, 2288816], [null, 4700, 4931893]]),
    2: B([[362, 0, 0], [538, 1500, 543462], [673, 2500, 1082135], [721, 1700, 543473], [865, 1790, 608377], [1282, 3227, 1851935], [2596, 3200, 1817319], [3653, 3900, 3634627], [null, 4700, 6557704]]),
    3: B([[2596, 3000, 3000], [3653, 3700, 1817308], [null, 4500, 4740385]]),
    5: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [1282, 3027, 1851923], [2596, 3000, 1817308], [3653, 3700, 3634615], [null, 4500, 6557692]]),
    6: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [908, 3027, 1851923], [1135, 3527, 2306135], [1282, 3127, 1851923], [2596, 3100, 1817308], [3653, 3800, 3634615], [null, 4600, 6557692]])
  });
  /* Schedule 8, the "with study and training support loans debt" scales: the payee is withheld on ONE of these (the schedule says to set them up as separate scales) */
  var SCALES_LOAN = Object.freeze({
    1: B([[188, 1500, 1500], [371, 2084, 110185], [515, 1790, 1066], [932, 3227, 741674], [987, 3200, 716508], [2144, 4700, 2197124], [2246, 4900, 2626035], [2727, 5600, 4198343], [3303, 4900, 2288816], [null, 5700, 4931893]]),
    2: B([[362, 0, 0], [538, 1500, 543462], [673, 2500, 1082135], [721, 1700, 543473], [865, 1790, 608377], [1282, 3227, 1851935], [1337, 3200, 1817319], [2494, 4700, 3822935], [2596, 4900, 4321846], [3577, 5600, 6139154], [3653, 4900, 3634627], [null, 5700, 6557704]]),
    3: B([[1337, 3000, 3000], [2494, 4500, 2005615], [2596, 4700, 2504527], [3577, 5400, 4321835], [3653, 4700, 1817308], [null, 5500, 4740385]]),
    5: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [1282, 3027, 1851923], [1337, 3000, 1817308], [2494, 4500, 3822923], [2596, 4700, 4321835], [3577, 5400, 6139142], [3653, 4700, 3634615], [null, 5500, 6557692]]),
    6: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [908, 3027, 1851923], [1135, 3527, 2306135], [1282, 3127, 1851923], [1337, 3100, 1817308], [2494, 4600, 3822923], [2596, 4800, 4321835], [3577, 5500, 6139142], [3653, 4800, 3634615], [null, 5600, 6557692]])
  });
  /* Schedule 8, the component alone (kept for the payslip split): scales 2, 3, 5, 6 read the "claimed" table (tax-free threshold or foreign resident), scale 1 the "none" one */
  var LOAN_COMPONENT = Object.freeze({
    claimed: B([[1337, 0, 0], [2494, 1500, 2005615], [3577, 1700, 2504527], [null, 1000, 0]]),
    none: B([[987, 0, 0], [2144, 1500, 1480615], [2727, 1700, 1909527], [null, 1000, 0]])
  });
  var PAYROLL = Object.freeze({
    source: Object.freeze({ title: 'Taxation Administration (Withholding Schedules) Instrument 2026', instrument: 'F2026L00716', url: 'https://www.legislation.gov.au/F2026L00716/asmade/2026-06-12/text/original/word', version: '0 (start 2026-06-12)', read: '2026-12-14 text; 2026-12-22 version check', status: 'read', fixtures: 'Schedule 1 Sample data (720 values, tests/fixtures/au-payg-sample-2026-27.json); Schedule 8 and 15 worked examples only' }),
    covers_from: '2026-07-01', /* the schedules say "last updated on 1 July 2026" */
    covers_to: '2027-06-30', /* the 2026-27 income year; the reader refuses a pay date outside, never carries these amounts on */
    rounding: 'nearest dollar, 50 cents up, done directly on the integer product (exact; money.roundWhole is a float rounder and is not used); a result below nil is nil',
    periods: Object.freeze(['weekly', 'fortnightly', 'monthly']),
    scales: SCALES,
    scales_loan: SCALES_LOAN,
    loan_component: LOAN_COMPONENT,
    /* Scale 4 (no TFN): cents ignored on the earnings and on the result. HAND-CHECKED, NOT OFFICIAL: the instrument has no sample table for it (hand case 5 only) */
    scale4: Object.freeze({ resident_e4: 4700, foreign_e4: 4500, official_sample: false }),
    /* Schedule 15 Table A for 2026-27: by the total paid to the worker in the income year BEFORE this payment, in cents. Column 2 reads "less than $45,001", column 3 "from $45,001 to $135,000", column 4 "from $135,001 to $190,000", column 5 "more than $190,000" (the instrument leaves A$135,000.01 to .99 unplaced: the reader refuses it) */
    whm: Object.freeze({ bands: Object.freeze([Object.freeze({ lt_minor: 4500100, a_e4: 1500 }), Object.freeze({ from_minor: 4500100, to_minor: 13500000, a_e4: 3000 }), Object.freeze({ from_minor: 13500100, to_minor: 19000000, a_e4: 3700 }), Object.freeze({ over_minor: 19000000, a_e4: 4500, top: true })]), no_tfn_e4: 4500 }),
    /* super: its own dated rows. 12% is read in SGAA 1992 s.17A(2) of the compilation effective 1 July 2026 (the statute's own start date is not verified here); rounded half up to the cent per pay run line (owner decision 22 Dec, B-Q3: an ENGINE decision, no rule found in the Act text) */
    super: Object.freeze({ rate_e4: 1200, from: '2026-07-01', to: null, cite: 'SGAA 1992 s.17A(2), compilation effective 2026-07-01', rounding: 'half up to the cent', maximum_contributions_base: null /* UNVERIFIED, left out */ }),
    payday_super: Object.freeze({ due_business_days: 7, from: '2026-07-01', cite: 'SGAA 1992 s.6(1) "usual period": ending on the seventh business day after the QE day', business_day: 'not a Saturday or Sunday, and not a day that is a public holiday for the whole of any State, the ACT or the NT', holidays_note: 'days = whole-jurisdiction public holidays from the draft rows PACK-ROWS-PAYROLL-AU.json (scope state, not a part-day, dated), 2026-07-01 to 2027-12-31; list_status is the owner brief of 22 Dec (NSW, QLD, WA, SA read 5 Dec 2026; VIC, TAS, ACT, NT UNVERIFIED, pages refused), not the per-row flag of the draft file. part_day_days (Christmas Eve, New Year Eve from 18:00 or 19:00) are NOT skipped: whether a part-day is a holiday "for the whole of" a State is an open reading (cb-country with Athi), the date says so when it touches one', holidays_through: '2027-12-31', holidays_gaps: Object.freeze([Object.freeze({ jurisdiction: 'VIC', what: 'Friday before the AFL Grand Final 2027, date not yet set', from: '2027-09-17', to: '2027-10-08' })]), holidays: deepFreeze_({NSW:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},QLD:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-26','2027-05-03','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2027-12-24']},WA:{list_status: 'verified',days: ['2026-09-28','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-01','2027-03-26','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-06-07','2027-09-27','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},SA:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2026-12-31','2027-12-24','2027-12-31']},VIC:{list_status: 'unverified',days: ['2026-09-25','2026-11-03','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-06-14','2027-11-02','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},TAS:{list_status: 'unverified',days: ['2026-12-25','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-29','2027-03-30','2027-04-25','2027-06-14','2027-12-25','2027-12-27','2027-12-28'],part_day_days: []},ACT:{list_status: 'unverified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-05-31','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},NT:{list_status: 'unverified',days: ['2026-08-03','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-26','2027-05-03','2027-06-14','2027-08-02','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2026-12-31','2027-12-24','2027-12-31']}}), due_date_function: true })
  });
  /** payrollWords: the words a person reads for each country pay fact (the keys the api's data/pay-pack-keys.json allows); a page reads them, never a copy. Labels only, no rule. */
  var PAYROLL_WORDS = deepFreeze_({
    facts: {
      tax_free_threshold: 'Claims the tax-free threshold',
      tfn_declaration_held: 'Tax file number declaration held',
      scale: 'Tax scale',
      student_loan: 'Study and training loan',
      whm: 'Working holiday maker',
      fund_abn: 'Fund ABN',
      fund_usi: 'Fund USI',
      offsets_claimed: 'Tax offsets claimed',
      medicare_adjustment: 'Medicare levy adjustment',
      foreign_resident: 'Foreign resident'
    }
  });
  /** overlay(pack1016) → { payroll, scope }: scope.out.payroll is KEPT (the api and web read it to tell a shop payroll is not done in ChitBridge yet, and the door is off); scope.partial.payroll is added beside it, everything else is the 1.0.16 member */
  function overlay(pack1016) {
    var partial = Object.assign({}, pack1016.scope.partial, { payroll: 'PAYG withholding (Schedules 1, 8, 15 for weekly, fortnightly and monthly pays), super 12% and the payday-super row are data here; STP, offsets, Medicare adjustment, extra pay periods, lump sums, allowances, and leave loading are not; the super due date is a function over data but stays PROVISIONAL until the VIC, TAS, ACT and NT holiday lists are verified' });
    return { payroll: PAYROLL, payrollWords: PAYROLL_WORDS, scope: Object.assign({}, pack1016.scope, { partial: partial }) };
  }
  var EXPORTS = { overlay: overlay, PAYROLL: PAYROLL, PAYROLL_WORDS: PAYROLL_WORDS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1017 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1017 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.169.0 · reg-au-v1018 · sha256 7d0ac4d577176e58f5ea7af3b6546d44b7a7a854c40cb2ff4328bac614a988de — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1018.js — Australia's pack 1.0.18 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.18 adds to 1.0.17: the ledger role `deductions_payable` (2440), where the amounts held back from staff pay after tax (union fees, a loan repayment, child support) wait until they are paid on to their owner (PAY-DED-1a)
 * CALLED BY reg-au.js (overlay → the 1.0.17 pack); read by posting-pay-run.js (the pay_run rule) through the pack's accountOf, never by a country name
 * FLOW      reg-au.js builds 1.0.17 exactly as written ──▶ overlay(PACK_1_0_17) ──▶ ledgers + the 2440 row; 1.0.0 to 1.0.17 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.18 (22 Dec 2026, PAY-DED-1a): no statute sets the account; Fair Work Regulations 2009 reg 3.33(1)(c) and 3.46(2) require deductions to be recorded and shown on the pay slip. A deduction is not tax withheld, so it never books to PAYG withholding payable. `since_version` lets the api's additive chart step add the ledger to a shop restamped to 1.0.18 or later.
  var DEDUCTIONS_PAYABLE = Object.freeze({ role: 'deductions_payable', code: '2440', name: 'Staff deductions payable', group: 'current_liabilities', since_version: '1.0.18' });
  /** overlay(pack1017) → { ledgers }: the 1.0.17 ledgers plus Staff deductions payable */
  function overlay(pack1017) {
    return { ledgers: pack1017.ledgers.concat([DEDUCTIONS_PAYABLE]) };
  }
  var EXPORTS = { overlay: overlay, DEDUCTIONS_PAYABLE: DEDUCTIONS_PAYABLE };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1018 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1018 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.176.0 · reg-au-v1019 · sha256 2a96ad040f635f322fec9a937a7cba0f6e0ee253c068f469d2150a199363076e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1019.js — Australia's pack 1.0.19 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.19 corrects in 1.0.18: `payroll.super`, the super guarantee percentage, now 12% from 2025-07-01 (1.0.17 and 1.0.18 start the 12% row on 2026-07-01)
 * CALLED BY reg-au.js (overlay → the 1.0.18 pack); read by reg-au-payg.js superFor and superDueFor through payroll.super, never by a country name
 * FLOW      reg-au.js builds 1.0.18 exactly as written ──▶ overlay(PACK_1_0_18) ──▶ payroll with the corrected super row; 1.0.0 to 1.0.18 stay registered as written (previous), so a figure lodged on 1.0.17 or 1.0.18 keeps its version
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.19 (23 Dec 2026, au-super12-1223, LAW-CHANGE LOG; owner yes 23 Dec 2026): SGAA 1992 s.19(2) item 13 reads "Year starting on or after 1 July 2025: 12" (legislation.gov.au compilation C2004A04402, read by cb-country 23 Dec 2026). The pack is the ONE home of the super rate; no other file may spell it.
  var SUPER = Object.freeze({ rate_e4: 1200, from: '2025-07-01', to: null, cite: 'SGAA 1992 s.19(2) item 13: "Year starting on or after 1 July 2025: 12" (legislation.gov.au C2004A04402, read by cb-country 2026-12-23)', rounding: 'half up to the cent', maximum_contributions_base: null /* UNVERIFIED, left out */ });
  /** overlay(pack1018) → { payroll }: the 1.0.18 payroll member with the super row starting 2025-07-01; every other row is the 1.0.18 value */
  function overlay(pack1018) {
    return { payroll: Object.freeze(Object.assign({}, pack1018.payroll, { super: SUPER })) };
  }
  var EXPORTS = { overlay: overlay, SUPER: SUPER };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1019 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1019 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.176.0 · reg-au-v1020 · sha256 9da2640556e455e49a1f6c3bc7d06b8ebd2155d38edd5e545a09ed0066a486ae — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1020.js — Australia's pack 1.0.20 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.20 changes in 1.0.19: returns.basis, narrowing rule R9 (cash basis). A credit note on a SALE that was paid IN FULL before the note is a decreasing adjustment of the period in which the note is held, so the sale is no longer held; part-paid, unpaid, purchase and any other case stay held exactly as 1.0.6 held them.
 * CALLED BY reg-au.js (overlay → the 1.0.19 pack); read by gst-returns.returnFor through returns.basis.read, by the api's cash read through attribute and pending
 * FLOW      host documents + allocations ──▶ released_() decides per document ──▶ the 1.0.19 basis functions, unchanged, on the copy; 1.0.0 to 1.0.19 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.20 (23 Dec 2026, au-super12-1223, owner yes 23 Dec 2026): pure, no clock. Law as quoted by cb-country (ledger 23 Dec 2026, AU-RULES-UNSURE-2026-11-28 section 1); the BAS label of the decrease is UNCONFIRMED (the ATO pages answered 403) and is NOT moved here.
  var PAYER_KINDS = Object.freeze(['payment', 'receipt']);
  /** R9a: the narrowing, as data. status 'read' = the statute text as quoted by cb-country from legislation.gov.au; the builder did not re-read it. */
  var R9A = Object.freeze({
    status: 'read',
    cite: 'GST Act 1999 s 19-10(2)(b) (a change to the previously agreed consideration is an adjustment event), s 19-55 (a decreasing adjustment when the corrected GST amount is less), s 29-20(1) (attributable to the tax period in which you become aware of the adjustment), s 29-20(3) (with no adjustment note held: the first period lodged while holding it), s 29-75(1) (named by cb-country, wording not quoted here); as quoted by cb-country, 28 Nov and 23 Dec 2026',
    rule: 'cash basis, a SALE paid in full before the credit note: the note is a decreasing adjustment of the period in which it is held, the sale is attributed as if the note did not exist; part-paid, unpaid and purchases stay held',
    bas_label: 'UNCONFIRMED: the ATO search excerpt (How to make adjustments) says decreasing adjustments are reported at 1B; the page itself was not read (HTTP 403). The pack still lands the reversing tax line in 1A as before (net 1A minus 1B is the same); no label is moved in 1.0.20.'
  });
  var CREDIT_NOTE_WORDS = 'A credit note or refund is on this document and the sale was not paid in full before it (or it is a purchase, or the note date or the total is missing, or something other than a payment or receipt was applied). How it counts on the cash basis, and the BAS box it goes at, is not confirmed yet (ATO adjustments page not read), so the document is not counted.';
  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /** the sum of the payments dated on or before a day (the same reading as reg-au-v106 paidBy_, which a byte pin keeps from being exported: tests/au-v106-byte-pin) */
  function paidBy_(payments, day) {
    var sum = 0;
    payments.forEach(function (item) { if (day_(item.on) && day_(item.on) <= day) sum += Number(item.amount_minor || 0); });
    return sum;
  }
  /**
   * released_(doc, allocs): true when the document is a SALE held only as 'credit_note' (or not held at all: the notes make the hold), every note carries its own date, every allocation names its kind (payment, receipt or credit_note, none reversed),
   * and the payments dated on or before the FIRST note add up to the sale's total exactly. The test names the note's date, never the period read, so one document reads the same in every period.
   */
  function released_(doc, allocs) {
    if (!doc || (doc.held && doc.held !== 'credit_note') || doc.kind !== 'sale' || !Array.isArray(doc.notes) || !doc.notes.length || !Number.isSafeInteger(doc.gross_minor) || !(doc.gross_minor > 0)) return false;
    var days = doc.notes.map(function (note) { return day_(note && note.date); });
    if (days.some(function (day) { return !day; })) return false;
    var payments = [];
    for (var at = 0; at < allocs.length; at++) {
      var item = allocs[at];
      if (item.reversed) return false;
      if (PAYER_KINDS.indexOf(item.kind) >= 0) payments.push(item); else if (item.kind !== 'credit_note') return false;
    }
    return paidBy_(payments, days.slice().sort()[0]) === doc.gross_minor;
  }
  /** the rows that take a HELD document's credit notes back out of the period: each note's own posted lines (the host hands the ones posted inside the period, as it does for doc.posted), reversed */
  function heldNoteRows_(documents) {
    var rows = [];
    (documents || []).forEach(function (doc) {
      if (!doc || doc.held !== 'credit_note' || !Array.isArray(doc.notes)) return;
      doc.notes.forEach(function (note) {
        ((note && note.posted) || []).forEach(function (line) { var row = { role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }; if (line.code != null) row.code = String(line.code); rows.push(row); });
      });
    });
    return rows;
  }
  /** prepared_(given) → { documents, allocations }: a document that carries notes and is not released is HELD as 'credit_note' even with no allocation row (the hold fires from the notes themselves); a released one loses its held flag and its credit-note allocations; everything else is the same object (a copy only when something changes) */
  function prepared_(given) {
    var documents = given && given.documents, allocations = (given && given.allocations) || [];
    if (!Array.isArray(documents)) return { documents: documents, allocations: given && given.allocations };
    var byDoc = {}, free = {}, any = false;
    allocations.forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    var next = documents.map(function (doc) {
      if (!doc) return doc;
      if (!released_(doc, byDoc[doc.ref] || [])) {
        if (!doc.held && Array.isArray(doc.notes) && doc.notes.length) { any = true; return Object.assign({}, doc, { held: 'credit_note' }); }
        return doc;
      }
      any = true; free[doc.ref] = true;
      var copy = Object.assign({}, doc); delete copy.held;
      return copy;
    });
    if (!any) return { documents: documents, allocations: given.allocations };
    return { documents: next, allocations: allocations.filter(function (item) { return !(item && free[item.doc] && item.kind === 'credit_note'); }) };
  }
  /** the 1.0.19 basis with attribute, pending and read asking released_() first; every other member is the 1.0.19 one, rules gain R9a and held.credit_note its narrower words */
  function narrowedBasis(basis) {
    var through = function (given) { return Object.assign({}, given, prepared_(given)); };
    var only = function (rows, code) { return code == null ? rows : rows.filter(function (row) { return String(row.code) === String(code); }); };
    var held = Object.freeze(Object.assign({}, basis.held, { credit_note: Object.freeze(Object.assign({}, basis.held.credit_note, { words: CREDIT_NOTE_WORDS })) }));
    return Object.freeze(Object.assign({}, basis, {
      attribute: function (input) {
        var given = through(input || {}), out = basis.attribute(given);
        if (out && out.ok && out.mode === 'cash') out.note_rows = heldNoteRows_(given.documents);
        return out;
      },
      pending: function (input) { return basis.pending(through(input || {})); },
      merge: function (movements, documents, result, onlyCode) {
        var rows = basis.merge(movements, documents, result, onlyCode);
        return result && result.mode === 'cash' && result.note_rows ? rows.concat(only(result.note_rows, onlyCode)) : rows;
      },
      read: function (movements, given) {
        if (!given || !Array.isArray(given.documents)) return basis.read(movements, given);
        var prepared = through(given), out = basis.read(movements, prepared);
        if (out && out.ok && out.answer && out.answer.tax_basis === 'cash') out.rows = out.rows.concat(only(heldNoteRows_(prepared.documents), given.only_code));
        return out;
      },
      rules: Object.freeze(Object.assign({}, basis.rules, { R9a: R9A })),
      held: held,
      status: basis.status + '; R9a (a credit note on a sale paid in full) read from cb-country\'s quotes, its BAS label UNCONFIRMED'
    }));
  }
  /** overlay(pack1019) → { returns }: returns.basis narrowed as above; nothing else changes */
  function overlay(pack1019) {
    return { returns: Object.freeze(Object.assign({}, pack1019.returns, { basis: narrowedBasis(pack1019.returns.basis) })) };
  }
  var EXPORTS = { overlay: overlay, R9A: R9A };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1020 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1020 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.177.0 · reg-au-v1022 · sha256 7b0ccbadb034d18f701066f8da3fe69a1c8c90425310dc591e8875aaec062990 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1022.js — Australia's pack 1.0.22 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.22 changes in 1.0.21 (24 Dec 2026, lane payg-1224): returns.payg (ONE row from 2026-07-01, the start of FY27, and the sentence an unread W1 / W2 box shows) and
 *           returns.bas reading W1 / W2 for every period that row covers
 * CALLED BY reg-au.js (overlay → the 1.0.21 pack); gst-returns.js fromBas_ reads returns.payg.unread_note; the api reads returns.payg's tag and roles and never names a country
 * FLOW      reg-au.js builds 1.0.21 exactly as written ──▶ overlay(PACK_1_0_21) ──▶ returns.payg (one row) · returns.bas answering W1 / W2 from 1 July 2026; 1.0.0 to 1.0.21 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.22 (24 Dec 2026, the owner's decision in PM/ATHI-DECISIONS.md: the BAS counts wages and PAYG withheld from 1 July 2026, not 1 Oct 2026). The day is OUR start (FY27), not a tax-office date. Pure; no clock.
  /** the first day W1 / W2 are read from, and the same day in the words the empty box shows (tests/au-payg-july-1022.test.js ties the two: move one without the other and it fails) */
  var FROM = '2026-07-01';
  var UNREAD_NOTE = 'worked out here from 1 July 2026; for earlier periods take it from your payroll';
  /** returns.payg of 1.0.22: the tag and the roles are 1.0.7's, unchanged; ONE row from FROM; unread_note is the sentence of a W1 / W2 box in a period before it */
  function paygFrom(previousPayg) {
    return Object.freeze(Object.assign({}, previousPayg, {
      unread_note: UNREAD_NOTE,
      rows: Object.freeze([
        Object.freeze({
          from: FROM,
          to: null,
          basis: 'pay_run',
          cite: 'The first day is the owner\'s decision of 24 Dec 2026 (pay runs entered from the start of the 2026-27 financial year are counted), not a tax-office date. The basis is 1.0.7\'s, unchanged: QuickBooks Online AU help (BAS-W1 on the wage expense line, BAS-W2 on the PAYG liability line, the journal dated to the pay day), read 4 Dec 2026. ATO PAYG withholding labels, the pay-day basis, super outside W1 and salary sacrifice are NOT VERIFIED against the ATO',
          status: 'unconfirmed'
        })
      ])
    }));
  }
  /** the first day of a BAS period id: '2026-Q1' (Jul-Sep 2026) → 2026-07-01 · '2026-07' → 2026-07-01; null when unreadable (the same reading as 1.0.7, whose own copy is not exported and whose file is frozen) */
  function periodStart_(period) {
    var quarter = /^(\d{4})-Q([1-4])$/.exec(String(period)),
      month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
    if (quarter) return quarter[1] + '-' + ['07', '10', '01', '04'][Number(quarter[2]) - 1] + '-01';
    return month ? month[1] + '-' + month[2] + '-01' : null;
  }
  /** the row in force for a period's first day; null when none covers it */
  function rowFor(payg, period) {
    var day = periodStart_(period),
      found = null;
    payg.rows.forEach(function (row) {
      if (day != null && row.from <= day && (row.to == null || day <= row.to)) found = row;
    });
    return found;
  }
  /**
   * bas() answering W1 / W2 from 1 July 2026. 1.0.7's bas() (shared by every released version, its text frozen) decides from ITS row dated 2026-10-01, so it is not edited: for a period before that day which the new
   * row covers, the SAME chain is asked once more, with the same rows, for a period its own row covers (the shape of reg-au-v1013 inclusiveEveryPeriod), and ONLY W1, W2 and the basis word are taken from that answer
   * (the pay-run tally does not read the period). The per-liability amounts are then made again by the one dueOf (1.0.8). Every other label and figure is the answer for the period asked.
   */
  function overlay(pack1021) {
    var base = pack1021.returns.bas,
      payg = paygFrom(pack1021.returns.payg),
      asked = pack1021.returns.payg.rows[0].from.slice(0, 7); /* '2026-10': a monthly id that 1.0.7 dates to its own first day */
    function basFromJuly(options, rows) {
      var out = base(options, rows),
        row = out.labels && !out.labels.W1 ? rowFor(payg, options && options.period) : null;
      if (!row) return out;
      var again = base(Object.assign({}, options, { period: asked }), rows),
        amountsOwed;
      out.labels.W1 = again.labels.W1;
      out.labels.W2 = again.labels.W2;
      out.payg_basis = row.basis;
      amountsOwed = pack1021.returns.dueOf(out);
      out.payg_payable_minor = amountsOwed.payg;
      out.total_payable_minor = amountsOwed.total;
      return out;
    }
    return { returns: Object.freeze(Object.assign({}, pack1021.returns, { payg: payg, bas: basFromJuly })) };
  }
  var EXPORTS = { overlay: overlay, rowFor: rowFor, FROM: FROM };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1022 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1022 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.182.0 · reg-au · sha256 0fa55c471a78451bae334351e4e927db43d5ed60384396a8c6d00d83d8e5977f — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-au. Edited ONLY in chitbridge-engines/src/reg-au.js; every platform adopts a released version of it. */
/*
 * OWNS      the Australia regulation pack: its chart, AASB 101 lines, Division 40 depreciation, GST 10% with its supply kinds, the BAS periods and labels, the dated penalty unit and records rules, as data.
 * CALLED BY regulation.js (the registry), tax-packs.js (its tax member), gst-returns.js (the BAS), the api and the web (adopted copies).
 * FLOW      loaded by the registry ──▶ validated against the country standard ──▶ handed to the accounting core and the tax engines as one frozen object
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  /* R1 (v1.51.0): the shared country helpers — src/pack-kit.js, loaded before this pack; a change there re-runs every country's golden */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse, pad2_ = KIT.pad2, ymd_ = KIT.ymd, lastDay_ = KIT.lastDay;
  /* Australia's Xero / QBO move-in map (src/reg-au-movein.js), loaded before this pack */
  var MOVE_IN_MAP = (root && root.CBRegAUMoveIn) || (typeof require === 'function' ? require('./reg-au-movein') : null);
  var ADJUST = (root && root.CBRegAUAdjust) || (typeof require === 'function' ? require('./reg-au-adjust') : null); var V104 = (root && root.CBRegAUV104) || (typeof require === 'function' ? require('./reg-au-v104') : null); var V105 = (root && root.CBRegAUV105) || (typeof require === 'function' ? require('./reg-au-v105') : null); var V106 = (root && root.CBRegAUV106) || (typeof require === 'function' ? require('./reg-au-v106') : null); var V107 = (root && root.CBRegAUV107) || (typeof require === 'function' ? require('./reg-au-v107') : null); var V108 = (root && root.CBRegAUV108) || (typeof require === 'function' ? require('./reg-au-v108') : null); var V109 = (root && root.CBRegAUV109) || (typeof require === 'function' ? require('./reg-au-v109') : null); var V1010 = (root && root.CBRegAUV1010) || (typeof require === 'function' ? require('./reg-au-v1010') : null); var V1011 = (root && root.CBRegAUV1011) || (typeof require === 'function' ? require('./reg-au-v1011') : null); var V1012 = (root && root.CBRegAUV1012) || (typeof require === 'function' ? require('./reg-au-v1012') : null); var V1013 = (root && root.CBRegAUV1013) || (typeof require === 'function' ? require('./reg-au-v1013') : null); var V1014 = (root && root.CBRegAUV1014) || (typeof require === 'function' ? require('./reg-au-v1014') : null); var V1015 = (root && root.CBRegAUV1015) || (typeof require === 'function' ? require('./reg-au-v1015') : null); var PURCHASES_OVERLAY = (root && root.CBRegAUV1016) || (typeof require === 'function' ? require('./reg-au-v1016') : null); var V1017 = (root && root.CBRegAUV1017) || (typeof require === 'function' ? require('./reg-au-v1017') : null); var V1018 = (root && root.CBRegAUV1018) || (typeof require === 'function' ? require('./reg-au-v1018') : null); var V1019 = (root && root.CBRegAUV1019) || (typeof require === 'function' ? require('./reg-au-v1019') : null); var V1020 = (root && root.CBRegAUV1020) || (typeof require === 'function' ? require('./reg-au-v1020') : null); var V1022 = (root && root.CBRegAUV1022) || (typeof require === 'function' ? require('./reg-au-v1022') : null); var MOVE_IN_2 = (root && root.CBRegAUMoveIn2) || (typeof require === 'function' ? require('./reg-au-movein2') : null); /* 1.0.4 members (src/reg-au-v104.js) */ /* 1.0.1: GST adjustments (src/reg-au-adjust.js), loaded before this pack */
  // @stage tested
  // @stage-note [BOOKS · REGULATION PACK] Australia: the chart of accounts, the statement lines, GST (10%, three supply kinds), the tax-invoice rule,
  // @stage-note the ABN check, BAS periods and labels, Division 40 depreciation. DATA first, small rule functions beside it — the SHAPE of reg-in, not its content.
  /**
   * reg-au.js — THE AUSTRALIA REGULATION PACK (round AU1, v1.34.0, 2026-10-12; v1.38.0 IM1: the Xero / QuickBooks move-in map, `moveIn`).
   *
   * PLAN-2026-10-12 §B.1-2: a country is ONE pack registered in regulation.js; the accounting core knows no country. This file holds what is
   * Australian LAW and not accounting principle: the chart a shop starts with, the statement wording (AASB 101 — there is no Schedule III here),
   * GST as data (A New Tax System (Goods and Services Tax) Act 1999, "the GST Act"), the tax-invoice thresholds, the ABN format and checksum,
   * the BAS periods and labels, and Division 40 ITAA 1997 depreciation. Every rule cites the ATO page or the section it comes from.
   *
   * ⚠️ `verified: false` until an Australian accountant has read it — the thresholds and lives are as published when written (2026-10); the ATO page
   *    is the authority, this file is the record of it. OUT OF SCOPE (later rounds): PAYG withholding, superannuation guarantee and Single Touch
   *    Payroll CALCULATIONS — their payable ledgers are in the chart so the books have the slot, nothing posts to them yet; the simplified
   *    depreciation rules for small business (Subdiv 328-D, instant asset write-off); balancing adjustments on disposal (s.40-285); reverse charge on
   *    imported services (Div 84); fuel tax credits; wine equalisation tax; luxury car tax. The Xero / QuickBooks move-in MAP is here (`moveIn`, v1.38.0); the importer itself is the api's.
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate).
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */
  /* ── the statement lines — 'bs' | 'pl' — AASB 101 Presentation of Financial Statements paras 54 (balance sheet) and 82 / 102 (profit or loss, by nature) ── */
  const LINES_AU = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment', term: 'non_current' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories', term: 'current' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Trade and other receivables', term: 'current' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents', term: 'current' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets', term: 'current' },
    equity: { st: 'bs', side: 'equity', label: "Owner's equity / Share capital" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Trade and other payables', term: 'current' },
    statutory_liabilities: { st: 'bs', side: 'liabilities', label: 'GST and other statutory liabilities', term: 'current' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities', term: 'current' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Revenue' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of sales' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) so a CA moving a client in reads the same shape ── */
  const GROUPS_AU = [
    /* ── primary ── */
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current Assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current Liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current Assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current Liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of Sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other Income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating Expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Sales', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    /* ── sub-groups ── */
    { code: 'bank_accounts', name: 'Bank Accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank Overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* an overdraft is repayable on demand: AASB 101 para 69 */
    },
    { code: 'cash_on_hand', name: 'Cash on Hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'deposits',
      name: 'Deposits and Bonds',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1600, 1699],
      line: 'other_current_assets'
    },
    {
      code: 'gst_and_statutory',
      name: 'GST and Statutory Liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'statutory_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and Prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained Earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade Creditors',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade Debtors',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /**
   * ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, plus Australia's own. A customer is a line on
   * `debtors` carrying the party's id, a supplier a line on `creditors` (sub-ledgers, as in reg-in).
   * GST: ONE head — `gst_collected` (BAS 1A) and `gst_paid` (BAS 1B). PAYG withholding payable (BAS W2) and superannuation payable are PRESENT
   * so the books have the slot; nothing posts to them until the payroll round (PAYG / super / STP are out of scope here).
   * `sales_export` · `sales_gst_free` · `sales_input_taxed` are present so BAS G2 / G3 can be READ from posted ledgers when a shop posts there;
   * the counter's posting rules land every sale on `sales` by rate, so they stay nil until a rule or a manual entry uses them.
   */
  const LEDGERS_AU = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_buildings', code: '1010', name: 'Buildings', group: 'non_current_assets' },
    { role: 'accdep_buildings', code: '1011', name: 'Accumulated depreciation — buildings', group: 'non_current_assets' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_vehicles', code: '1040', name: 'Motor vehicles', group: 'non_current_assets' },
    { role: 'accdep_vehicles', code: '1041', name: 'Accumulated depreciation — motor vehicles', group: 'non_current_assets' },
    { role: 'ppe_office', code: '1050', name: 'Office equipment', group: 'non_current_assets' },
    { role: 'accdep_office', code: '1051', name: 'Accumulated depreciation — office equipment', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade debtors)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card and EFTPOS settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade creditors)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* GST Act s.9-40 (liable for GST on taxable supplies you make — 1A) and s.11-20 (entitled to input tax credits on creditable acquisitions — 1B) */
    { role: 'gst_collected', code: '2200', name: 'GST collected', group: 'gst_and_statutory' },
    { role: 'gst_paid', code: '2210', name: 'GST paid', group: 'gst_and_statutory' },
    /* PRESENT, UNUSED until the payroll round: TAA 1953 Sch 1 s.12-35 (withholding from salary — BAS W2); Superannuation Guarantee (Administration) Act 1992 */
    { role: 'payg_withholding_payable', code: '2220', name: 'PAYG withholding payable', group: 'gst_and_statutory' },
    { role: 'super_payable', code: '2230', name: 'Superannuation payable', group: 'gst_and_statutory' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales' },
    { role: 'sales_export', code: '4010', name: 'Export sales (GST-free)', group: 'sales' },
    { role: 'sales_gst_free', code: '4020', name: 'GST-free sales', group: 'sales' },
    { role: 'sales_input_taxed', code: '4030', name: 'Input-taxed sales', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'fx_gain_loss', code: '4260', name: 'Foreign exchange gain or loss', group: 'other_income' } /* v1.45.0 (FX1): AASB 121 ¶28/¶23 */,
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the drawer's "expense" chit carries one of these. Superannuation expense is here so the slot exists (the calculation is a later round). */
  const EXPENSE_CLASSES_AU = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'freight_inward', code: '5110', name: 'Freight inwards', group: 'cost_of_sales' },
    { role: 'packing', code: '5120', name: 'Packaging', group: 'cost_of_sales' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'superannuation', code: '6025', name: 'Superannuation (employer contributions)', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity, gas and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'stationery', code: '6070', name: 'Printing and stationery', group: 'operating_expenses' },
    { role: 'fuel', code: '6080', name: 'Motor vehicle expenses', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'commission_paid', code: '6100', name: 'Commission paid', group: 'operating_expenses' },
    { role: 'advertising', code: '6110', name: 'Advertising', group: 'operating_expenses' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'staff_welfare', code: '6130', name: 'Staff amenities', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];

  /** money that comes in and is not a sale — the `income` chit's classes. interest_received IS the ledger 4200. */
  const INCOME_CLASSES_AU = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'rent_received', code: '4220', name: 'Rent received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'scrap_sales', code: '4240', name: 'Scrap sales', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /**
   * ⭐ DEPRECIATION AS DATA — Division 40 ITAA 1997. `life` is the Commissioner's effective life in years (TR 2022/1, Table B — general items;
   * a shop with another kind adds its own class with the life from the ruling). The rates FOLLOW from the life: prime cost 100 ÷ life (s.40-75),
   * diminishing value 200 ÷ life for an asset first held on or after 10 May 2006 (s.40-72). Buildings are not Division 40 assets: capital works
   * are deducted under Division 43 at 2.5% a year (40 years, s.43-25) on cost — prime cost only.
   *   ato.gov.au › Depreciation and capital expenses and allowances › General depreciation rules – capital allowances; TR 2022/1 (effective life).
   */
  const ASSET_CLASSES_AU = [
    {
      class: 'buildings',
      cost_role: 'ppe_buildings',
      acc_role: 'accdep_buildings',
      life: 40,
      methods: ['prime_cost'],
      cite: 'Div 43 ITAA 1997 s.43-25: capital works 2.5% a year'
    },
    {
      class: 'plant',
      cost_role: 'ppe_plant',
      acc_role: 'accdep_plant',
      life: 10,
      cite: 'TR 2022/1 Table B — set per asset; 10 years is the general placeholder'
    },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 10, cite: 'TR 2022/1 Table B: furniture, freestanding — 10 years' },
    { class: 'vehicles', cost_role: 'ppe_vehicles', acc_role: 'accdep_vehicles', life: 8, cite: 'TR 2022/1 Table B: motor vehicles, cars — 8 years' },
    {
      class: 'office',
      cost_role: 'ppe_office',
      acc_role: 'accdep_office',
      life: 5,
      cite: 'TR 2022/1 Table B: office machines (photocopiers, printers) — 5 years'
    },
    {
      class: 'computers',
      cost_role: 'ppe_computers',
      acc_role: 'accdep_computers',
      life: 4,
      cite: 'TR 2022/1 Table B: computers, desktop — 4 years (laptops 2)'
    }
  ];
  /** every entity type follows Division 40 (a company, a sole trader, a partnership, a trust); the owner-capital bases are the sole trader and the partnership */
  const ENTITY_BASES_AU = {
    company: { basis: 'div40', methods: ['prime_cost', 'diminishing_value'], prorata: 'days' },
    sole_trader: { basis: 'div40', methods: ['prime_cost', 'diminishing_value'], prorata: 'days' },
    partnership: { basis: 'div40', methods: ['prime_cost', 'diminishing_value'], prorata: 'days' },
    trust: { basis: 'div40', methods: ['prime_cost', 'diminishing_value'], prorata: 'days' }
  };

  /* ── the Australia tax pack (the GST Act): the object tax-packs.PACKS.AU is ── */
  const TAX_AU = Object.freeze({
    country: 'AU',
    scheme: 'GST',
    /* l16-country (ACC-352, v1.98.0): what a shop's registration and tax-id screens read from the pack instead of a typed country: the schemes a registered shop can be on, the second ids beside the tax id, the licence rows only this country has,
       the tax-id schemes a party may carry (partyIds), whether its tax id is checked by the profile map, whether its return is read from the rail, and the vault tags whose length hint applies here. Australia: one GST scheme (regular); the ACN beside the ABN. */
    registrationForm: { partyIds: ['ABN', 'TIN', 'VAT'], schemes: ['regular'], idCheck: null, secondIds: [['ACN', 'acn']], extraIds: [], hintTags: [], railReturn: false },
    /* ⭐ TIMING (l16-aupack, 16 Nov 2026): WHEN the tax on a sale or a purchase is reported. The shop's own basis (`gst_basis`, one value per shop) decides what an open invoice or bill carried in at the start date does on payment; read by tax-packs.openingCarry. UNCONFIRMED: no primary page was read (ato.gov.au answered 403; see RULE-WATCH). */
    timing: Object.freeze({
      bases: Object.freeze(['cash', 'accrual']),
      opening: Object.freeze({ accrual: 'already_reported', cash: 'on_payment' }),
      cite: 'GST Act 1999 s.29-5 (non-cash: attributable on the earlier of invoice or payment), s.29-40 (cash: attributable when paid); ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/accounting-for-gst-in-your-business/choosing-an-accounting-method',
      status: 'unconfirmed'
    }),
    /* the border decides, never a state: one head on a domestic supply, nothing across the border (exports are GST-free, Div 38-E) */
    supply: 'border',
    rates: Object.freeze([0, 10]),
    /* R6-01: an export is GST-free only when the sale STATES it (tax.determine `isExport`), never on the buyer's address. The cite is the pack's own and UNREAD (ato.gov.au refuses automated fetches); a person confirms the wording. */
    export: Object.freeze({
      cite: "GST Act s.38-185 (GST-free exports; the pack's own cite, text unread)",
      evidence: 'a record that the goods were exported or the service used outside Australia, kept with the invoice (the export conditions of s.38-185, unread: confirm with the ATO).',
      must_state: true /* the sale must STATE the export (R6-01) */,
      status: 'unread'
    }),
    standard_rate: 10 /* s.9-70: 10% of the value of the taxable supply */,
    invoice_round_to: 0.01 /* to the cent; the total is the sum of its components, never a rounded figure posted */,
    prices_include_tax: true /* v1.65.0: the shelf price convention — displayed prices include GST (ACL s.48) */,
    /**
     * ⭐ THE THREE SUPPLY KINDS AS DATA. A line names its kind (`supply_kind`); tax.determine reads this table and puts the kind's rate on the line,
     * saying WHY in the invoice's notes and in `_cb.kinds`. `credit` is whether the input tax credits on what was bought to make the supply may be
     * claimed; `bas` is the label the sale is reported at. A line that names no kind is taxable at its own rate.
     *   ato.gov.au › GST › When to charge GST (and when not to): "Taxable sales", "GST-free sales", "Input-taxed sales".
     */
    supplyKinds: Object.freeze({
      taxable: Object.freeze({
        id: 'taxable',
        name: 'Taxable supply',
        short: 'Taxable',
        rate: 10,
        credit: true,
        bas: 'G1',
        why: 'GST at 10% applies (GST Act s.9-5, s.9-70).',
        cite: 'GST Act 1999 s.9-5 (taxable supplies), s.9-70 (10%)'
      }),
      gst_free: Object.freeze({
        id: 'gst_free',
        name: 'GST-free supply',
        short: 'GST-free',
        rate: 0,
        credit: true,
        bas: 'G3',
        why: 'GST-free: no GST is charged on this line, and the input tax credits on what was bought to make it may still be claimed (GST Act Division 38 — basic food, most health and education, exports).',
        cite: 'GST Act 1999 Div 38; ato.gov.au › GST-free sales'
      }),
      input_taxed: Object.freeze({
        id: 'input_taxed',
        name: 'Input-taxed supply',
        short: 'Input-taxed',
        rate: 0,
        credit: false,
        bas: 'G4',
        why: 'Input-taxed: no GST is charged on this line, and no input tax credit may be claimed on what was bought to make it (GST Act Division 40 — financial supplies, residential rent).',
        cite: 'GST Act 1999 Div 40; ato.gov.au › Input-taxed sales'
      })
    }),
    /**
     * ⭐ TAX INVOICES — GST Act s.29-70; ato.gov.au › GST › Tax invoices. A sale of A$82.50 (GST inclusive) or more needs a tax invoice for the buyer to
     * claim a credit (s.29-80(1) with GST Regulations 2019 s.29-80.01: the "low-value threshold" is $82.50, i.e. $75 plus GST); the seller must give one
     * within 28 days of a request. A tax invoice for A$1,000 or more must ALSO show the buyer's identity or ABN (s.29-70(1)(c)(ii)).
     */
    taxInvoice: Object.freeze({
      /* ACC-7 (v1.90.0): the thresholds as DATED rows {from, to, cite}, read by tax-packs.rowAsOf on the bill's own date; the flat members below are the row still open, kept for readers that never had a date.
         A date no row covers has no rule (taxInvoice answers required false and says so). UNVERIFIED (12 Nov 2026): no primary source could be read (ato.gov.au and AustLII answered 403). The only history we hold is the critic's unconfirmed note: A$50 ex-GST to 30 Jun 2007, A$75 ex-GST (A$82.50 inclusive) from 1 Jul 2007 (Treasury 2007-08 budget paper, snippet only), so the row starts 2007-07-01 and earlier days have NO row. */
      rows: Object.freeze([
        Object.freeze({
          from: '2007-07-01',
          to: null,
          from_minor: 8250,
          buyer_identity_from_minor: 100000,
          cite: 'unverified: no primary text read (ato.gov.au 403, AustLII 403). Secondary only: GST Act 1999 s.29-70(1), s.29-80 + GST Regulations 2019 s.29-80.01, tax invoice at A$82.50 incl. GST (A$75 ex-GST) from 1 Jul 2007; buyer identity or ABN from A$1,000. Whether the law says "more than" or "or more" the threshold is NOT confirmed; the engine reads A$82.50 and above (>=). 16 Nov 2026 (cb-country, ato.gov.au still 403, snippets of ATO pages via search only): ATO "When you can claim a GST credit" is reported as "more than $82.50", ATO "BAS and GST tips" as "$82.50 or more" — the two ATO pages disagree; the Regulations 2019 s.29-80.01 amount is reported as $75 with no invoice needed at $75 or less (GST-exclusive), which favours "more than $82.50". PROPOSED (needs Athi yes, new pack version): required = m > from_minor. Not changed here',
          status: 'unconfirmed'
        })
      ]),
      from_minor: 8250 /* A$82.50 including GST */,
      buyer_identity_from_minor: 100000 /* A$1,000 */,
      within_days: 28,
      cite: 'GST Act 1999 s.29-70(1) (contents), s.29-80 + GST Regulations 2019 s.29-80.01 ($82.50); ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/tax-invoices'
    }),
    /**
     * ⭐ ADJUSTMENT NOTE (ACC-192 slice 2, critic plan §8) — a price change after a tax invoice is an adjustment event (GST Act 1999 s.19-10, change in consideration). The supplier has an
     * INCREASING adjustment attributed when it becomes aware (s.29-20(1)); the recipient's matching DECREASING adjustment is attributable only when it holds an adjustment note (s.29-20(3)),
     * which the supplier must give within 28 days of a request or of becoming aware (s.29-75(2)). ONE document title for both directions; the paper states which. AU has no "debit note" in the Act.
     * ⚠️ cite-check: the ATO's adjustment-note information determination (the approved form and its contents) was NOT read for this row — its title, number and must-list are unverified, so
     * `contents` is held back (null) and `print_ok` is false: no screen prints a must-list as law until a person reads the determination and fills this row (29 Oct clause-letter lesson).
     */
    adjustmentNote: Object.freeze({
      title: 'Adjustment note',
      directions: Object.freeze({ increase: 'Increasing adjustment (supplier: s.29-20(1))', decrease: 'Decreasing adjustment (recipient: s.29-20(3))' }),
      event: 'GST Act 1999 s.19-10',
      within_days: 28 /* s.29-75(2): from the request or from becoming aware */,
      contents: null,
      print_ok: false,
      status: 'cite-check',
      cite_check: ['the ATO adjustment-note information determination (title, number, approved form, must-list)', 'whether an adjustment note is required when the change is below any threshold'],
      cite: 'GST Act 1999 s.19-10, s.29-20(1) and (3), s.29-75(2); ato.gov.au › Adjustment notes (not read for this row)'
    }),
    /** when a business must register — GST Act s.23-15 ($75,000 GST turnover; $150,000 for a non-profit); taxi / ride-sourcing from the first dollar (s.144-5) */
    registration: Object.freeze({
      turnover_minor: 7500000,
      nonprofit_minor: 15000000,
      cite: 'GST Act 1999 s.23-15, s.144-5; ato.gov.au › Registering for GST'
    }),
    source:
      'A New Tax System (Goods and Services Tax) Act 1999: s.9-5 / s.9-70 (taxable supply, 10%), Div 38 (GST-free), Div 40 (input taxed), s.29-70 / s.29-80 (tax invoices), s.23-15 (registration); ato.gov.au GST pages as read 2026-10'
  });

  /**
   * ⭐ ABN — the Australian Business Number: 11 digits with a checksum (abr.business.gov.au › Help › Format of the ABN; ATO "ABN format"):
   *   1. subtract 1 from the first digit;  2. multiply each digit by its weight 10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19;  3. the sum is divisible by 89.
   * abn.check(v) → { ok, abn (the 11 digits), formatted ('NN NNN NNN NNN'), why (null when ok) }; abn.valid(v) → boolean. Spaces and dashes are ignored.
   * This is a FORMAT check: whether the number is registered and active is the ABR's answer (ABN Lookup), never this file's.
   */
  const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  function abnCheck(v) {
    var s = String(v == null ? '' : v).replace(/[\s-]/g, '');
    if (!/^\d{11}$/.test(s)) return { ok: false, abn: null, formatted: null, why: 'An ABN is 11 digits.' };
    var sum = 0;
    for (var index = 0; index < 11; index++) sum += (Number(s[index]) - (index === 0 ? 1 : 0)) * ABN_WEIGHTS[index];
    if (sum % 89 !== 0) return { ok: false, abn: s, formatted: null, why: 'The ABN check digits do not match — a digit is wrong or two are swapped.' };
    return { ok: true, abn: s, formatted: s.slice(0, 2) + ' ' + s.slice(2, 5) + ' ' + s.slice(5, 8) + ' ' + s.slice(8, 11), why: null };
  }
  const ABN = {
    valid: function (v) {
      return abnCheck(v).ok;
    },
    check: abnCheck,
    weights: ABN_WEIGHTS,
    cite: 'abr.business.gov.au › Format of the ABN (modulus 89)'
  };

  /**
   * ⭐ taxInvoice(total_minor) → what a document for this total must be — read from TAX_AU.taxInvoice (s.29-70 / s.29-80):
   *   { required, buyer_identity, must: [the contents a tax invoice needs, s.29-70(1)], cite }
   *   required         a tax invoice (the words "Tax invoice", the seller's identity and ABN, the date, what was sold, the GST) — from A$82.50 incl. GST
   *   buyer_identity   the buyer's identity or ABN must be on it too — from A$1,000
   * Below A$82.50 a receipt is enough for the buyer's credit; the seller may still issue a tax invoice.
   */
  function taxInvoice(totalMinor, opt) {
    var t = TAX_AU.taxInvoice,
      m = Math.abs(Number(totalMinor) || 0);
    /* ACC-7: the row in force on the bill's own day is picked by the caller with tax-packs.rowAsOf (the one dated-row reader) and handed in as opt.row — invoice.build does; `opt.dated` says it looked.
       A caller that did not look reads the open row (as before); a day no row covers (opt.dated, no row) has no rule and says so. */
    var row = opt && opt.dated ? opt.row : t.rows[t.rows.length - 1];
    if (!row)
      return { required: false, buyer_identity: false, within_days: t.within_days, must: [], cite: t.cite, why: 'No GST tax-invoice rule is in force on the date of this bill (the row we hold starts 1 Jul 2007; earlier days are not read).' };
    var required = m >= row.from_minor,
      buyer = m >= row.buyer_identity_from_minor;
    var must = required
      ? [
          'the words "Tax invoice"',
          "the seller's identity (business name)",
          "the seller's ABN",
          'the date of issue',
          'a brief description of what is sold, with quantity and price',
          'the GST amount, or "Total price includes GST" when the GST is exactly one-eleventh of the total',
          'the extent to which each sale is a taxable sale'
        ]
      : [];
    if (buyer) must.push("the buyer's identity or ABN");
    var out = { required: required, buyer_identity: buyer, within_days: t.within_days, must: must, cite: t.cite };
    /* v1.73.0 (invoice reader): the sentence the paper carries when the buyer is missing — present only when the buyer is asked for, so every other answer keeps its shape */
    if (buyer) out.buyer_why = "From A$1,000 a tax invoice shows the buyer's identity or ABN (GST Act s.29-70(1)(c)(ii)).";
    return out;
  }

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), taxable when it names none, null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'taxable')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX_AU.supplyKinds, k) ? TAX_AU.supplyKinds[k] : null;
  }

  /**
   * ⭐ BAS — the Business Activity Statement (ato.gov.au › Business activity statements (BAS); "GST labels on your BAS"; "Due dates for lodging and paying your BAS").
   * periods({ frequency, fy }) → the BAS periods of one financial year, each { period, label, start, end, due }:
   *   quarterly (the default: GST turnover under A$20 million, s.27-5) — Q1 Jul–Sep due 28 Oct · Q2 Oct–Dec due 28 Feb · Q3 Jan–Mar due 28 Apr · Q4 Apr–Jun due 28 Jul;
   *   monthly (required from A$20 million turnover, s.27-15; optional below) — due the 21st of the following month.
   *   ⚠️ A due date that falls on a weekend or public holiday moves to the next business day (and a registered agent's lodgment program may give longer) —
   *   that needs a calendar, which this pure file does not have; the date here is the statutory one. `fy` is '2026-27' or 2026 (the year the FY STARTS, 1 July).
   */
  const QUARTERS_AU = [
    { q: 1, months: [7, 8, 9], due: [10, 28], words: 'Jul–Sept' },
    { q: 2, months: [10, 11, 12], due: [2, 28], words: 'Oct–Dec' },
    { q: 3, months: [1, 2, 3], due: [4, 28], words: 'Jan–Mar' },
    { q: 4, months: [4, 5, 6], due: [7, 28], words: 'Apr–Jun' }
  ];
  function basPeriods(o) {
    var x = o || {},
      fq = String(x.frequency || 'quarterly').toLowerCase(),
      y = parseInt(String(x.fy || ''), 10);
    if (!(y > 0)) throw refuse_("BAS periods need the financial year they are in, as '2026-27' or 2026 (the year it starts, 1 July).");
    if (fq !== 'quarterly' && fq !== 'monthly') throw refuse_('A BAS is lodged quarterly or monthly — not "' + String(x.frequency).slice(0, 20) + '".');
    var label = 'FY' + pad2_((y + 1) % 100); /* 'FY27' = the year ending June 2027; the period IDs ('2026-Q1', '2026-07') never change — they are in stored data */
    if (fq === 'quarterly')
      return QUARTERS_AU.map(function (item) {
        var ys = item.months[0] >= 7 ? y : y + 1,
          ye = item.months[2] >= 7 ? y : y + 1,
          yd = item.due[0] >= 7 ? y : y + 1;
        if (item.q === 4) yd = y + 1; /* Q4 (Apr–Jun) is due 28 July of the NEXT calendar year */
        return {
          period: ys + '-Q' + item.q,
          label: label + ' Q' + item.q + ' (' + item.words + ' ' + ys + ')',
          frequency: 'quarterly',
          start: ymd_(ys, item.months[0], 1),
          end: ymd_(ye, item.months[2], lastDay_(ye, item.months[2])),
          due: ymd_(yd, item.due[0], item.due[1])
        };
      });
    var out = [];
    for (var index = 0; index < 12; index++) {
      var m = ((6 + index) % 12) + 1,
        yy = m >= 7 ? y : y + 1,
        nm = m === 12 ? 1 : m + 1,
        ny = m === 12 ? yy + 1 : yy;
      out.push({
        period: yy + '-' + pad2_(m),
        label: label + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'][m - 1] + ' ' + yy, /* 'FY27 Jul 2026' (RW1-10: month as the product writes it, September is 'Sept'; the period ID stays '2026-07') */
        frequency: 'monthly',
        start: ymd_(yy, m, 1),
        end: ymd_(yy, m, lastDay_(yy, m)),
        due: ymd_(ny, nm, 21)
      });
    }
    return out;
  }
  /**
   * ⭐ bas({ period, simpler? }, rows) → the BAS labels READ FROM THE POSTED LEDGERS of that period — nothing is recomputed from invoices.
   *   `rows` are the period's ledger MOVEMENTS by role, as ledger.accumulate gives them: [{ role, dr_minor, cr_minor }] (a code with no role is a shop's own ledger and is not a GST label).
   *   Labels (ato.gov.au › GST labels on your BAS), every amount in CENTS:
   *     G1  Total sales — GST inclusive (the form's "Does the amount at G1 include GST? Yes"): every sales ledger's net credit plus 1A
   *     G2  Export sales (`sales_export`)   G3  Other GST-free sales (`sales_gst_free`)   G4  Input taxed sales (`sales_input_taxed`, v1.90.0) — nil until a shop posts there (see LEDGERS_AU)
   *     Hand check: 1A = (G1 − G2 − G3 − G4) / 11 (GST is one-eleventh of a GST-inclusive taxable sale, GST Act s.9-70).
   *     G10 Capital purchases (the ppe_* ledgers' net debit)   G11 Non-capital purchases (purchases, purchase returns and every expense class)
   *     1A  GST on sales (`gst_collected` net credit)   1B  GST on purchases (`gst_paid` net debit)   9  the net amount: 1A − 1B (positive = payable, negative = refund, s.35-5)
   *   `simpler: true` (Simpler BAS — GST turnover under A$10 million, the default since 1 July 2017) answers G1, 1A and 1B only.
   *   G10 / G11 BASIS (decided by Athi 22 Nov 2026, ACC-351 / walk AP-F-09; DECISIONS.md:544): from the period that starts on or after the row's `from` in `returns.g10_g11` they are reported GST-INCLUSIVE, as the ATO BAS instructions,
   *   Step 3 (Purchases) ask: each is the purchase amount including the GST on it, and 1B stays the GST on them. Source: ATO BAS instructions, Step 3 (G10 Capital purchases, G11 Non-capital purchases) — NOT re-fetched live:
   *   ato.gov.au answered HTTP 403 on 16 Nov and again on 22 Nov 2026, so the wording is the decision record's (DECISIONS DEC-267), not a fresh read. An EARLIER period keeps its EXCLUSIVE row: a return already shown never changes (a new pack row applies from its start date).
   *   The GST of a purchase is NOT recomputed: the host reads it from the posted entry (the gst_paid line of a purchase whose base is a capital ledger, else non-capital) and passes it as rows of role gst_paid tagged
   *   `for: 'capital' | 'non_capital'` (rows sum to the 1B movement, so 1B is the same). An untagged gst_paid row counts as non-capital. Whether G11 counts GST-free and input-taxed purchases is still not confirmed (ACC-351), unchanged.
   *   FOLD NOTE (1129): walkz below said inclusive for every period; Athi's 22 Nov decision above dates it (a period before 2026-10-01 stays exclusive). The memo movement gst_on_capital is kept as the fallback when no gst_paid row is tagged for:capital.
   *   ⭐ WALK Z Z-F-02 (21 Nov 2026): G10 and G11 are GST-INCLUSIVE, like G1: the ATO's BAS instructions say "The amounts you report at all these labels must include GST" (the ATO lists the labels, G10 and G11 among them; the sentence does not name them) (ato.gov.au › Choosing an accounting method,
   *   read through a search snippet of the page; the ATO page itself answered HTTP 403 to the fetch — cb-country re-reads it in a browser). The GST of a purchase is in the ONE gst_paid ledger, so its capital part
   *   arrives as the memo movement `gst_on_capital` (the host reads it from the entries that carry both a GST line and a capital-asset line; returns.capitalGst names it):
   *   G10 = capital ledgers' net debit + gst_on_capital · G11 = non-capital net debit + (1B − gst_on_capital). With no memo row all of 1B lands in G11: G10 + G11 is still the whole purchases including GST.
   *   Wages, salaries and superannuation are NOT purchases and are not reported at G11 (they belong to W1/W2 and the super return).
   */
  /** the expense classes that are NOT purchases for the BAS (PAYG and super are reported elsewhere): left out of G11 (Z-F-03) */
  const NOT_A_PURCHASE_AU = ['wages', 'salary', 'superannuation'];
  /** the memo movement the host adds: GST paid on entries that also carry a capital-asset line (the capital part of 1B) */
  const GST_ON_CAPITAL_ROLE = 'gst_on_capital';
  const BAS_LABELS = {
    G1: 'Total sales',
    G2: 'Export sales',
    G3: 'Other GST-free sales',
    G4: 'Input taxed sales',
    G10: 'Capital purchases',
    G11: 'Non-capital purchases',
    '1A': 'GST on sales',
    '1B': 'GST on purchases',
    9: 'Your payment or refund amount'
  };
  /** G10 / G11 basis as DATED rows (the pack's own data; read by the period's first day). A row earlier than `from` keeps the figure a filed return showed. */
  const G10_G11_ROWS = Object.freeze([
    Object.freeze({
      from: '2000-07-01',
      to: '2026-09-30',
      basis: 'exclusive',
      cite: 'as the pack read them before 22 Nov 2026: GST-exclusive (the ledgers hold all GST paid in one account); ACC-351 — kept for every period that starts before the next row',
      status: 'unconfirmed'
    }),
    Object.freeze({
      from: '2026-10-01',
      to: null,
      basis: 'inclusive',
      cite: 'ATO BAS instructions, Step 3 (Purchases: G10 Capital purchases, G11 Non-capital purchases, GST included); Athi 22 Nov: from the first unlodged period, 1 Oct 2026 (DECISIONS.md, AP-F-09). NOT re-fetched live: ato.gov.au answered HTTP 403',
      status: 'unconfirmed'
    })
  ]);
  /** the first day of a BAS period id: '2026-Q1' (Jul-Sep 2026) → 2026-07-01 · '2027-Q3' → 2027-01-01 · '2026-07' → 2026-07-01; null when unreadable */
  function basStart_(period) {
    var q = /^(\d{4})-Q([1-4])$/.exec(String(period)),
      m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
    if (q) return ymd_(Number(q[1]), QUARTERS_AU[Number(q[2]) - 1].months[0], 1);
    return m ? ymd_(Number(m[1]), Number(m[2]), 1) : null;
  }
  /** the G10 / G11 row in force for a period: the row that covers its first day (an unreadable id reads the open row) */
  function g10g11For_(period) {
    var day = basStart_(period),
      found = null;
    G10_G11_ROWS.forEach(function (row) {
      if (day == null ? row.to == null : row.from <= day && (row.to == null || day <= row.to)) found = row;
    });
    return found || G10_G11_ROWS[G10_G11_ROWS.length - 1];
  }
  function bas(o, rows) {
    var x = o || {},
      byRole = Object.create(null),
      gstFor = { capital: 0, non_capital: 0 }, adjusted = { decreasing: 0, increasing: 0 };
    if (!x.period) throw refuse_("A BAS needs its period ('2026-Q1' or '2026-07').");
    (rows || []).forEach(function (item) {
      if (!item || !item.role) return;
      var a = byRole[item.role] || (byRole[item.role] = { dr: 0, cr: 0 });
      a.dr += int_(item.dr_minor, item.role);
      a.cr += int_(item.cr_minor, item.role); ADJUST.tallyAdjustment(adjusted, item, int_); /* ACC-417: a tagged adjustment is read by the direction it moved the tax */
      if (item.role === 'gst_paid') gstFor[item.for === 'capital' ? 'capital' : 'non_capital'] += int_(item.dr_minor, item.role) - int_(item.cr_minor, item.role);
    });
    var inclusive = g10g11For_(x.period).basis === 'inclusive';
    var cr = function (role) {
        var a = byRole[role];
        return a ? a.cr - a.dr : 0;
      },
      dr = function (role) {
        var a = byRole[role];
        return a ? a.dr - a.cr : 0;
      };
    var sum = function (nestedRoles, f) {
      return nestedRoles.reduce(function (total, item) {
        return total + f(item);
      }, 0);
    };
    var netCollected = cr('gst_collected'), oneB = dr('gst_paid'), /* oneB stays the net input tax: G10 / G11 read it */
      oneA = ADJUST.adjustedLabels(adjusted, netCollected, oneB).oneA, labelB = ADJUST.adjustedLabels(adjusted, netCollected, oneB).labelB; /* the adjustments move between the two labels and nothing else */
    /* fix/bas-monday: 'sales_taxed_other' is a TAXED receipt booked to an income ledger that is not a sales ledger (Sundry income): the caller reads it by the entry's GST line, not by the account, so G1 is taxable supplies by tax code */
    var salesRoles = ['sales', 'sales_export', 'sales_gst_free', 'sales_input_taxed', 'sales_returns', 'sales_taxed_other'], g1 = sum(salesRoles, cr) + netCollected, labels = { G1: g1, '1A': oneA, '1B': labelB, 9: oneA - labelB };
    /* v1.39.0 (BAS1): the ledger ROLES each label was read from, so a screen can open what a figure counts — the same lists the sums above use */
    var capitalRoles = ASSET_CLASSES_AU.map(function (item) {
        return item.cost_role;
      }),
      nonCapitalRoles = ['purchases', 'purchase_returns'].concat(
        EXPENSE_CLASSES_AU.filter(function (e) {
          return NOT_A_PURCHASE_AU.indexOf(e.role) < 0;
        }).map(function (e) {
          return e.role;
        })
      );
    var roles = {
      G1: salesRoles.concat(['gst_collected']),
      '1A': ['gst_collected'],
      '1B': ['gst_paid'],
      9: ['gst_collected', 'gst_paid'],
      G2: ['sales_export'],
      G3: ['sales_gst_free'],
      G4: ['sales_input_taxed'],
      G10: inclusive ? capitalRoles.concat(['gst_paid']) : capitalRoles /* inclusive: the GST of a capital purchase is read from gst_paid rows tagged for: 'capital' */,
      G11: inclusive ? nonCapitalRoles.concat(['gst_paid']) : nonCapitalRoles
    };
    if (!x.simpler) {
      labels.G2 = cr('sales_export');
      labels.G3 = cr('sales_gst_free');
      labels.G4 = cr('sales_input_taxed'); /* ACC-233 (v1.90.0): input-taxed sales (Div 40) are in G1 and reported again at G4, read from the ledger a kind-carrying line posted to */
      var capitalGst = Math.min(Math.max(dr(GST_ON_CAPITAL_ROLE), 0), Math.max(oneB, 0)); /* walkz: the capital part of 1B by the memo movement, never more than 1B */
      var capitalPart = gstFor.capital > 0 ? gstFor.capital : capitalGst; /* decAU: rows tagged for:capital win; the memo is the fallback when none is tagged */
      labels.G10 = sum(capitalRoles, dr) + (inclusive ? capitalPart : 0);
      labels.G11 = sum(nonCapitalRoles, dr) + (inclusive ? oneB - capitalPart : 0);
    }
    var out = {
      period: x.period,
      simpler: !!x.simpler,
      labels: {},
      payable_minor: Math.max(0, oneA - labelB),
      refund_minor: Math.max(0, labelB - oneA),
      g10_g11_basis: x.simpler ? null : inclusive ? 'GST-inclusive (ATO BAS Step 3; 1B is the GST on them)' : 'GST-exclusive (the ledgers hold all GST paid in one account)',
      cite: 'ato.gov.au › GST labels on your BAS; Simpler BAS (turnover under A$10 million)'
    };
    Object.keys(labels).forEach(function (item) {
      out.labels[item] = { label: BAS_LABELS[item], minor: labels[item], roles: roles[item].slice() };
    });
    return out;
  }
  function int_(v, where) {
    return KIT.int(v, where, 'cents');
  }

  /** voucher series — the same standard prefixes as reg-in (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry of any kind */
  const VOUCHER_SERIES_AU = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES_AU = 'MJ';

  /**
   * ⭐ accountExtras(row, group, pack) → the fields of a chart account that are Australia's own: the group's name, the statement line the ledger lands on
   * (the row's, else its group's) with that line's label and statement ('bs' | 'pl'). The field is `line` — there is no Schedule III here.
   */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS (b2): ONE — `gst`. Output tax lands on GST collected (1A), input tax on GST paid (1B); no reverse-charge ledger (Div 84 is a later round, refused by name). */
  const TAX_HEADS = ['gst'];
  const TAX_LEDGERS = { gst: { output: 'gst_collected', input: 'gst_paid', rcm: null } };

  /**
   * ⭐ setOff({ output, input }, minor) → { utilised, payable, carried, refund } — ONE head, so the order is trivial: GST paid (1B) against GST collected (1A).
   * What is left of 1A is payable (BAS 9); what is left of 1B is a REFUND the ATO pays (GST Act s.35-5), not a credit carried into the next period —
   * it is returned as `carried` so the core's shape holds, and named `refund` beside it. Amounts in MINOR units, read by `minor` (the core's one reader).
   */
  function setOff(o, minor) {
    return KIT.singleHeadSetOff(o, minor, {
      head: 'gst',
      leftover: 'refund',
      negative: 'A GST balance is never negative here — pass the credit balance of GST collected and the debit balance of GST paid.'
    });
  }
  /** a stored event keeps the type name it was posted under; the core's rule is the neutral one */
  const EVENT_ALIASES = { gst_setoff: 'tax_setoff', gst_payment: 'tax_payment' };
  /** the sentences a refusal says when it has to name this country's own terms */
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: no GST paid (1B) meets GST collected (1A) this period.',
    payHeadUnknown: 'A GST payment is one head — gst.',
    rcmHeadUnknown: 'Reverse charge is one head — gst.',
    paymentEmpty: 'A GST payment needs the gst head with an amount.',
    rcmNotBuilt: { gst: 'Reverse charge on imported services (GST Act Division 84) is not built — post it as a manual entry.' },
    /* v1.48.0 (W2-BOOKS): the words a BAS payment is recorded under — the ATO's payment reference number (on the BAS payment slip; ato.gov.au › How to pay)
     and the narration the entry carries. ONE word per country: the platform never says "challan" to an Australian shop. */
    paymentRef: {
      label: 'Payment reference number',
      ask: 'Which payment? Give the ATO payment reference number from the BAS payment slip.',
      hint: 'The payment reference number on the BAS',
      narration: 'BAS payment'
    },
    setOffNarration: 'GST set-off'
  };

  /**
   * ⭐ depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — Division 40 ITAA 1997. `rows` are the assets of the class
   * ({ id, c (the class row), cost, wdv (opening adjustable value; null for one bought this year), days (held this year), added, proceeds }), amounts in
   * MINOR units; ctx { method: 'prime_cost' | 'diminishing_value' (the core's 'slm' | 'wdv' are read as the same), diy (days in the year) }.
   *   prime cost (s.40-75):          cost × days held ÷ days in the year × 100 ÷ effective life
   *   diminishing value (s.40-72):   opening adjustable value (cost in the first year) × days held ÷ days in the year × 200 ÷ effective life
   * The decline never takes the adjustable value below nil. A class whose `methods` exclude the one asked (buildings: Div 43 prime cost only) uses the
   * one it allows. ⚠️ Disposal is a BALANCING ADJUSTMENT (s.40-285), a separate event — `proceeds` are not read here. Each asset is rounded once;
   * the class total is their sum (the core adds any drift to the first asset).
   */
  function depreciationCompute(list, base, ctx) {
    var c = list[0].c,
      diy = ctx.diy,
      m = String(ctx.method || 'prime_cost');
    if (m === 'slm') m = 'prime_cost';
    else if (m === 'wdv') m = 'diminishing_value';
    if (c.methods && c.methods.indexOf(m) < 0) m = c.methods[0];
    var rate = m === 'prime_cost' ? Math.round(10000 / c.life) / 100 : Math.round(20000 / c.life) / 100;
    var per = list.map(function (item) {
      if (item.cost === null && item.wdv === null) throw refuse_('Division 40 needs the cost or the opening adjustable value of asset ' + item.id + '.');
      var open = item.wdv !== null && item.wdv !== undefined ? item.wdv : item.cost;
      var ch = ((((m === 'prime_cost' ? item.cost : open) * item.days) / diy) * rate) / 100;
      ch = Math.min(ch, Math.max(0, open));
      return Math.round(Number(ch.toPrecision(15)));
    });
    return {
      total: per.reduce(function (total, item) {
        return total + item;
      }, 0),
      rate: rate,
      per: per
    };
  }

  /**
   * ⭐ THE STATEMENTS' FORM (b5) — AASB 101, as the ledger presents them. `lines` is the statement table above; `lineOf / labelOf / placed` read and set the
   * statement-line fields of a ledger record (`line`, `line_label`); `taxNetting` nets GST paid against GST collected (one head) — a net debit is a refund due
   * (an other current asset), a net credit stays under the statutory-liabilities line; `profitLine` takes the year's profit to date; `ownerCapitalBases` are
   * the entity bases whose capital is one account; `ageing` is the common 30 / 60 / 90-day practice in MONTHS (AASB 7 para 37 asks for an age analysis and
   * prescribes no buckets — there is no statutory table).
   */
  const AGE_AU = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  /** the current / non-current `term` of a statement line (a ledger or a group may carry its own, which wins): AASB 101 (Presentation of Financial Statements) para 60 asks for the split, para 66 names the current assets (the operating cycle, within 12 months, cash) and para 69 the current liabilities. A line whose answer turns on the settlement date (borrowings, provisions, investments) carries NO term here — it is shown unclassified, never guessed. */
  const TERM_CITE_AU = 'AASB 101 paras 60, 66 and 69 (current / non-current)';
  const PRESENTATION = {
    lines: LINES_AU,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES_AU[key] ? LINES_AU[key].label : null });
    },
    taxNetting: [
      {
        output: 'gst_collected',
        input: 'gst_paid',
        creditRole: 'gst_refund_due',
        payableRole: 'gst_payable',
        creditName: 'GST refund due from the ATO',
        payableName: 'GST payable to the ATO'
      }
    ],
    creditLine: 'other_current_assets',
    payableLine: 'statutory_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_trader', 'partnership'],
    ageing: { receivable: AGE_AU, payable: AGE_AU },
    termCite: TERM_CITE_AU,
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the payment modes an Australian shop is offered, in order — every id is a key of CHART.paymentModes (tests/country-payments.test.js); no UPI here. A cheque posts when it clears, so it is not offered at the till. */
  const PAYMENTS = Object.freeze([
    Object.freeze({ id: 'cash', label: 'Cash' }),
    Object.freeze({ id: 'bank', label: 'Bank' }),
    Object.freeze({ id: 'card', label: 'Card' }),
    Object.freeze({ id: 'eft', label: 'EFT' })
  ]);
  /** the groups the core reads by KIND, and how a payment mode lands: the REAL account money comes into (EFT, BPAY, PayID and a cheque reach the bank; EFTPOS is a card settlement) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', eft: 'bank', bpay: 'bank', payid: 'bank', cheque: 'bank', card: 'card', eftpos: 'card' },
    kinds: {
      tax: 'gst_and_statutory',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };

  /** the words a refusal quotes (b6): AASB 102 Inventories — cost formulas (FIFO / weighted average, para 25); measured at the lower of cost and net realisable value (para 9) */
  const CITE = { inventoryFormula: 'AASB 102 para 25', lowerOfCostNrv: 'AASB 102 para 9' };
  /** the ledger an accrued expense is owed on: wages, salaries, superannuation and staff amenities (employee benefits) are wages payable; the rest are accrued expenses */
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* ⭐ BANK STATEMENTS (b7) — the amount prefixes and the whole words a narration uses; presets = a LAYOUT, not a bank (none named until its file is read), verify:true. NO tax row here: GST on a fee comes from the rule's tax code (learn), never from "it is a fee" (auditor to confirm).
   B5-01 (Fable review 5): PHRASES only. A bare FEE / INT / INTEREST / WDL / WITHDRAWAL named an account for "SMITH LEGAL PROFESSIONAL FEE", "INT TRANSFER FROM J SMITH" and "WITHDRAWAL ONLINE ... TFR SMITH PLUMBING"; bank-recon now tries a party before these words and never calls a word-rule proposal ready without the person's tick. */
  const BANK = {
    amountPrefixes: ['$', 'a$', 'aud'], minorUnit: 'cents',
    /* FIN-115 (14 Nov): the headers a bank prints (Westpac / St.George "Narrative", NAB "Transaction Details") and the two exports with NO header row (CommBank NetBank: date, signed amount, description, balance; ANZ: date, signed amount, description). The banks publish no column list (ANZ, Westpac, NAB and CommBank help pages read on 14 Nov name the export but not its columns), so every one is verify:true: CommBank's order is from a converter vendor's page (statement-converter.pages.dev, "date, amount, description, and running balance"; debits negative), ANZ's from the same shape, NAB's from the Transaction Details heading its export carries. A file that fits none is refused in words; one whose descriptions all read blank is warned. */
    presets: {
      narrative: { bank: 'Narrative layout', verify: true, note: 'Date · Narrative · Debit Amount · Credit Amount · Balance', map: { date: ['Date'], narration: ['Narrative'], debit: ['Debit Amount'], credit: ['Credit Amount'], balance: ['Balance'] } },
      westpac: { bank: 'Westpac / St.George', verify: true, note: 'Date · Narrative · Debit Amount · Credit Amount · Balance', map: { date: ['Date'], narration: ['Narrative'], debit: ['Debit Amount'], credit: ['Credit Amount'], balance: ['Balance'] } },
      nab: { bank: 'NAB', verify: true, note: 'Date · Amount · Transaction Details · Balance', map: { date: ['Date'], amount: ['Amount'], narration: ['Transaction Details'], balance: ['Balance'] } },
      cba: { bank: 'CommBank NetBank (no header row)', verify: true, note: 'Date · Amount (money out is negative) · Description · Balance', map: {}, headerless: { count: 4, map: { date: 0, amount: 1, narration: 2, balance: 3 } } },
      anz: { bank: 'ANZ (no header row)', verify: true, note: 'Date · Amount (money out is negative) · Description', map: {}, headerless: { count: 3, map: { date: 0, amount: 1, narration: 2 } } }
    },
    keywords: {
      default: {
        charges: ['ACCOUNT FEE', 'MERCHANT FEE', 'MONTHLY FEE', 'SERVICE FEE', 'BANK CHARGE'],
        interest: ['CREDIT INTEREST', 'INTEREST PAID'],
        atm: ['ATM', 'ATM WITHDRAWAL', 'CASH OUT'],
        cash_deposit: ['CASH DEPOSIT', 'DEPOSIT CASH', 'CASH DEP'],
        cheque_return: ['DISHONOUR', 'DISHONOURED', 'RETURNED', 'REVERSAL'],
        transfer: ['EFT', 'BPAY', 'OSKO', 'PAYID', 'DIRECT CREDIT', 'DIRECT DEBIT', 'TRANSFER', 'NPP'],
        own_transfer: ['TRANSFER TO SAVINGS', 'TRANSFER FROM SAVINGS', 'TO SAVINGS', 'FROM SAVINGS', 'OWN ACCOUNT', 'INTERNAL TRANSFER'],
        tax_office: ['ATO', 'BAS', 'TAX OFFICE', 'ACTIVITY STATEMENT'],
        card_settlement: ['CARD SETTLEMENT', 'EFTPOS', 'MERCHANT SETTLEMENT']
      }
    }
  };

  /** the fiscal year: 1 July to 30 June, written '2026-27' (the ATO writes "2026–27 income year") — ato.gov.au › Financial year */
  const FISCAL_YEAR = { startMonth: 7, label: 'split' };

  /**
   * ⭐ THE PACK — the regulation contract (regulation.js) in one object. The chart rows keep their top-level names (groups · ledgers · expense_classes ·
   * income_classes) because chart.js reads them there; `sch3` is the contract's NAME for the statement-line table — its content here is AASB 101's.
   */
  /** v1.45.0 (FX1) — FOREIGN CURRENCY: which rate the tax value of a foreign-currency supply uses (data; the rate itself is evidence the owner enters or imports) */
  const FX_AU = {
    standard: 'AASB 121: a foreign-currency transaction at the spot rate of its date; monetary items at the closing rate; differences to profit or loss',
    tax_rate_source: 'official',
    tax_rate_rule:
      'GST Act s 9-85 (GST Regulations r 9-85.01): an ATO-accepted rate — the RBA rate, or a published bank rate used consistently — at the time the GST is attributed',
    official_name: 'RBA or another ATO-accepted rate'
  };

  /**
   * ⭐ EXPORT RULES (ACC-188, P1-7) — what Australia's book pack says that is Australia's, in the shape bookpack's exportOf_ reads (reg-in.js EXPORT is the first):
   * the code book's columns (the statement line, the AASB group; SAF-T grouping = the account's nature, Australia has no SAF-T mandate so the OECD shape is a completeness list, as for India),
   * the tax lines of a SAF-T-shaped file (a GST line: the gst_collected ledger is output GST, gst_paid is input GST; ONE head, so the rate is the percentage as given, never halved) and the
   * ABN as the registration type. No tallyXml: an Australian practice does not import Tally XML, so bookpack leaves tally.xml out for this pack.
   */
  const GST_TAX_LINE_ROLES = { gst_collected: 'output', gst_paid: 'input' };
  const EXPORT = {
    codeBookColumns: ['code', 'role', 'name', 'group', 'group_name', 'nature', 'statement', 'line', 'line_label', 'saft_category', 'saft_code'],
    /** one ledger of the chart as a row of the code book, in the order of codeBookColumns (the statement line and the SAF-T grouping beside its code and name) */
    codeBookRow: function (a) {
      return {
        code: a.code,
        role: a.role || '',
        name: a.name,
        group: a.group,
        group_name: a.group_name,
        nature: a.nature,
        statement: a.statement,
        line: a.line,
        line_label: a.line_label,
        saft_category: String(a.nature || '').toUpperCase(),
        saft_code: a.line || a.group
      };
    },
    groupName: function (row) {
      return row.group_name;
    } /* the group name trial_balance.csv prints beside a code */,
    taxScheme: 'ABN',
    taxTable: { TaxType: 'GST', Description: 'Goods and Services Tax' },
    taxLine: function (a) {
      return GST_TAX_LINE_ROLES[a.role] ? { dir: GST_TAX_LINE_ROLES[a.role], code: 'GST' } : null;
    },
    taxPercentage: function (t, rate) {
      var n = Number(rate);
      return rate == null || rate === '' || !Number.isFinite(n) ? null : String(n);
    },
    taxCodeDescription: function (a) {
      return a.role === 'gst_paid' ? 'GST on purchases' : 'GST on sales';
    }
  };

  const PACK_1_0 = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    /* v1.65.0: coin rounding at the counter — the CASH tender rounds to step_minor; the difference posts as round-off */
    cashRounding: Object.freeze({
      'step_minor': 5,
      'tender': 'cash',
      'cite': 'cash totals round to the nearest 5c (RBA, since 1992); card and other tenders pay the exact total ⚠'
    }),
    slip: Object.freeze({
      'langs': ['en'],
      'titles': { 'tax': { 'en': 'Tax invoice' }, 'credit_note': { 'en': 'Adjustment note' }, 'held': { 'en': 'Bill — not a tax invoice' }, 'plain': { 'en': 'Receipt' } },
      'cite': 'GST Act s.29-70: the words "Tax invoice"; credit_note: GST Act Div 29-B ("adjustment note", s.29-75, ATO GSTR 2013/1); `held` (v1.73.0): a sale over A$1,000 saved without the buyer named (s.29-70(1)(c)(ii)) prints as a bill, not a tax invoice'
    }),
    id: 'AU',
    version: '1.0.0',
    name: 'Australia · GST',
    verified: false,
    country: 'AU',
    basis: 'AASB 101 statement lines · Division 40 ITAA 1997 · ATO BAS labels',
    currency: 'AUD',
    sch3: LINES_AU,
    groups: GROUPS_AU,
    ledgers: LEDGERS_AU,
    expense_classes: EXPENSE_CLASSES_AU,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES_AU,
    asset_classes: ASSET_CLASSES_AU,
    entity_bases: ENTITY_BASES_AU,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    payments: PAYMENTS /* v1.90.0: the tenders a shop here is offered, ids of chart.paymentModes (no UPI) */,
    depreciation: { assetClasses: ASSET_CLASSES_AU, entityBases: ENTITY_BASES_AU, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    voucherSeries: VOUCHER_SERIES_AU,
    manualSeries: MANUAL_SERIES_AU,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX_AU,
    fx: FX_AU,
    /* v1.42.0 (CS2): the country's own locale (en-AU — 1,234,567.50 · 13/10/2026) and its IANA zones. Australia is MULTI-ZONE (three standard offsets, DST in the south-east only):
     the Country setup step ASKS which one, with the browser's zone preselected when it is one of these. Sydney first — the most populous, and the fallback when the browser's zone
     is not Australian. The list is the IANA canonical zones for AU (tzdata `zone1970.tab`): no aliases (Australia/Canberra, Australia/NSW …), so a stored value is always canonical. */
    locale: { format: 'en-AU', langs: ['en'], cur: ['AUD'] },
    timeZones: [
      'Australia/Sydney',
      'Australia/Melbourne',
      'Australia/Brisbane',
      'Australia/Perth',
      'Australia/Adelaide',
      'Australia/Darwin',
      'Australia/Hobart',
      'Australia/Broken_Hill',
      'Australia/Lindeman',
      'Australia/Eucla',
      'Australia/Lord_Howe'
    ],
    /* Australia's own rule functions (none is called by the core; the api / web read them by name) */
    /* A-F-14 (batch 1126): the ABN is a BUSINESS number, not a GST registration (a shop under A$75,000 has one and charges no GST); the api reads `registers`, never a literal word */
    taxId: {
      name: 'ABN',
      hint: 'ABN · 11 digits',
      registers: false,
      check: function (v) {
        var r = abnCheck(v);
        return { ok: r.ok, value: r.abn != null ? r.abn : null, why: r.ok ? null : r.why };
      }
    },
    abn: ABN,
    taxInvoice: taxInvoice,
    supplyKindOf: supplyKindOf,
    moveIn: MOVE_IN_MAP.moveIn(TAX_AU.supplyKinds) /* v1.38.0 (IM1): Xero / QBO account types, system accounts and tax codes → this chart */,
    export: EXPORT,
    /* v1.39.0 (BAS1): the return's own words — `short` is what a screen calls it, `authority` / `portal` where the shop lodges it (ChitBridge prepares, it does not lodge) */
    returns: {
      id: 'BAS',
      name: 'Business activity statement',
      short: 'BAS',
      authority: 'ATO',
      portal: 'ATO Online services for business',
      frequencies: ['quarterly', 'monthly'],
      labels: BAS_LABELS,
      g10_g11: G10_G11_ROWS,
      periods: basPeriods,
      bas: bas,
      /* Z-F-02: the host reads the GST paid on entries that also hold a capital-asset line and adds it as one movement row of this role (dr_minor); bas() splits 1B by it */
      capitalGst: { tax_role: 'gst_paid', roles: ASSET_CLASSES_AU.map(function (c) { return c.cost_role; }), memo_role: GST_ON_CAPITAL_ROLE },
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no GST kind',
        kinds: ['taxable', 'gst_free', 'input_taxed'],
        boxes: ['G3'],
        ask: 'Is this sale taxable, GST-free or input-taxed?',
        why: 'A sale at 0% that names no kind stays on Sales (4000), so BAS G3 does not count it. We never assume GST-free: it is a list in the law, not a default.',
        cite: 'GST Act 1999 Div 38 (GST-free), Div 40 (input-taxed); ato.gov.au › GST labels on your BAS'
      })
    },
    thresholds: {
      registration: TAX_AU.registration,
      monthly_from_minor: 2000000000,
      simpler_bas_below_minor: 1000000000,
      cite: 'GST Act 1999 s.23-15 (register at $75,000), s.27-15 (monthly tax periods from $20 million); ato.gov.au › Simpler BAS ($10 million)'
    },
    /* ⭐ W-AU-8 (dated pack data, Athi 11 Nov 2026): THE COMMONWEALTH PENALTY UNIT AS DATED DATA (Crimes Act 1914 s.4AA; the amount is set by instrument). `amount_minor` is cents; the row in
       force on a date is tax-packs.rowAsOf(pack.penalty_unit, date). A penalty stated in units (a BAS failure to lodge: 1 unit per 28 days or part, up to 5) is units × the row in force on
       the day it is imposed. Nothing computes a penalty here: this is the number the units are worth. 'unconfirmed': the amounts are the RULE-WATCH 8b audit's; the 2026 instrument's page
       was opened on legislation.gov.au (title, status in force, dated 16 June 2026) but its operative section and ato.gov.au (403) were not readable. */
    penalty_unit: Object.freeze([
      Object.freeze({
        from: '2024-11-07',
        to: '2026-06-30',
        amount_minor: 330 * 100,
        cite: 'Crimes Act 1914 s.4AA: a penalty unit is A$330 from 7 Nov 2024 (RULE-WATCH 8b, secondary; the instrument that set it was not opened)',
        source: Object.freeze({ title: 'RULE-WATCH 8b audit (11 Nov 2026), secondary; ato.gov.au returned 403', url: null, instrument: null, date: '2024-11-07', primary: false }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        from: '2026-07-01',
        to: null,
        amount_minor: 364 * 100,
        cite: 'Crimes Act 1914 s.4AA as set by the Crimes (Amount of a Penalty Unit) Instrument 2026 (F2026N00424): A$364 from 1 Jul 2026',
        source: Object.freeze({
          title: 'Crimes (Amount of a Penalty Unit) Instrument 2026, Federal Register of Legislation (page opened: status In force, dated 16 June 2026; the section giving the amount and the commencement was not on the page read)',
          url: 'https://www.legislation.gov.au/F2026N00424/asmade/text',
          instrument: 'F2026N00424',
          date: '2026-06-16',
          primary: true
        }),
        status: 'unconfirmed'
      })
    ]),
    retentionYears: 5 /* TAA 1953 Sch 1 s.382-5: keep records for five years; ato.gov.au › How long to keep your records */,
    /* v1.48.0 (W2-BOOKS): the same number as a records table (the standard's `records` shape, as AE carries it) — five years from when the record was prepared or the transaction completed, whichever is later */
    records: {
      years: { standard: 5 },
      cite: 'TAA 1953 Sch 1 s.382-5 (five years, from the later of preparing the record and completing the transaction); ato.gov.au › Records you need to keep › How long to keep your records'
    },
    /* v1.41.0 (CPS1): what this pack LEAVES OUT and why, in its own words — read by tools/country-matrix.cjs (docs/COUNTRY-STANDARD.md A10); a key names a member of the standard */
    scope: {
      out: {
        'tax.rcm': 'Div 84 reverse charge on imported services is a later round (docs/design/core-vs-packs/AU1-FOLLOW-UP.md §3)',
        payroll: "PAYG withholding, superannuation guarantee and Single Touch Payroll are OUT OF SCOPE (this file's header) — named so they are not forgotten"
      },
      partial: {
        bank: "amount prefixes and keywords only; no bank's CSV preset until a real statement is read (AU1 follow-up §3)"
      }
    }
  };

  /* ⭐ AU pack 1.0.1 (28 Nov 2026, Athi): 1.0.0 (PACK_1_0) stays registered EXACTLY as written, in `previous`; the new members are src/reg-au-adjust.js overlay() */ const OVER = ADJUST.overlay(PACK_1_0), PACK_1_0_1 = Object.assign({}, PACK_1_0, { version: '1.0.1', tax: OVER.tax, returns: OVER.returns, previous: Object.freeze([PACK_1_0]) }); /* ⭐ AU pack 1.0.2 (29 Nov 2026, Athi: "fix the bad-debt issue"): 1.0.1 stays registered EXACTLY as written; 1.0.2 releases only the bad-debt GST adjustment (reg-au-adjust badDebtRelease) */ const BAD_DEBT = ADJUST.badDebtRelease(PACK_1_0_1), PACK = Object.assign({}, PACK_1_0_1, { version: '1.0.2', tax: BAD_DEBT.tax, returns: BAD_DEBT.returns, previous: Object.freeze([PACK_1_0, PACK_1_0_1]) });
  /* ⭐ AU pack 1.0.3 (1 Dec 2026, REQ-DEPRECIATION-METHOD): 1.0.2 stays as written in `previous`; the depreciation member declares that the OWNER chooses prime cost or diminishing value (no default), the legacy words slm and wdv read only as a shop preselect, and buildings (Div 43) the ONE method prime cost. The arithmetic is 1.0.2's compute. */ const PACK_1_0_3 = KIT.methodVersion(PACK, '1.0.3', { base: { owner_must_choose: true, source: 'ITAA 1997 Division 40, prime cost and diminishing value (section numbers NOT verified: ato.gov.au not read)', source_status: 'unverified', from: null }, aliases: { slm: 'prime_cost', wdv: 'diminishing_value' }, fixed: { buildings: { method: 'prime_cost', source: 'Div 43 ITAA 1997 s.43-25: capital works 2.5% a year (the pack row cite)' } } }); /* ⭐ AU pack 1.0.4 (2 Dec 2026): 1.0.3 stays as written in `previous`; the new members (bank.suggest, returns.outside_rows, the tax-invoice correction to MORE THAN A$82.50) are src/reg-au-v104.js overlay() */ const PACK_1_0_4 = Object.assign({}, PACK_1_0_3, V104.overlay(PACK_1_0_3, PACK_1_0_3.taxInvoice), { version: '1.0.4', previous: Object.freeze(PACK_1_0_3.previous.concat([PACK_1_0_3])) }); /* ⭐ AU pack 1.0.5 (4 Dec 2026): 1.0.4 stays as written in `previous`; the new members (returns.creditWaits, the BAS answer's credit_waiting) are src/reg-au-v105.js overlay() */ const PACK_1_0_5 = Object.assign({}, PACK_1_0_4, V105.overlay(PACK_1_0_4), { version: '1.0.5', previous: Object.freeze(PACK_1_0_4.previous.concat([PACK_1_0_4])) }); /* ⭐ AU pack 1.0.6 (4 Dec 2026): 1.0.5 stays as written in `previous`; the new member returns.basis (cash-basis GST, src/reg-au-v106.js) */ const PACK_1_0_6 = Object.assign({}, PACK_1_0_5, V106.overlay(PACK_1_0_5), { version: '1.0.6', previous: Object.freeze(PACK_1_0_5.previous.concat([PACK_1_0_5])) }); /* ⭐ AU pack 1.0.7 (4 Dec 2026): 1.0.6 stays as written in `previous`; BAS W1 / W2 (PAYG withholding) from the pay-run lines are src/reg-au-v107.js overlay() */ const PACK_1_0_7 = Object.assign({}, PACK_1_0_6, V107.overlay(PACK_1_0_6), { version: '1.0.7', previous: Object.freeze(PACK_1_0_6.previous.concat([PACK_1_0_6])) }); /* ⭐ AU pack 1.0.8 (5 Dec 2026, W-32): 1.0.7 stays as written in `previous`; the ATO payment also clears PAYG withholding (remitHeads) and the BAS answer says what is owed per liability — src/reg-au-v108.js overlay() */ const PACK_1_0_8 = Object.assign({}, PACK_1_0_7, V108.overlay(PACK_1_0_7), { version: '1.0.8', previous: Object.freeze(PACK_1_0_7.previous.concat([PACK_1_0_7])) }); /* ⭐ AU pack 1.0.9 (10 Dec 2026, CTRY-149): 1.0.8 stays as written in `previous`; tax.timing.eligibility and returns.basis.eligibility (a WARN-ONLY advisory, limits unconfirmed) are src/reg-au-v109.js overlay() */ const PACK_1_0_9 = Object.assign({}, PACK_1_0_8, V109.overlay(PACK_1_0_8), { version: '1.0.9', previous: Object.freeze(PACK_1_0_8.previous.concat([PACK_1_0_8])) }); /* ⭐ AU pack 1.0.10 (15 Dec 2026): 1.0.9 stays as written in `previous`; the new members (returns.overpay, returns.closeInOrder: product policy, no statute behind them) are src/reg-au-v1010.js overlay() */ const PACK_1_0_10 = Object.assign({}, PACK_1_0_9, V1010.overlay(PACK_1_0_9), { version: '1.0.10', previous: Object.freeze(PACK_1_0_9.previous.concat([PACK_1_0_9])) }); /* ⭐ AU pack 1.0.11 (15 Dec 2026): 1.0.10 stays as written in `previous`; moveIn only (display type names, Xero Depreciation = expense), src/reg-au-v1011.js overlay() */ const PACK_1_0_11 = Object.assign({}, PACK_1_0_10, V1011.overlay(PACK_1_0_10, MOVE_IN_2, MOVE_IN_MAP), { version: '1.0.11', previous: Object.freeze(PACK_1_0_10.previous.concat([PACK_1_0_10])) }); /* ⭐ AU pack 1.0.12 (16 Dec 2026, MOVEIN-GBOX-1): 1.0.11 stays as written in `previous`; returns.movedin_purchases and the two bas() row roles are src/reg-au-v1012.js overlay() */ const PACK_1_0_12 = Object.assign({}, PACK_1_0_11, V1012.overlay(PACK_1_0_11), { version: '1.0.12', previous: Object.freeze(PACK_1_0_11.previous.concat([PACK_1_0_11])) }); /* ⭐ AU pack 1.0.13 (17 Dec 2026, G11-GST-FREE-1217): 1.0.12 stays as written in `previous`; the inclusive basis row, the tax-code reading and the roles that are never purchases are src/reg-au-v1013.js overlay() */ const PACK_1_0_13 = Object.assign({}, PACK_1_0_12, V1013.overlay(PACK_1_0_12), { version: '1.0.13', previous: Object.freeze(PACK_1_0_12.previous.concat([PACK_1_0_12])) }); /* ⭐ AU pack 1.0.14 (17 Dec 2026, au-bank-words-1217): 1.0.13 stays as written in `previous`; the bank's own fee and tax-office words are src/reg-au-v1014.js overlay() */ const PACK_1_0_14 = Object.assign({}, PACK_1_0_13, V1014.overlay(PACK_1_0_13), { version: '1.0.14', previous: Object.freeze(PACK_1_0_13.previous.concat([PACK_1_0_13])) }); /* ⭐ AU pack 1.0.15 (18 Dec 2026, payee-memory-1218): 1.0.14 stays as written in `previous`; bank.payeeKey (lead, via, place words) is src/reg-au-v1015.js overlay() */ const PACK_1_0_15 = Object.assign({}, PACK_1_0_14, V1015.overlay(PACK_1_0_14), { version: '1.0.15', previous: Object.freeze(PACK_1_0_14.previous.concat([PACK_1_0_14])) }); /* ⭐ AU pack 1.0.16 (19 Dec 2026, au-purchases-1219): 1.0.15 stays as written in `previous`; expense_classes gains Purchases (5000) so the bank line lists it, src/reg-au-v1016.js overlay() */ const PACK_1_0_16 = Object.assign({}, PACK_1_0_15, PURCHASES_OVERLAY.overlay(PACK_1_0_15), { version: '1.0.16', previous: Object.freeze(PACK_1_0_15.previous.concat([PACK_1_0_15])) }); /* ⭐ AU pack 1.0.17 (22 Dec 2026, ppl60-pack-1222): 1.0.16 stays as written in `previous`; the payroll member (Schedules 1, 8, 15, super rows) is src/reg-au-v1017.js overlay(), read by src/reg-au-payg.js; nothing calls it yet */ const PACK_1_0_17 = Object.assign({}, PACK_1_0_16, V1017.overlay(PACK_1_0_16), { version: '1.0.17', previous: Object.freeze(PACK_1_0_16.previous.concat([PACK_1_0_16])) }); /* ⭐ AU pack 1.0.18 (22 Dec 2026, PAY-DED-1a): 1.0.17 stays as written in `previous`; the ledger role deductions_payable (2440) is src/reg-au-v1018.js overlay() */ const PACK_1_0_18 = Object.assign({}, PACK_1_0_17, V1018.overlay(PACK_1_0_17), { version: '1.0.18', previous: Object.freeze(PACK_1_0_17.previous.concat([PACK_1_0_17])) }); /* ⭐ AU pack 1.0.19 (23 Dec 2026, au-super12-1223, LAW-CHANGE LOG): 1.0.18 stays as written in `previous`; the super row starts 2025-07-01 (SGAA 1992 s.19(2) item 13), src/reg-au-v1019.js overlay() */ const PACK_1_0_19 = Object.assign({}, PACK_1_0_18, V1019.overlay(PACK_1_0_18), { version: '1.0.19', previous: Object.freeze(PACK_1_0_18.previous.concat([PACK_1_0_18])) }); /* ⭐ AU pack 1.0.20 (23 Dec 2026, au-super12-1223): 1.0.19 stays as written in `previous`; returns.basis narrows rule R9 (a credit note on a sale paid in full), src/reg-au-v1020.js overlay() */ const PACK_1_0_20 = Object.assign({}, PACK_1_0_19, V1020.overlay(PACK_1_0_19), { version: '1.0.20', previous: Object.freeze(PACK_1_0_19.previous.concat([PACK_1_0_19])) });
  /* ⭐ AU pack 1.0.21 (23 Dec 2026, legalforms-1223): 1.0.20 stays as written in `previous`; the one new member is legalForms, the shop's own answer to "what kind of business is it" (asked at Country setup). Every value is a key of entity_bases (guard: tests/legal-forms.test.js). Labels are the shopkeeper's words; the entity names are the ATO's own (sole trader, partnership, company, trust: ato.gov.au business structures; page not read here, so no cite on the words beyond the entity_bases keys). */
  const LEGAL_FORMS_AU = Object.freeze([{ value: 'sole_trader', label: 'Sole trader' }, { value: 'partnership', label: 'Partnership' }, { value: 'company', label: 'Company (Pty Ltd)' }, { value: 'trust', label: 'Trust' }].map(Object.freeze));
  const PACK_1_0_21 = Object.assign({}, PACK_1_0_20, { version: '1.0.21', legalForms: LEGAL_FORMS_AU, previous: Object.freeze(PACK_1_0_20.previous.concat([PACK_1_0_20])) }); /* ⭐ AU pack 1.0.22 (24 Dec 2026, payg-1224, the owner's decision): 1.0.21 stays as written in `previous`; the BAS reads W1 / W2 from 1 July 2026 (returns.payg, one row), src/reg-au-v1022.js overlay() */ const PACK_1_0_22 = Object.assign({}, PACK_1_0_21, V1022.overlay(PACK_1_0_21), { version: '1.0.22', previous: Object.freeze(PACK_1_0_21.previous.concat([PACK_1_0_21])) }); /* ⭐ AU pack 1.0.23 (30 Dec 2026, BANK-SALE-PLAN-1229): 1.0.22 stays as written in `previous`; bank.money_in names the answers a bank line may be given for the shop's own money in (a product choice, no statute): bank-entry.whatIsThis and the api read it */ const EXPORTS = Object.assign({}, PACK_1_0_22, { version: '1.0.23', bank: Object.freeze(Object.assign({}, PACK_1_0_22.bank, { money_in: Object.freeze(['sale', 'owner_capital']) })), previous: Object.freeze(PACK_1_0_22.previous.concat([PACK_1_0_22])) });

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegAU. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAU = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.116.0 · reg-ae-law · sha256 3914c449f2f0dafda65b2421b5ebde7ce38a0dd86ea388ea7cc9a7235fd1389b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-ae-law. Edited ONLY in chitbridge-engines/src/reg-ae-law.js; every platform adopts a released version of it. */
/*
 * OWNS      the UAE's laws the regulation pack states as DATA: the Designated Zones by Emirate (VAT Decree-Law Art. 50), the e-invoicing mandate's scope, phases and penalties (MoF decisions), and Corporate Tax (CTL) bands and reliefs. DATA only; no code path.
 * CALLED BY reg-ae.js (pack.designatedZones, pack.einvoice, pack.corporateTax: read by the registration and e-invoicing screens and the country matrix). Moved out of reg-ae.js unchanged (v1.98.0 file-size ceiling).
 * FLOW      reg-ae.js requires this file ──▶ { DESIGNATED, EINVOICE, CORPORATE_TAX } ──▶ the pack's members of those names
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note The UAE's zones, e-invoicing mandate and Corporate Tax data, moved out of reg-ae.js with no change of data.
  /** the seven Emirates, in the order the FTA's Designated Zones list groups them (DZ); RET Box 1 reports standard-rated supplies by Emirate (ER Art. 72(2)) */
  /** the Designated Zones named in the FTA's list (Cabinet Decision 59 of 2017 as amended by 35 of 2018) — DATA, 23 names; DL Art. 50: a Designated Zone "shall be treated as being outside the State". ⚠️ an FTA news item of 30 Oct 2021 says 27 — the four later additions were not found in a fetched official document (AE0 §14) */
  const DESIGNATED_ZONES = {
    'Abu Dhabi': [
      'Free Trade Zone of Khalifa Port',
      'Abu Dhabi Airport Free Zone',
      'Khalifa Industrial Zone',
      'Al Ain International Airport Free Zone',
      'Al Butain International Airport Free Zone'
    ],
    'Dubai': [
      'Jebel Ali Free Zone (North-South)',
      'Dubai Cars and Automotive Zone (DUCAMZ)',
      'Dubai Textile City',
      'Free Zone Area in Al Quoz',
      'Free Zone Area in Al Qusais',
      'Dubai Aviation City',
      'Dubai Airport Free Zone',
      'International Humanitarian City – Jebel Ali'
    ],
    'Sharjah': ['Hamriyah Free Zone', 'Sharjah Airport International Free Zone'],
    'Ajman': ['Ajman Free Zone'],
    'Umm Al Quwain': ['Umm Al Quwain Free Trade Zone in Ahmed Bin Rashid Port', 'Umm Al Quwain Free Trade Zone on Sheikh Mohammed Bin Zayed Road'],
    'Ras Al Khaimah': ['RAK Free Trade Zone', 'RAK Maritime City Free Zone', 'RAK Airport Free Zone'],
    'Fujairah': ['Fujairah Free Zone', 'FOIZ (Fujairah Oil Industry Zone)']
  };
  const DESIGNATED = {
    zones: DESIGNATED_ZONES,
    count: 23,
    count_note:
      'FTA news of 30 Oct 2021 says "a full list of all 27 Designated Zones"; the four additions were not found in a fetched official document — treat this as data to be refreshed from the FTA page, not a constant',
    cite: 'DL Arts. 50–52; ER Art. 51; FTA list (Cabinet Decision 59 of 2017 as amended by 35 of 2018) https://tax.gov.ae/-/media/Files/FTA/links/Legislation/VAT/ar/05-designated-zones.pdf'
  };

  /**
   * ⭐ E-INVOICING — the mandate's scope and dates as DATA (MoF decisions; AE0 §12). Generation (PINT-AE, the 5-corner model) is a later round; what is decided is recorded here
   * so a screen can say when a shop is in scope. B2C is OUT until the Minister decides otherwise (MD244 Art. 5(2)).
   */
  const EINVOICE = {
    model: '5-corner DCTCE (Decentralised Continuous Transaction Control and Exchange), Peppol PINT-AE',
    spec_id: 'urn:peppol:pint:billing-1@ae-1',
    participant_scheme: '0235',
    scope: {
      b2b: true,
      b2g: true,
      g2b: true,
      g2g: true,
      b2c: false,
      regardless_of_vat_registration: true,
      excluded: [
        'sovereign government transactions',
        'airline passenger tickets (Electronic Ticket) and ancillary services (EMD)',
        'airline cargo under an Airway Bill (24 months only)',
        'financial services exempt from VAT or zero-rated under ER Art. 42'
      ],
      cite: 'MD243 Arts. 3–4; MD244 Art. 5(2); EI-MF §2; EI-GL §6.2'
    },
    phases: [
      { from: '2026-07-01', kind: 'pilot_and_voluntary', cite: 'MD244 Art. 3(4), Art. 4' },
      {
        revenue_at_least_minor: 5000000000,
        asp_by: '2026-10-30',
        live: '2027-01-01',
        cite: 'MD244 Art. 5(1)(a) as amended by MD66 Art. One (ASP by 30 Oct 2026, was 31 Jul 2026)'
      },
      { revenue_below_minor: 5000000000, asp_by: '2027-03-31', live: '2027-07-01', cite: 'MD244 Art. 5(1)(b)' },
      { kind: 'government', asp_by: '2027-03-31', live: '2027-10-01', cite: 'MD244 Art. 5(1)(c)' }
    ],
    revenue_definition: 'the gross income earned by a Person during the most recent Accounting Period, based on the financial statements (MD244 Art. 1)',
    issue_within_days: 14 /* MD243 Art. 6(5): from the Date of Business Transaction (the earlier of the transaction date or receipt of payment); a Registrant: DL Art. 67 */,
    report_to_fta_within: null /* MD243 Art. 6(6): "within the timeline prescribed by the Minister" — not yet fixed in any fetched decision (AE0 §14) */,
    doc_types: ['invoice', 'credit_note'] /* MD243 Art. 6; no debit note */,
    transaction_flags: [
      'free_trade_zone',
      'deemed_supply',
      'margin_scheme',
      'summary_invoice',
      'continuous_supply',
      'disclosed_agent_billing',
      'ecommerce',
      'exports'
    ] /* EI-MF field 5 */,
    mandatory_fields: 51 /* EI-MF §4.1 — the list itself is the MoF's document, not copied here */,
    system_failure_notice_days: 2 /* MD243 Art. 12 (business days) */,
    penalties: {
      not_implemented_per_month_minor: 500000,
      late_document_each_minor: 10000,
      late_document_month_cap_minor: 500000,
      failure_notice_per_day_minor: 100000,
      voluntary_adopters_exempt: true,
      cite: 'CD106 Arts. 2–3 and annex; EI-GL §8.2'
    },
    cite: 'TPL Art. 4(bis); MD243 (https://mof.gov.ae/wp-content/uploads/2025/09/Ministerial-Decision-no.-243-of-2025-on-the-Electronic-Invoicing-System.pdf); MD244 (https://mof.gov.ae/wp-content/uploads/2025/09/Ministerial-Decision-No.-244-of-2025-on-the-Implementation-of-the-Electronic-Invoicing-System.pdf); MD66 of 2026; CD106 of 2025; EI-GL v1.1; EI-MF v1.0'
  };

  /** Corporate Tax as DATA (CTL; AE0 §11) — the chart has the payable and the expense; NOTHING computes it yet */
  const CORPORATE_TAX = {
    law: 'Federal Decree-Law No. 47 of 2022 (amended by 60/2023, 40/2024, 28/2025)',
    from: 'financial years beginning on or after 2023-06-01',
    bands: [
      { upto_minor: 37500000, rate: 0, cite: 'CTL Art. 3(1)(a); Cabinet Decision 116 of 2022 Arts. 2–3' },
      { above_minor: 37500000, rate: 9, cite: 'CTL Art. 3(1)(b); CD116' }
    ],
    qualifying_free_zone_person: { qualifying_income_rate: 0, other_rate: 9, cite: 'CTL Art. 3(2)' },
    small_business_relief: {
      revenue_upto_minor: 300000000,
      periods_ending_by: '2026-12-31',
      extension_announced: 'to tax periods ending on or before 2029-12-31 (Ministerial Decision 131, MoF news 7 Aug 2026 — text not fetched)',
      cite: 'MD73 Art. 2'
    },
    top_up_tax: { rate: 15, from: '2025-01-01', group_revenue_eur: 750000000, cite: 'CTL Art. 3(3); Cabinet Decision 142 of 2024' },
    return_months: 9,
    pay_months: 9,
    cite: 'CTL Arts. 3, 48, 53(1); CD116; MD73; CD142; MoF Corporate Tax page'
  };

  /* AE-F-03 (Walk AE 21 Nov): the legal forms a UAE business is set up as, asked once at Country setup (a shop's own answer, never inferred). The forms of a company are those of the
     Commercial Companies Law (Federal Decree-Law 32 of 2021, Art. 10: general partnership, limited partnership, public and private joint stock, limited liability company); a sole
     establishment, a branch of a foreign company and a free-zone establishment or company are the other ways a licence is held. Text of the Law unread here: the list is data to refresh
     from the Ministry of Economy's company-forms page; it only labels the shop, nothing is computed from it. */
  var LEGAL_FORMS = [
    { value: 'sole', label: 'Sole establishment' },
    { value: 'llc', label: 'Limited liability company (LLC)' },
    { value: 'partnership', label: 'Partnership' },
    { value: 'joint_stock', label: 'Joint stock company (public or private)' },
    { value: 'free_zone_est', label: 'Free-zone establishment (FZE)' },
    { value: 'free_zone_co', label: 'Free-zone company (FZ-LLC)' },
    { value: 'branch', label: 'Branch of a foreign company' }
  ];
  /** AE pack 1.0.3 (W-43): the period CHOICES a shop is asked at setup (value · label · frequency · stagger) — the labels country-asks showed before this table existed (RET §2.1) */
  var PERIOD_CHOICES = Object.freeze([
    Object.freeze({ value: '1', label: 'Every three months, from Feb (tax year ends January)', frequency: 'quarterly', stagger: '1' }),
    Object.freeze({ value: '2', label: 'Every three months, from Mar (tax year ends February)', frequency: 'quarterly', stagger: '2' }),
    Object.freeze({ value: '3', label: 'Every three months, from Apr (tax year ends March)', frequency: 'quarterly', stagger: '3' }),
    Object.freeze({ value: '4', label: 'Every month', frequency: 'monthly', stagger: '4' })
  ]);
  var EXPORTS = { DESIGNATED: DESIGNATED, EINVOICE: EINVOICE, CORPORATE_TAX: CORPORATE_TAX, LEGAL_FORMS: LEGAL_FORMS, PERIOD_CHOICES: PERIOD_CHOICES };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAELaw (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAELaw = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.116.0 · reg-ae · sha256 6e36894711f5a44d448530d68fd3e6ea79d2fc6e6fcf3ca039e6ede3a1f3e63d — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-ae. Edited ONLY in chitbridge-engines/src/reg-ae.js; every platform adopts a released version of it. */
/*
 * OWNS      the UAE regulation pack: its chart, IFRS lines, VAT 5% with its supply kinds, the VAT201 periods, the corporate-tax facts and the dated records retention by tax, as data.
 * CALLED BY regulation.js (the registry), tax-packs.js (its tax member), gst-returns.js (the VAT201), the api and the web (adopted copies).
 * FLOW      loaded by the registry ──▶ validated against the country standard ──▶ handed to the accounting core and the tax engines as one frozen object
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  /* R1 (v1.51.0): the shared country helpers — src/pack-kit.js, loaded before this pack; a change there re-runs every country's golden */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse,
    pad2_ = KIT.pad2,
    ymd_ = KIT.ymd,
    lastDay_ = KIT.lastDay;
  /* the UAE's zones, e-invoicing mandate and Corporate Tax as data (src/reg-ae-law.js), loaded before this pack */
  var LAW = (root && root.CBRegAELaw) || (typeof require === 'function' ? require('./reg-ae-law') : null);
  // @stage tested
  // @stage-note [BOOKS · REGULATION PACK] United Arab Emirates: the chart of accounts, IFRS-style statement lines, VAT (5%, zero-rated and exempt supply kinds), the TRN
  // @stage-note format, the FTA tax-invoice particulars (full and simplified), the VAT201 boxes read from posted ledgers, tax periods and the 28th-day due date.
  // @stage-note DATA first, small rule functions beside it — the SHAPE of reg-au, not its content. Every rule cites the article it was read from.
  /**
   * reg-ae.js — THE UNITED ARAB EMIRATES REGULATION PACK (round AE1, v1.37.0, 2026-10-12).
   *
   * Owner, 2026-10-12: "segregate India and Australia and we should be able to add other countries as a selection list very quickly, next is UAE".
   * A country is ONE pack registered in regulation.js (one line in BUILT_IN_); the accounting core knows no country. This file holds what is UAE LAW
   * and not accounting principle, and NOTHING that is not in the research record: chitbridge-web docs/research/UAE-VAT-FACTS-2026-10.md (round AE0,
   * official sources only — the FTA's consolidated Decree-Law and Executive Regulation, the FTA returns guide, the MoF e-invoicing decisions).
   * Short names in the comments below are that file's: DL = Federal Decree-Law No. 8 of 2017 on VAT as amended to FDL 16 of 2024
   * (https://tax.gov.ae/Datafolder/Files/Legislation/2025/Federal-Decree-Law-No-8-of-2017-and-amendments.pdf); ER = Cabinet Decision No. 52 of 2017,
   * the Executive Regulation, as amended to CD 100 of 2024 (https://tax.gov.ae/Datafolder/Files/Legislation/Executive%20Regulation%20of%20Federal%20Decree%20Law%20No%208%20of%202017%20-%20Publish%20-%2004%2010%202024.pdf);
   * TPL = Federal Decree-Law No. 28 of 2022 on Tax Procedures (https://tax.gov.ae/Datafolder/Files/Legislation/2025/Federal%20Decree-Law%20No.%2028%20of%202022%20-%20publishing%2003%2012%202025.pdf);
   * TPL-ER = Cabinet Decision No. 74 of 2023 (https://tax.gov.ae/Datafolder/Files/Legislation/Cabinet%20Decision%20No.%2074%20of%202023%20on%20Executive%20Regulation%20of%20Federal%20Decree-Law%20No.%2028%20of%202022%20on%20Tax%20Procedures%20-%20For%20Publishing.pdf);
   * RET = FTA "VAT User Guide | Returns", Aug 2021 (https://tax.gov.ae/DataFolder/Files/Pdf/VAT%20Returns%20User%20GuideEnglishV40%2015%2008%202021%20SEP2021.pdf);
   * EI-MF = MoF "UAE Electronic Invoice Mandatory Fields" v1.0 (https://mof.gov.ae/wp-content/uploads/2026/02/UAE-Electronic-Invoice-mandatory-fields_V-1.0-23Feb2026.pdf);
   * EI-GL = MoF "UAE Electronic Invoicing Guidelines" v1.1 (https://mof.gov.ae/wp-content/uploads/2026/06/UAE-Electronic-Invoicing-Guidelines_V-1.1-01June2026.pdf);
   * MD243 / MD244 / MD66 / CD106 = the MoF e-invoicing decisions (URLs on each row below); CTL = Federal Decree-Law No. 47 of 2022 on Corporate Tax
   * (https://mof.gov.ae/wp-content/uploads/2026/01/Federal-Decree-Law-No.-47-of-2022-and-its-amendments-en-v13.1.26.pdf); DZ = the FTA's Designated Zones list
   * (https://tax.gov.ae/-/media/Files/FTA/links/Legislation/VAT/ar/05-designated-zones.pdf).
   *
   * ⚠️ `verified: false` until a UAE accountant has read it — the articles are as consolidated when written (2026-10); the FTA's text is the authority, this
   *    file is the record of it.
   * ⚠️ WHAT THE PACK LEAVES OUT, because the research found no official text for it (AE0 §14) — nothing below invents it:
   *    · a TRN check digit or fixed prefix (trn.check is a 15-digit FORMAT check only);
   *    · the Emirate sub-box letters 1a–1g of the return (Box 1 is answered for ONE Emirate, the one handed in, and says so);
   *    · the four Designated Zones that take the FTA's count from 23 to 27 (the 23 named ones are data; the count note says 27);
   *    · the reporting-to-FTA window for e-invoices (MD243 Art. 6(6): "within the timeline prescribed by the Minister", not yet fixed);
   *    · Cabinet decisions adding reverse-charge categories under DL Art. 48(8) (only the three categories in the Decree-Law itself are rows);
   *    · the VAT administrative-penalty amounts (Cabinet Decision 40 of 2017 as amended — not fetched);
   *    · Arabic terms: the research quotes English only, so no `label_ar` is carried yet; when an Arabic-reading accountant supplies them they sit BESIDE
   *      each English `label` (structure, never a mirrored second table), as plain strings with no bidi control marks (an LTR page must not carry U+200F).
   *    AERC (batch 1129, untagged): tax.determine now assesses UAE reverse charge on a purchase (rcm: true, a line naming its `rcm_category`) from `rcm.categories` below.
   *    OUT OF SCOPE (later rounds, said by name): the Profit Margin Scheme; the Tax Refunds for Tourists Scheme (Box 2); input-tax
   *    apportionment and the capital assets scheme (Box 9 adjustments); Designated-Zone supplies; Corporate Tax COMPUTATION (the payable ledger and the
   *    rate bands are present, nothing posts to them); e-invoice GENERATION (PINT-AE) — the mandate's dates and scope are data here.
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */

  /* ── the statement lines — 'bs' | 'pl' — IFRS wording: IAS 1 Presentation of Financial Statements paras 54 (financial position) and 82 / 102 (profit or loss, by nature). The UAE prescribes no statutory statement form (no Schedule III); Corporate Tax starts from accounting income (CTL) ── */
  const LINES_AE = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment', term: 'non_current' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories', term: 'current' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Trade and other receivables', term: 'current' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents', term: 'current' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets', term: 'current' },
    equity: { st: 'bs', side: 'equity', label: "Share capital / Owner's equity" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Trade and other payables', term: 'current' },
    tax_liabilities: { st: 'bs', side: 'liabilities', label: 'VAT and other tax liabilities', term: 'current' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities', term: 'current' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Revenue' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of sales' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    income_tax: { st: 'pl', side: 'expense', label: 'Income tax expense (Corporate Tax)' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's and reg-au's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) so an accountant moving a client in reads the same shape ── */
  const GROUPS_AE = [
    /* ── primary ── */
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Revenue', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    /* ── sub-groups ── */
    { code: 'bank_accounts', name: 'Bank accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* an overdraft is repayable on demand: IAS 1 para 69 */
    },
    { code: 'cash_on_hand', name: 'Cash on hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'deposits',
      name: 'Deposits',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1600, 1699],
      line: 'other_current_assets'
    },
    {
      code: 'tax_liabilities',
      name: 'VAT and tax liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'tax_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade payables',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade receivables',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /**
   * ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, plus the UAE's own. A customer is a line on `debtors`
   * carrying the party's id, a supplier a line on `creditors` (sub-ledgers, as in reg-in).
   * VAT: ONE head — `output_vat` (Due Tax, VAT201 Boxes 1 and 12) and `input_vat` (Recoverable Tax, Boxes 9 and 13). `rcm_vat` is the Due Tax a
   * registrant accounts for on a supply to himself (DL Art. 48(1): an import of Concerned Goods or Services "shall be treated as making a Taxable Supply to
   * himself, and shall be responsible for … accounting for Due Tax" — Box 3); its recovery lands on `input_vat` (Box 10). `corporate_tax_payable` is PRESENT so
   * the books have the slot (CTL Art. 48: settle "within (9) nine months from the end of the relevant Tax Period"); nothing posts to it — the computation is
   * a later round. `sales_zero_rated` · `sales_export` · `sales_exempt` · `purchases_reverse_charge` are present so Boxes 3, 4 and 5 can be READ from posted
   * ledgers when a shop posts there; the counter's posting rules land every sale on `sales` by rate, so they stay nil until a rule or a manual entry uses them.
   */
  const LEDGERS_AE = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_buildings', code: '1010', name: 'Buildings', group: 'non_current_assets' },
    { role: 'accdep_buildings', code: '1011', name: 'Accumulated depreciation — buildings', group: 'non_current_assets' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_vehicles', code: '1040', name: 'Motor vehicles', group: 'non_current_assets' },
    { role: 'accdep_vehicles', code: '1041', name: 'Accumulated depreciation — motor vehicles', group: 'non_current_assets' },
    { role: 'ppe_office', code: '1050', name: 'Office equipment', group: 'non_current_assets' },
    { role: 'accdep_office', code: '1051', name: 'Accumulated depreciation — office equipment', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade receivables)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade payables)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* DL Art. 2 and 3: tax on every Taxable Supply at 5% — Output VAT (Due Tax, RET Box 1 / 12); DL Art. 54: Recoverable Tax — Input VAT (RET Box 9 / 13) */
    { role: 'output_vat', code: '2200', name: 'Output VAT', group: 'tax_liabilities' },
    { role: 'input_vat', code: '2210', name: 'Input VAT', group: 'tax_liabilities' },
    /* DL Art. 48(1): the registrant accounts for Due Tax on an import of Concerned Goods or Services as a supply to himself — RET Box 3 (recovered in Box 10 on input_vat) */
    { role: 'rcm_vat', code: '2220', name: 'VAT due under reverse charge', group: 'tax_liabilities' },
    /* PRESENT, UNUSED until the Corporate Tax round: CTL Art. 3 (0% to AED 375,000, 9% above — Cabinet Decision 116 of 2022), Art. 48 (payable within 9 months of the Tax Period) */
    { role: 'corporate_tax_payable', code: '2230', name: 'Corporate tax payable', group: 'tax_liabilities' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital / Share capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales (standard-rated)', group: 'sales' },
    /* RET Box 4 (zero-rated supplies, DL Art. 45) — exports are head 1 of Art. 45, kept on their own ledger so they can be read apart */
    { role: 'sales_zero_rated', code: '4010', name: 'Zero-rated sales', group: 'sales' },
    { role: 'sales_export', code: '4020', name: 'Export sales (zero-rated)', group: 'sales' },
    /* RET Box 5 (exempt supplies, DL Art. 46) */
    { role: 'sales_exempt', code: '4030', name: 'Exempt sales', group: 'sales' },
    /* AA-F-01 (walk AA): a 0% sale whose kind (zero-rated / exempt) was never said waits here — in no VAT201 box until the owner answers (returns.unanswered_minor) */
    { role: 'sales_unanswered', code: '4040', name: 'Sales at 0%, kind not yet said', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'fx_gain_loss', code: '4260', name: 'Foreign exchange gain or loss', group: 'other_income' } /* v1.45.0 (FX1): IAS 21 ¶28/¶23 */,
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    /* RET Box 3 (the net value of supplies received under reverse charge) — nil until a shop posts the base of such a purchase here */
    { role: 'purchases_reverse_charge', code: '5010', name: 'Purchases under reverse charge (imports)', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    /* PRESENT, UNUSED: the Corporate Tax charge of the year (IAS 1 para 82(d) tax expense) — posted by a manual entry until the Corporate Tax round */
    { role: 'corporate_tax_expense', code: '6300', name: 'Corporate tax expense', group: 'operating_expenses', line: 'income_tax' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the drawer's "expense" chit carries one of these */
  const EXPENSE_CLASSES_AE = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'freight_inward', code: '5110', name: 'Freight inwards', group: 'cost_of_sales' },
    { role: 'packing', code: '5120', name: 'Packaging', group: 'cost_of_sales' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'end_of_service', code: '6025', name: 'End-of-service benefits', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'stationery', code: '6070', name: 'Printing and stationery', group: 'operating_expenses' },
    { role: 'fuel', code: '6080', name: 'Motor vehicle expenses', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'commission_paid', code: '6100', name: 'Commission paid', group: 'operating_expenses' },
    { role: 'advertising', code: '6110', name: 'Advertising', group: 'operating_expenses' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'staff_welfare', code: '6130', name: 'Staff welfare', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'licence_fees', code: '6160', name: 'Trade licence and government fees', group: 'operating_expenses' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];

  /** money that comes in and is not a sale — the `income` chit's classes. interest_received IS the ledger 4200. */
  const INCOME_CLASSES_AE = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'rent_received', code: '4220', name: 'Rent received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'scrap_sales', code: '4240', name: 'Scrap sales', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /**
   * ⭐ DEPRECIATION AS DATA — IFRS (IAS 16 Property, Plant and Equipment). The UAE has NO tax depreciation table in the research record: Corporate Tax takes
   * accounting income (CTL), and IAS 16 paras 50–62 make the useful life, the residual value and the method the ENTITY's own estimates. So the lives below are
   * POLICY DEFAULTS a shop edits, not law — `policy: true` on every row says so. Straight-line on cost less residual value (IAS 16 para 62), pro rata by days
   * from the date the asset is available for use (para 55). Nothing here cites a UAE statute because none was found; the VAT facts file carries no depreciation rule.
   */
  const ASSET_CLASSES_AE = [
    {
      class: 'buildings',
      cost_role: 'ppe_buildings',
      acc_role: 'accdep_buildings',
      life: 25,
      policy: true,
      cite: "IAS 16 paras 50–62: the useful life is the entity's estimate — a default, not law"
    },
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', life: 10, policy: true, cite: 'IAS 16 paras 50–62: a default, not law' },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 5, policy: true, cite: 'IAS 16 paras 50–62: a default, not law' },
    { class: 'vehicles', cost_role: 'ppe_vehicles', acc_role: 'accdep_vehicles', life: 5, policy: true, cite: 'IAS 16 paras 50–62: a default, not law' },
    { class: 'office', cost_role: 'ppe_office', acc_role: 'accdep_office', life: 5, policy: true, cite: 'IAS 16 paras 50–62: a default, not law' },
    { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', life: 3, policy: true, cite: 'IAS 16 paras 50–62: a default, not law' }
  ];
  /** every entity type follows IAS 16 straight-line (a company, a sole establishment, a partnership); the owner-capital bases are the sole establishment and the partnership */
  const ENTITY_BASES_AE = {
    company: { basis: 'ias16', methods: ['slm'], prorata: 'days' },
    sole_establishment: { basis: 'ias16', methods: ['slm'], prorata: 'days' },
    partnership: { basis: 'ias16', methods: ['slm'], prorata: 'days' }
  };

  /* ── the UAE tax pack (the VAT Decree-Law and its Executive Regulation): the object tax-packs.PACKS.AE is ── */
  const TAX_AE = Object.freeze({
    country: 'AE',
    scheme: 'VAT',

    /* l16-country (ACC-352, v1.98.0): what a shop's registration and tax-id screens read from the pack instead of a typed country: the schemes a registered shop can be on, the second ids beside the tax id, the licence rows only this country has,
       the tax-id schemes a party may carry (partyIds), whether its tax id is checked by the profile map, whether its return is read from the rail, and the vault tags whose length hint applies here. UAE: one VAT scheme (regular); no second id. */
    registrationForm: { partyIds: ['TRN', 'TIN', 'VAT'], schemes: ['regular'], idCheck: null, secondIds: [], extraIds: [], hintTags: [], railReturn: false },
    /* ⭐ TIMING (l16-aupack, 16 Nov 2026): WHEN the tax on a sale or a purchase is reported — the shop's own basis (`gst_basis`, one value per shop, read by tax-packs.openingCarry) decides what an open invoice or bill carried in at the start date does on payment. UNCONFIRMED: no primary page was read (ato.gov.au 403; see RULE-WATCH). */
    timing: Object.freeze({
      bases: Object.freeze(["accrual"]),
      opening: Object.freeze({"accrual":"already_reported"}),
      cite: "Federal Decree-Law 8 of 2017 Art. 25-26 (time of supply: earliest of supply, invoice or payment); no cash basis in the Decree-Law; FTA guidance not read",
      status: 'unconfirmed'
    }),    /* the border decides, never an Emirate: one head on a domestic supply; across the border nothing is charged — an export is zero-rated (DL Art. 45(1)) and the
       recipient accounts for an import (DL Art. 48(1)); a supply treated as made in another Implementing State carries no tax and is not labelled "Tax Invoice" (DL Art. 66) */
    supply: 'border',
    rates: Object.freeze([0, 5]),
    /* R6-01: an export is zero-rated only when the sale STATES it (tax.determine `isExport`), never on the buyer's address. The cite is the pack's own and UNREAD (the UAE hosts refuse automated fetches); a person confirms the wording. */
    export: Object.freeze({
      cite: "DL Art. 45(1) with ER Arts. 30-41 (zero-rated exports; the pack's own cite, text unread)",
      evidence: 'the export evidence the Executive Regulation asks for (proof the goods left the Implementing States), kept with the invoice (ER Arts. 30-41, unread: confirm with the FTA).',
      must_state: true /* the sale must STATE the export (R6-01) */,
      status: 'unread'
    }),
    standard_rate: 5 /* DL Art. 3: "a standard rate of 5% Tax shall be imposed on any supply or Import" */,
    /* ER Art. 61 "Fractions of Fils": tax calculated to a fraction of a fils may be rounded "to the nearest Fils on a mathematical rounding", PER SUPPLY (each line) — permitted,
       not required; RET §3.2: the return takes amounts to the nearest fils. The total is the sum of its fils-rounded lines; a declared rounding amount belongs only in the
       e-invoice's document-level field (EI-GL Appendix note 5). money.round is that half-up rounder. */
    invoice_round_to: 0.01,
    prices_include_tax: true /* v1.65.0: the shelf price convention — displayed prices include VAT (FTA) */,
    line_tax_rounding: 'half_up_to_fils',
    /* DL Art. 69: a supply in another currency is converted to AED "according to the exchange rate approved by the Central Bank of the State at the date of supply";
       ER Art. 59(1)(k): the rate of exchange applied is printed on the invoice */
    fx_source: 'UAE Central Bank rate at the date of supply (DL Art. 69); the rate applied is printed on the invoice (ER Art. 59(1)(k))',
    /**
     * ⭐ THE SUPPLY KINDS AS DATA. A line names its kind (`supply_kind`); tax.determine reads this table and puts the kind's rate on the line, saying WHY in the invoice's
     * notes and in `_cb.kinds` (`box` is the VAT201 box the supply is reported in — RET Boxes 1, 4, 5). `credit` is whether the input tax on what was bought to make the
     * supply is recoverable. A line that names no kind is standard-rated at its own rate. "Out of scope" is NOT a category the Decree-Law defines (AE0 §3: tax is imposed
     * on Taxable and Deemed Supplies and Imports, DL Art. 2; anything else is outside Art. 2) — so it is not a kind here; such a line is simply not billed with VAT.
     */
    supplyKinds: Object.freeze({
      standard: Object.freeze({
        id: 'standard',
        name: 'Standard-rated supply',
        short: 'Standard-rated',
        rate: 5,
        credit: true,
        box: '1',
        why: 'VAT at the standard rate of 5% (DL Art. 3).',
        cite: 'DL Art. 3'
      }),
      zero_rated: Object.freeze({
        id: 'zero_rated',
        name: 'Zero-rated supply',
        short: 'Zero-rated',
        rate: 0,
        credit: true,
        box: '4',
        why: 'Zero-rated: VAT at 0% on this line, and the input tax on what was bought to make it is still recoverable (DL Art. 45 — exports outside the Implementing States, international transport, the first supply of residential buildings within three years, education and basic healthcare, investment precious metals, crude oil and natural gas; conditions in ER Arts. 30–41).',
        cite: 'DL Art. 45 (as amended by DL 18 of 2022); ER Arts. 30–41; RET Box 4'
      }),
      exempt: Object.freeze({
        id: 'exempt',
        name: 'Exempt supply',
        short: 'Exempt',
        rate: 0,
        credit: false,
        box: '5',
        why: 'Exempt: no VAT on this line, and the input tax on what was bought to make it is not recoverable (DL Art. 46 — specified financial services, residential buildings not zero-rated, bare land, local passenger transport; ER Arts. 42–45).',
        cite: 'DL Art. 46; ER Arts. 42–45; RET Box 5'
      })
    }),
    /**
     * ⭐ TAX INVOICES — DL Art. 65(1): "A Registrant making a Taxable Supply shall issue an original Tax Invoice"; DL Art. 67: within 14 days of the date of supply.
     * ER Art. 59(5): a SIMPLIFIED tax invoice may be issued (not under reverse charge) where the recipient is not a Registrant, or is a Registrant and the
     * Consideration does not exceed AED 10,000; ER Art. 59(13)(1): a simplified invoice is issued on the date of supply. ER Art. 59(3): none is required for a
     * wholly zero-rated supply when sufficient records are kept. The particulars are in taxInvoice() below.
     */
    taxInvoice: Object.freeze({
      simplified_upto_minor: 1000000 /* AED 10,000 — ER Art. 59(5)(b) */,
      within_days: 14 /* DL Art. 67 */,
      summary_within_days_of_month_end: 14 /* ER Art. 59(13): a summary invoice within 14 days of the end of the calendar month */,
      cite: 'DL Art. 65(1), Art. 67; ER Art. 59(1) (full), 59(2) (simplified), 59(3), 59(5), 59(6), 59(13)'
    }),
    /** when a business must (or may) register — ER Art. 7(1): mandatory at AED 375,000; ER Art. 8(1): voluntary at AED 187,500 (supplies OR taxable expenses); DL Art. 13(2): a non-resident with no other person liable registers with no threshold */
    registration: Object.freeze({
      mandatory_minor: 37500000,
      voluntary_minor: 18750000,
      lookback_months: 12,
      lookahead_days: 30,
      apply_within_days: 30,
      non_resident_threshold: null,
      cite: 'ER Art. 7(1)(2), Art. 8(1); DL Art. 13(1)(2), Art. 17, Art. 19'
    }),
    /**
     * ⭐ REVERSE CHARGE AS DATA — the three categories the Decree-Law itself names (DL Art. 48). Further categories come by Cabinet decision under Art. 48(8); none was
     * fetched in AE0, so none is a row (a row is added only with its decision cited). tax.determine assesses these (AERC, batch 1129): the one head `vat`; the ledger `rcm_vat` and RET Boxes 3 / 10 read the result.
     * `abroad` says where the supplier must be: true = outside the State (an import), false = a Registrant in the State. `codes` is empty: the UAE has no HSN / SAC lookup for these.
     */
    rcm: Object.freeze({
      source: 'DL Art. 48(1)–(8); ER Arts. 48, 50',
      categories: Object.freeze([
        Object.freeze({
          id: 'import_goods',
          kind: 'goods',
          name: 'Import of Concerned Goods for the business (conditions in ER Art. 48(1); otherwise tax is paid at import under ER Art. 50)',
          codes: Object.freeze([]),
          rates: Object.freeze([Object.freeze({ rate: 5, itc: true })]),
          always: true,
          abroad: true,
          supplier: 'a supplier outside the State',
          recipient: 'a Taxable Person importing for his Business',
          cite: 'DL Art. 48(1); ER Art. 48(1), Art. 50'
        }),
        Object.freeze({
          id: 'import_services',
          kind: 'service',
          name: 'Import of Concerned Services for the business',
          codes: Object.freeze([]),
          rates: Object.freeze([Object.freeze({ rate: 5, itc: true })]),
          always: true,
          abroad: true,
          supplier: 'a supplier outside the State',
          recipient: 'a Taxable Person importing for his Business',
          cite: 'DL Art. 48(1)'
        }),
        Object.freeze({
          id: 'hydrocarbons_b2b',
          kind: 'goods',
          name: 'Crude or refined oil, natural gas or Pure Hydrocarbons supplied by a Registrant to a Registrant who will resell them or use them to produce or distribute energy (written declaration and TRN verification before the date of supply)',
          codes: Object.freeze([]),
          rates: Object.freeze([Object.freeze({ rate: 5, itc: true })]),
          always: true,
          abroad: false,
          supplier: 'a Registrant',
          recipient: 'a Registrant reselling or producing / distributing energy',
          cite: 'DL Art. 48(3)–(6)'
        })
      ])
    }),
    source:
      'Federal Decree-Law No. 8 of 2017 on VAT as amended to FDL 16 of 2024: Arts. 2–3 (5%), 45 (zero rate), 46 (exempt), 48 (reverse charge), 65–67 (tax invoices), 69 (AED), 70 (credit notes), 79 (TRN); Cabinet Decision No. 52 of 2017 (Executive Regulation) as amended to CD 100 of 2024: Arts. 7–8 (thresholds), 59–61 (invoices, credit notes, fils), 62–64 (tax periods, due date), 71–72 (records); as read 2026-10 (AE0)'
  });

  /**
   * ⭐ TRN — the Tax Registration Number: 15 digits; its first 10 digits are the TIN (EI-MF glossary rows 11–12: "A unique 10-digit identifier and the first 10 digits of the
   * 15-digit TRN"; the FTA's TRN-verification field takes exactly 15 characters). DL Art. 79: the TRN goes on every Tax Return, Tax Invoice, Tax Credit Note and tax document.
   * ⚠️ NO CHECK DIGIT IS PUBLISHED (AE0 §4, §14): this is a FORMAT check — 15 digits, spaces and dashes ignored — and nothing more; whether the number is registered is the
   * FTA's answer (TRN verification on tax.gov.ae), never this file's. The Peppol scheme of the seller's electronic identifier is the fixed value 0235 (EI-MF field 12).
   * trn.check(v) → { ok, trn (15 digits), tin (the first 10), why (null when ok) }; trn.valid(v) → boolean.
   */
  function trnCheck(v) {
    var s = String(v == null ? '' : v).replace(/[\s-]/g, '');
    if (!/^\d{15}$/.test(s)) return { ok: false, trn: null, tin: null, why: 'A TRN is 15 digits.' };
    /* AC-F-08 (walk AC 1129): fifteen zeros are a placeholder, never a registration - refused in words. A "starts with 100" rule is NOT enforced: no official source for it was
       confirmed (the AE0 §14 finding above stands), so the FTA's TRN verification stays the only judge of an invented number. */
    if (/^0+$/.test(s)) return { ok: false, trn: null, tin: null, why: 'A TRN is 15 digits and is not all zeros.' };
    return { ok: true, trn: s, tin: s.slice(0, 10), why: null };
  }
  const TRN = {
    valid: function (v) {
      return trnCheck(v).ok;
    },
    check: trnCheck,
    digits: 15,
    tin_digits: 10,
    check_digit: null,
    peppol_scheme: '0235',
    cite: 'EI-MF glossary rows 11–12 and field 12; DL Art. 79; no checksum found in an official source (AE0 §14)'
  };

  /* ER Art. 59(1) — the particulars of a FULL tax invoice, (a) to (l), as quoted in AE0 §6.2 */
  const FULL_INVOICE_FIELDS = [
    ['a', 'the words "Tax Invoice" clearly displayed on the invoice'],
    ['b', 'the name, address and Tax Registration Number of the Registrant making the supply'],
    ['c', 'the name, address and Tax Registration Number of the Recipient where he is a Registrant'],
    ['d', 'a sequential Tax Invoice number or a unique number which enables identification of the Tax Invoice and its order in any sequence of invoices'],
    ['e', 'the date of issuing the Tax Invoice'],
    ['f', 'the date of supply if different from the date the Tax Invoice was issued'],
    ['g', 'a description of the Goods or Services supplied'],
    ['h', 'for each Good or Service, the unit price, the quantity or volume supplied, the rate of Tax and the amount payable expressed in AED'],
    ['i', 'the amount of any discount offered'],
    ['j', 'the gross amount payable expressed in AED'],
    [
      'k',
      'the Tax amount charged expressed in AED, together with the rate of exchange applied where the currency is converted from a currency other than the UAE dirham'
    ],
    [
      'l',
      'where the Recipient is required to account for Tax: a statement that the Recipient is required to account for Tax, and a reference to the relevant provision of the Decree-Law (Art. 48)'
    ]
  ];
  /* ER Art. 59(2) — the particulars of a SIMPLIFIED tax invoice, (a) to (e), as quoted in AE0 §6.3 */
  const SIMPLIFIED_INVOICE_FIELDS = [
    ['a', 'the words "Tax Invoice" clearly displayed on the invoice'],
    ['b', 'the name, address and Tax Registration Number of the Registrant making the supply'],
    ['c', 'the date of issuing the Tax Invoice'],
    ['d', 'a description of the Goods or Services supplied'],
    ['e', 'the total Consideration and the Tax amount charged expressed in AED']
  ];
  /**
   * ⭐ taxInvoice(total_minor, { buyer_registered?, reverse_charge?, wholly_zero_rated?, implementing_state? }) → what a document for this supply must be, read from TAX_AE.taxInvoice:
   *   { required, kind: 'full' | 'simplified' | null, simplified_allowed, title, buyer_trn, within_days, issue, must: [the particulars, ER Art. 59(1) or 59(2)], cite, why? }
   *   kind              the LEAST a registrant must issue: 'simplified' when ER Art. 59(5) allows one (the recipient is not a Registrant, or is one and the Consideration
   *                     is at most AED 10,000 — never under reverse charge), else 'full'. A full invoice is always allowed; the FTA may require one (ER Art. 59(15)).
   *   required          false for a wholly zero-rated supply when sufficient records are kept (ER Art. 59(3)), and for a supply treated as made in another Implementing
   *                     State, whose document is not labelled "Tax Invoice" and carries no tax (DL Art. 66; ER Art. 59(12) — the recipient's registration number in that
   *                     State and a statement identifying the supply go on it instead).
   *   buyer_trn         the recipient's name, address and TRN must be on it (full invoice, recipient a Registrant — ER Art. 59(1)(c))
   *   within_days       14 from the date of supply (DL Art. 67); a simplified invoice is issued ON the date of supply (ER Art. 59(13)(1)), so 0
   * The language of the document is `language` below (TPL Art. 5): English is accepted; an Arabic translation may be demanded later.
   */
  function taxInvoice(totalMinor, opt) {
    var t = TAX_AE.taxInvoice,
      o = opt || {},
      m = Math.abs(Number(totalMinor) || 0);
    var registrant = !!o.buyer_registered,
      rcm = !!o.reverse_charge;
    var base = { title: 'Tax Invoice', cite: t.cite };
    if (o.implementing_state)
      return Object.assign(base, {
        required: false,
        kind: null,
        simplified_allowed: false,
        title: null,
        buyer_trn: false,
        within_days: null,
        issue: null,
        must: [],
        why: 'A supply treated as made in another Implementing State: the document is not labelled "Tax Invoice" and includes no Tax; it carries the recipient\'s tax registration number in that State and a statement identifying the supply as between a supplier in the State and a Recipient in an Implementing State (DL Art. 66; ER Art. 59(12)).'
      });
    if (o.wholly_zero_rated)
      return Object.assign(base, {
        required: false,
        kind: null,
        simplified_allowed: !rcm && (!registrant || m <= t.simplified_upto_minor),
        buyer_trn: false,
        within_days: t.within_days,
        issue: null,
        must: [],
        why: 'A wholly zero-rated supply needs no Tax Invoice when sufficient records of the supply are kept (ER Art. 59(3)); one may still be issued.'
      });
    var simplifiedAllowed = !rcm && (!registrant || m <= t.simplified_upto_minor);
    var kind = simplifiedAllowed ? 'simplified' : 'full';
    var must = (kind === 'full' ? FULL_INVOICE_FIELDS : SIMPLIFIED_INVOICE_FIELDS)
      .filter(function (item) {
        return kind !== 'full' || ((item[0] !== 'c' || registrant) && (item[0] !== 'l' || rcm));
      })
      .map(function (item) {
        return '(' + item[0] + ') ' + item[1];
      });
    var out = Object.assign(base, {
      required: true,
      kind: kind,
      simplified_allowed: simplifiedAllowed,
      buyer_trn: kind === 'full' && registrant,
      within_days: kind === 'simplified' ? 0 : t.within_days,
      issue: kind === 'simplified' ? 'on the date of supply (ER Art. 59(13)(1))' : 'within 14 days of the date of supply (DL Art. 67)',
      must: must
    });
    /* v1.73.0 (invoice reader): the sentence the paper carries when the recipient's TRN is missing — present only on a full invoice to a Registrant, so every other answer keeps its shape */
    if (out.buyer_trn) out.buyer_why = "A full Tax Invoice to a Registrant shows the recipient's name, address and TRN (ER Art. 59(1)(c)).";
    return out;
  }

  /**
   * ⭐ TAX CREDIT NOTES — DL Art. 70(1): issued "when a reduction of Output Tax occurs in relation to any supply"; the particulars are ER Art. 60(1) (as amended by CD 100 of 2024),
   * quoted in AE0 §7. ⚠️ THERE IS NO "TAX DEBIT NOTE" IN THE UAE LAW (no debit-note article in the DL or ER): an under-charge is corrected by a further tax invoice. The books'
   * own DN series (a purchase return to a supplier) is a voucher, never a tax document.
   */
  const CREDIT_NOTE = {
    title: 'Tax Credit Note',
    buyer_created_title: 'Tax Credit Note created by buyer',
    must: [
      '(a) the words "Tax Credit Note" clearly displayed',
      '(b) the name, address and Tax Registration Number of the Registrant making the supply',
      '(c) the name, address and Tax Registration Number of the Recipient where he is a Registrant',
      '(d) the date of issuing the Tax Credit Note',
      '(e) the value of the supply shown on the Tax Invoice, the correct amount of the value of the supply, the difference between those two amounts, and the Tax charged that relates to that difference in AED (a second note against the same invoice starts from the value as adjusted by the previous note)',
      '(f) a brief explanation of the circumstances giving rise to the issuing of the Tax Credit Note',
      '(g) information sufficient to identify the supply to which the Tax Credit Note relates'
    ],
    debit_note: null,
    cite: 'DL Art. 70(1), Art. 1; ER Art. 60(1), 60(3), 60(4); MD243 Art. 6(2) (the e-credit-note triggers)'
  };

  /**
   * ⭐ THE LANGUAGE RULE, exactly as the source says (AE0 §6.4): the VAT Decree-Law and its Executive Regulation contain no language clause for the invoice itself. TPL Art. 5:
   * tax returns, records and documents are submitted to the Authority in Arabic; the Authority may accept them in another language provided an Arabic translation is given if
   * requested; the person who translates bears the accuracy and the cost. TPL-ER Art. 5(1): "The Authority may accept data, information, records and any other documents
   * related to any Tax that are submitted to the Authority in English". So an English invoice is lawful; an Arabic translation may be demanded later, at the taxpayer's cost.
   */
  const LANGUAGE = {
    document: 'any',
    records_on_request: 'ar',
    english_accepted: true,
    translation_cost: 'taxpayer',
    cite: 'TPL Art. 5(1)–(3); TPL-ER Art. 5(1)–(2); TPL Art. 24(b) (failing to submit in Arabic when requested is a violation); EI-GL §5.1 (the e-invoicing framework supports Arabic and English)'
  };

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), standard when it names none, null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'standard')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX_AE.supplyKinds, k) ? TAX_AE.supplyKinds[k] : null;
  }

  /**
   * ⭐ TAX PERIODS AND THE RETURN — ER Art. 62(1): the standard Tax Period is three calendar months ending on the date the Authority determines; the FTA assigns it (a
   * monthly period for some, RET §2.1). RET §2.1 names the four staggers: 1 (tax year ending 31 Jan) Feb–Apr · May–Jul · Aug–Oct · Nov–Jan; 2 (ending Feb) Mar–May · Jun–Aug ·
   * Sep–Nov · Dec–Feb; 3 (ending 31 Mar) Apr–Jun · Jul–Sep · Oct–Dec · Jan–Mar; 4 (ending 31 Dec) monthly. ER Art. 64(1): the return is received by the Authority "no later
   * than the 28th day following the end of the Tax Period", and the payment by the same day (Art. 64(3)). RET §2.1: a nil return is still due.
   * periods({ stagger, year }) → the periods that START in that calendar year, each { period, label, start, end, due }; `stagger` is 1 · 2 · 3 · 4 (or 'monthly') — the
   * one the FTA assigned, read from the registration; it is never guessed. ⚠️ A due date on a weekend or a national holiday moves to the first business day after it
   * (RET §2.1) — that needs a calendar, which this pure file does not have; the date here is the statutory one (`due_rule` says so).
   */
  const STAGGERS_AE = {
    1: { first_month: 2, tax_year_end: 'January' },
    2: { first_month: 3, tax_year_end: 'February' },
    3: { first_month: 4, tax_year_end: 'March' },
    4: { first_month: 1, tax_year_end: 'December', monthly: true }
  };
  const MONTHS_ = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DUE_RULE =
    'the 28th day after the end of the Tax Period (ER Art. 64(1)); a weekend or national holiday moves it to the first business day after (RET §2.1) — a calendar decides that, not this file';
  function periods(o) {
    var x = o || {},
      y = parseInt(String(x.year || ''), 10),
      key = String(x.stagger == null ? '' : x.stagger).toLowerCase();
    if (key === 'monthly') key = '4';
    if (!(y > 0)) throw refuse_('VAT periods need the calendar year they start in (year: 2026).');
    var st = Object.prototype.hasOwnProperty.call(STAGGERS_AE, key) ? STAGGERS_AE[key] : null;
    if (!st)
      throw refuse_(
        'The FTA assigns the Tax Period (ER Art. 62): say which stagger — 1 (Feb–Apr …), 2 (Mar–May …), 3 (Apr–Jun …) or 4 (monthly) — as on the registration; it is never guessed.'
      );
    var out = [],
      span = st.monthly ? 1 : 3,
      count = st.monthly ? 12 : 4;
    for (var index = 0; index < count; index++) {
      var m0 = st.first_month + index * span,
        ys = y + Math.floor((m0 - 1) / 12),
        ms = ((m0 - 1) % 12) + 1;
      var m1 = m0 + span - 1,
        ye = y + Math.floor((m1 - 1) / 12),
        me = ((m1 - 1) % 12) + 1;
      var md = m1 + 1,
        yd = y + Math.floor((md - 1) / 12),
        mdd = ((md - 1) % 12) + 1;
      var id = st.monthly ? ys + '-' + pad2_(ms) : ys + '-' + pad2_(ms) + '/' + ye + '-' + pad2_(me);
      var label = st.monthly ? MONTHS_[ms - 1] + ' ' + ys : MONTHS_[ms - 1] + '–' + MONTHS_[me - 1] + ' ' + (ys === ye ? ys : ys + '/' + ye);
      out.push({
        period: id,
        label: label,
        stagger: Number(key),
        frequency: st.monthly ? 'monthly' : 'quarterly',
        start: ymd_(ys, ms, 1),
        end: ymd_(ye, me, lastDay_(ye, me)),
        due: ymd_(yd, mdd, 28),
        due_rule: DUE_RULE
      });
    }
    return out;
  }

  /**
   * ⭐ VAT201 — the return's boxes READ FROM THE POSTED LEDGERS of the period (RET §3 and RET-UM): nothing is recomputed from invoices.
   *   vat201({ period, emirate? }, rows) — `rows` are the period's ledger MOVEMENTS by role, as ledger.accumulate gives them: [{ role, dr_minor, cr_minor }] (a code with no
   *   role is a shop's own ledger and is not a box). Every amount in FILS (RET §3.2: "to the nearest fils"); each box has the form's three columns — amount (net of VAT),
   *   vat, adjustment (always 0 here: bad-debt relief, the six-month claw-back and the apportionment wash-up are the shop's manual figures, said in `adjustments`).
   *     1   Standard rated supplies — amount: sales + sales_returns net credit (credit notes reduce it, RET Box 1); vat: output_vat net credit. The form splits Box 1 BY EMIRATE
   *         (ER Art. 72(2): the Emirate of the fixed establishment most closely connected to the supply); the ledgers carry no Emirate, so the whole of Box 1 is answered for the ONE
   *         Emirate handed in (`emirate`, one of `emirates`) and `emirate_basis` says so. The sub-box letters 1a–1g are not in any official text (AE0 §14) and are not used.
   *     2   Tax Refunds provided to Tourists — pre-populated by the FTA (Planet Tax Free); not read (null).
   *     3   Supplies subject to the reverse charge provisions — amount: purchases_reverse_charge net debit; vat: rcm_vat net credit (DL Art. 48(1)).
   *     4   Zero-rated supplies — sales_zero_rated + sales_export net credit (amount only).   5  Exempt supplies — sales_exempt net credit (amount only).
   *     6   Goods imported into the UAE — auto-populated from customs declarations linked to the TRN; not read (null).   7  Adjustments to goods imported — manual; not read (null).
   *     8   Totals — the sum of what was read of Boxes 1–7.
   *     9   Standard rated expenses — amount: purchases, purchase_returns and every expense class, net debit; vat: input_vat net debit (the Recoverable VAT column: what was posted
   *         to Input VAT is what the shop judged recoverable — ⚠️ the amount is read VAT-EXCLUSIVE and counts only the entries that carried recoverable VAT (returns.taxedOnly: the host narrows
   *         the roles to them); `box9_basis` says so).
   *     10  Supplies subject to the reverse charge provisions (recovery) — ⚠️ the ledgers hold ALL recoverable input VAT in one account (Input VAT), so the reverse-charge recovery
   *         is read as the VAT Box 3 charged (rcm_vat), up to what Input VAT holds, and taken out of Box 9 (`box10_basis`); Box 13 is the same either way.
   *     11  Totals — Box 9 + Box 10.   12  Total value of due tax — the VAT column of Box 8.   13  Total value of recoverable tax — the VAT column of Box 11.
   *     14  Payable tax for the period — Box 12 − Box 13 (positive: pay by the due date; negative: `refund_minor`, refundable on request — Box 15, Form VAT311 — or carried forward).
   *     15  Whether a refund is requested — the shop's choice, not read.   Profit Margin Scheme flag — not read (the scheme is out of scope).
   */
  /* l16-accfix ACC-new-1: the ledger roles Box 9 reads (Standard rated expenses) — one list, read by vat201 and named in returns.taxedOnly */
  const BOX9_ROLES = ['purchases', 'purchase_returns'].concat(
    EXPENSE_CLASSES_AE.map(function (e) {
      return e.role;
    })
  );
  const BOX_LABELS = {
    1: 'Standard rated supplies',
    2: 'Tax Refunds provided to Tourists under the Tax Refunds for Tourists Scheme',
    3: 'Supplies subject to the reverse charge provisions',
    4: 'Zero-rated supplies',
    5: 'Exempt supplies',
    6: 'Goods imported into the UAE',
    7: 'Adjustments to goods imported into the UAE',
    8: 'Totals',
    9: 'Standard rated expenses',
    10: 'Supplies subject to the reverse charge provisions',
    11: 'Totals',
    12: 'Total value of due tax for the period',
    13: 'Total value of recoverable tax for the period',
    14: 'Payable tax for the period',
    15: 'Do you wish to request a refund for the above amount of excess recoverable tax'
  };
  const EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];
  /** Box 8, total value of due tax: the amounts of Boxes 1, 3, 4 and 5, the VAT of Boxes 1 and 3 only (4 and 5 carry no VAT) */
  function outputTotalBox_(box, b1, b3, b4, b5) {
    return box(
      8,
      b1.amount_minor + b3.amount_minor + b4.amount_minor + b5.amount_minor,
      b1.vat_minor + b3.vat_minor,
      null,
      b1.roles.amount.concat(b3.roles.amount, b4.roles.amount, b5.roles.amount),
      b1.roles.vat.concat(b3.roles.vat)
    );
  }
  function vat201(o, rows) {
    var x = o || {},
      byRole = Object.create(null);
    if (!x.period) throw refuse_("A VAT return needs its period ('2026-02/2026-04' or '2026-01', as returns.periods names them).");
    var emirate = x.emirate == null ? null : String(x.emirate);
    if (emirate !== null && EMIRATES.indexOf(emirate) < 0)
      throw refuse_('The Emirate of the fixed establishment is one of ' + EMIRATES.join(', ') + ' — not "' + emirate.slice(0, 30) + '".');
    (rows || []).forEach(function (item) {
      if (!item || !item.role) return;
      var a = byRole[item.role] || (byRole[item.role] = { dr: 0, cr: 0 });
      a.dr += int_(item.dr_minor, item.role);
      a.cr += int_(item.cr_minor, item.role);
    });
    var cr = function (role) {
        var a = byRole[role];
        return a ? a.cr - a.dr : 0;
      },
      dr = function (role) {
        var a = byRole[role];
        return a ? a.dr - a.cr : 0;
      };
    var sum = function (roles, f) {
      return roles.reduce(function (total, item) {
        return total + f(item);
      }, 0);
    };
    /* v1.39.0 (BAS1): every read box carries the ledger ROLES behind its two columns (`roles.amount`, `roles.vat`), so a screen can open what a figure counts */
    var expenseRoles = BOX9_ROLES;
    var box = function (n, amount, vat, extra, rolesA, rolesV) {
      return Object.assign(
        {
          box: n,
          label: BOX_LABELS[n],
          amount_minor: amount,
          vat_minor: vat,
          adjustment_minor: 0,
          roles: { amount: (rolesA || []).slice(), vat: (rolesV || []).slice() }
        },
        extra || {}
      );
    };
    var b1 = box(1, sum(['sales', 'sales_returns'], cr), cr('output_vat'), { emirate: emirate }, ['sales', 'sales_returns'], ['output_vat']);
    var b3 = box(3, dr('purchases_reverse_charge'), cr('rcm_vat'), null, ['purchases_reverse_charge'], ['rcm_vat']);
    var b4 = box(4, sum(['sales_zero_rated', 'sales_export'], cr), 0, null, ['sales_zero_rated', 'sales_export'], []),
      b5 = box(5, cr('sales_exempt'), 0, null, ['sales_exempt'], []);
    var unanswered = cr('sales_unanswered');
    /* AA-F-03 (walk AA): the reverse-charge recovery is Box 10, not Box 9 (RET: Box 10 = "supplies subject to the reverse charge provisions" in the recoverable column, the mirror of Box 3). The ledgers hold it in Input VAT, so it is read as what Box 3 charged (rcm_vat), up to what Input VAT holds; Box 9 keeps the rest. */
    var rcmRecovered = Math.max(0, Math.min(b3.vat_minor, dr('input_vat')));
    var b9 = box(9, sum(expenseRoles, dr), dr('input_vat') - rcmRecovered, null, expenseRoles, ['input_vat']);
    var b10 = box(10, rcmRecovered > 0 ? b3.amount_minor : 0, rcmRecovered, null, rcmRecovered > 0 ? ['purchases_reverse_charge'] : [], rcmRecovered > 0 ? ['input_vat'] : []);
    var b8 = outputTotalBox_(box, b1, b3, b4, b5);
    var b11 = box(11, b9.amount_minor + b10.amount_minor, b9.vat_minor + b10.vat_minor, null, b9.roles.amount.concat(b10.roles.amount), b9.roles.vat);
    var due = b8.vat_minor,
      rec = b11.vat_minor,
      net = due - rec;
    var boxes = {};
    [
      b1,
      box(2, null, null, { note: 'pre-populated by the FTA from the Tax Refunds for Tourists Scheme; not read from the ledgers' }),
      b3,
      b4,
      b5,
      box(6, null, null, { note: 'auto-populated by the FTA from customs declarations linked to the TRN; not read from the ledgers' }),
      box(7, null, null, { note: 'a manual correction of Box 6; not read from the ledgers' }),
      b8,
      b9,
      b10,
      b11,
      { box: 12, label: BOX_LABELS[12], vat_minor: due, roles: { amount: [], vat: b8.roles.vat.slice() } },
      { box: 13, label: BOX_LABELS[13], vat_minor: rec, roles: { amount: [], vat: b11.roles.vat.slice() } },
      { box: 14, label: BOX_LABELS[14], vat_minor: net, roles: { amount: [], vat: b8.roles.vat.concat(b11.roles.vat) } },
      {
        box: 15,
        label: BOX_LABELS[15],
        answer: null,
        note: "the shop's choice: a refund by Form VAT311, or carried forward; not read from the ledgers",
        roles: { amount: [], vat: [] }
      }
    ].forEach(function (item) {
      boxes[item.box] = item;
    });
    return {
      form: 'VAT201',
      period: x.period,
      emirate: emirate,
      boxes: boxes,
      payable_minor: Math.max(0, net),
      refund_minor: Math.max(0, -net),
      unanswered_minor: unanswered,
      emirate_basis:
        'the whole of Box 1 is reported under ' +
        (emirate || 'the Emirate of the fixed establishment (none was handed in)') +
        ' — the ledgers carry no Emirate (ER Art. 72(2))',
      box9_basis:
        'VAT-exclusive, and counting only the purchases and expenses that carried recoverable VAT (a bill with no VAT on it, a bank fee, a zero-rated or exempt purchase is not in Box 9); the VAT column is what was posted to Input VAT',
      box10_basis:
        'the reverse-charge recovery is read as the VAT Box 3 charged (rcm_vat), up to what Input VAT holds: it is shown in Box 10 and taken out of Box 9; Box 13 is the same either way',
      adjustments:
        "the adjustment column is 0: bad-debt relief, the unpaid-supplier claw-back and the input-tax apportionment wash-up are the shop's own figures",
      cite: 'RET (FTA VAT Returns guide, Aug 2021) §3.2 and Boxes 1–15; RET-UM (EmaraTax VAT201 user manual, Oct 2022); ER Art. 64(5), Art. 72'
    };
  }
  /**
   * ⭐ returns.build(pack, period, movements, opts) → the VAT201 in the ONE screen shape gst-returns.returnFor promises (R2, v1.52.0: moved verbatim from
   * gst-returns.fromVat201_ so the returns engine knows no country). opts.emirate: one of returns.emirates; null = said so in the notes.
   */
  function buildReturn(pack, period, movements, o) {
    var v = vat201({ period: period, emirate: o.emirate == null || o.emirate === '' ? null : o.emirate }, movements),
      R = pack.returns,
      boxes = [];
    Object.keys(v.boxes)
      .map(Number)
      .sort(function (first, second) {
        return first - second;
      })
      .forEach(function (item) {
        var x = v.boxes[item],
          roles = x.roles
            ? x.roles.amount.concat(
                x.roles.vat.filter(function (entry) {
                  return x.roles.amount.indexOf(entry) < 0;
                })
              )
            : [];
        boxes.push(
          KIT.returnRow(
            item,
            x.label,
            x.amount_minor == null ? null : x.amount_minor,
            x.vat_minor == null ? null : x.vat_minor,
            roles,
            x.note || (item === 1 && x.emirate ? 'Emirate: ' + x.emirate : null)
          )
        );
      });
    return {
      ok: true,
      pack: pack.id,
      form: R.id,
      name: R.name,
      short: R.short,
      authority: R.authority,
      portal: R.portal,
      period: v.period,
      currency: pack.currency,
      columns: ['amount', 'tax'],
      boxes: boxes,
      payable_minor: v.payable_minor,
      refund_minor: v.refund_minor,
      net_minor: v.boxes[14].vat_minor,
      notes: [v.emirate_basis, v.box9_basis, v.box10_basis, v.adjustments, v.unanswered_minor > 0 ? 'AED ' + (v.unanswered_minor / 100).toFixed(2) + ' of sales at 0% have no VAT kind yet. They are in no box: say zero-rated (Box 4) or exempt (Box 5) for each item, then they count.' : null].filter(Boolean),
      cite: v.cite,
      detail: v
    };
  }
  function int_(v, where) {
    return KIT.int(v, where, 'fils');
  }

  /** voucher series — the same standard prefixes as reg-in and reg-au (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry of any kind. ER Art. 59(1)(d): a sequential or unique invoice number. */
  const VOUCHER_SERIES_AE = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES_AE = 'MJ';

  /**
   * ⭐ accountExtras(row, group, pack) → the fields of a chart account that are the UAE's own: the group's name, the statement line the ledger lands on (the row's, else its
   * group's) with that line's label and statement ('bs' | 'pl'). The field is `line` — IFRS wording, no Schedule III.
   */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS (b2): ONE — `vat`. Output tax lands on Output VAT, input tax on Input VAT, and the tax a registrant accounts for on a supply to himself (DL Art. 48(1)) on `rcm_vat`. */
  const TAX_HEADS = ['vat'];
  const TAX_LEDGERS = { vat: { output: 'output_vat', input: 'input_vat', rcm: 'rcm_vat' } };

  /**
   * ⭐ setOff({ output, input }, minor) → { utilised, payable, carried, excess } — ONE head: Recoverable Tax (Input VAT, Box 13) against Due Tax (Output VAT, Box 12). What is left
   * of the due tax is payable by the due date (Box 14 positive); what is left of the recoverable tax is an EXCESS the shop may have refunded on request (Box 15, Form VAT311) or
   * carried forward — returned as `carried` so the core's shape holds, and named `excess` beside it; the engine never chooses between the two. Reverse-charge Due Tax (rcm_vat)
   * is part of Box 12 and is netted the same way on the form: hand it in WITHIN `output.vat` (the core's cash-only `rcm` option is India's s.49(4), not the UAE's).
   * Amounts in MINOR units, read by `minor` (the core's one reader).
   */
  function setOff(o, minor) {
    return KIT.singleHeadSetOff(o, minor, {
      head: 'vat',
      leftover: 'excess',
      negative: 'A VAT balance is never negative here — pass the credit balance of Output VAT and the debit balance of Input VAT.'
    });
  }
  /** no stored event was ever posted under another name here: the neutral rules are the only names (a new pack carries no legacy aliases) */
  const EVENT_ALIASES = {};
  /** the sentences a refusal says when it has to name this country's own terms */
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: no Input VAT (recoverable tax, Box 13) meets Output VAT (due tax, Box 12) this period.',
    payHeadUnknown: 'A VAT payment is one head — vat.',
    rcmHeadUnknown: 'Reverse-charge VAT is one head — vat.',
    paymentEmpty: 'A VAT payment needs the vat head with an amount.',
    rcmNotBuilt: {},
    /* v1.48.0 (W2-BOOKS): the words a VAT payment is recorded under — the EmaraTax payment reference (a GIBAN transfer or the portal's receipt; RET-UM §Payments)
     and the narration the entry carries. ONE word per country: the platform never says "challan" to an Emirati shop. */
    paymentRef: {
      label: 'Payment reference',
      ask: 'Which payment? Give the EmaraTax payment reference (the GIBAN transfer reference).',
      hint: 'The EmaraTax payment reference',
      narration: 'VAT payment'
    },
    setOffNarration: 'VAT set-off'
  };

  /**
   * ⭐ depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — IAS 16 straight-line. `rows` are the assets of the class ({ id, c (the class row), cost,
   * wdv (opening carrying amount; null for one bought this year), days (held this year), added, proceeds }), amounts in MINOR units; ctx { method, diy (days in the year) }.
   *   straight-line (IAS 16 para 62): (cost − residual value) × days held ÷ days in the year × 100 ÷ useful life; residual value is the asset's own (`residual`, default 0).
   * The charge never takes the carrying amount below the residual value. Only 'slm' is offered (the core's 'prime_cost' word is read as the same): a diminishing-balance rate
   * would be an estimate this file has no source for. ⚠️ Disposal (gain or loss against the carrying amount, IAS 16 para 68) is a separate event — `proceeds` are not read here.
   * Each asset is rounded once; the class total is their sum (the core adds any drift to the first asset).
   */
  function depreciationCompute(list, base, ctx) {
    var c = list[0].c,
      diy = ctx.diy,
      m = String(ctx.method || 'slm');
    if (m === 'prime_cost' || m === 'straight_line') m = 'slm';
    if (m !== 'slm') throw refuse_('IAS 16 depreciation here is straight-line (slm) — a diminishing-balance rate is an estimate this pack has no source for.');
    var rate =
      Math.round(10000 / c.life) / 100; /* the percentage a screen prints; the charge divides by the life itself, so a 3-year life is a third, not 33.33% */
    var per = list.map(function (item) {
      if (item.cost === null && item.wdv === null) throw refuse_('IAS 16 depreciation needs the cost or the opening carrying amount of asset ' + item.id + '.');
      var open = item.wdv !== null && item.wdv !== undefined ? item.wdv : item.cost,
        residual = Math.max(0, Number(item.residual) || 0);
      var cost = item.cost !== null && item.cost !== undefined ? item.cost : open;
      var ch = ((cost - residual) * item.days) / diy / c.life;
      ch = Math.min(ch, Math.max(0, open - residual));
      return Math.round(Number(ch.toPrecision(15)));
    });
    return {
      total: per.reduce(function (total, item) {
        return total + item;
      }, 0),
      rate: rate,
      per: per
    };
  }

  /**
   * ⭐ THE STATEMENTS' FORM (b5) — IAS 1 wording, as the ledger presents them. `lines` is the statement table above; `lineOf / labelOf / placed` read and set the statement-line
   * fields of a ledger record (`line`, `line_label`); `taxNetting` nets Input VAT against Output VAT (one head) — a net debit is VAT recoverable from the FTA (an other current
   * asset), a net credit stays under the tax-liabilities line; `rcm_vat` and `corporate_tax_payable` stay their own liabilities; `profitLine` takes the year's profit to date;
   * `ownerCapitalBases` are the entity bases whose capital is one account; `ageing` is the common 30 / 60 / 90-day practice in MONTHS (IFRS 7 para 37 asks for an age analysis
   * and prescribes no buckets — there is no statutory table).
   */
  const AGE_AE = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  /** the current / non-current `term` of a statement line (a ledger or a group may carry its own, which wins): IAS 1 (Presentation of Financial Statements, in force until IFRS 18 applies, periods from 1 Jan 2027) para 60 asks for the split, para 66 names the current assets and para 69 the current liabilities. A line whose answer turns on the settlement date (borrowings, provisions, investments) carries NO term — shown unclassified, never guessed. */
  const TERM_CITE_AE = 'IAS 1 paras 60, 66 and 69 (current / non-current)';
  const PRESENTATION = {
    lines: LINES_AE,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES_AE[key] ? LINES_AE[key].label : null });
    },
    taxNetting: [
      {
        output: 'output_vat',
        input: 'input_vat',
        creditRole: 'vat_recoverable',
        payableRole: 'vat_payable',
        creditName: 'VAT recoverable from the FTA',
        payableName: 'VAT payable to the FTA'
      }
    ],
    creditLine: 'other_current_assets',
    payableLine: 'tax_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_establishment', 'partnership'],
    ageing: { receivable: AGE_AE, payable: AGE_AE },
    termCite: TERM_CITE_AE,
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the payment modes a UAE shop is offered, in order — every id is a key of CHART.paymentModes (tests/country-payments.test.js); a country-neutral screen reads them from the pack */
  const PAYMENTS = Object.freeze([
    Object.freeze({ id: 'cash', label: 'Cash' }),
    Object.freeze({ id: 'card', label: 'Card' }),
    Object.freeze({ id: 'bank', label: 'Bank' }),
    Object.freeze({ id: 'transfer', label: 'Bank transfer' })
  ]);
  /** the groups the core reads by KIND, and how a payment mode lands: the REAL account money comes into (a bank transfer and a cheque reach the bank; a card is a card settlement; no UPI here) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card' },
    kinds: {
      tax: 'tax_liabilities',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };

  /** the words a refusal quotes (b6): IAS 2 Inventories — cost formulas (FIFO / weighted average, para 25); measured at the lower of cost and net realisable value (para 9) */
  const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
  /** the ledger an accrued expense is owed on: wages, salaries, end-of-service benefits and staff welfare (employee benefits) are wages payable; the rest are accrued expenses */
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* ⭐ BANK STATEMENTS (b7) — the amount prefixes and the whole words a narration uses. No bank's header cells are recorded yet (a preset is added once checked against a real file). */
  const BANK = {
    amountPrefixes: ['aed', 'dhs', 'dh', 'د.إ'],
    minorUnit: 'fils',
    presets: {},
    keywords: {
      default: {
        charges: ['CHARGES', 'FEE', 'FEES', 'BANK CHARGES', 'SERVICE CHARGE', 'VAT ON CHARGES'],
        interest: ['INTEREST', 'CREDIT INTEREST', 'PROFIT PAID'],
        atm: ['ATM', 'CASH WITHDRAWAL', 'WITHDRAWAL'],
        cash_deposit: ['CASH DEPOSIT', 'CDM DEPOSIT', 'CASH DEP'],
        cheque_return: ['RETURNED CHEQUE', 'CHEQUE RETURN', 'RETURNED', 'REVERSAL'],
        transfer: ['TRANSFER', 'FTS', 'UAEFTS', 'IPP', 'AANI', 'SWIFT', 'DIRECT DEBIT', 'DIRECT CREDIT']
      }
    }
  };

  /**
   * ⭐ THE FISCAL YEAR: the calendar year, written '2026' — the DEFAULT. The VAT law sets no accounting year (the Tax Period is the FTA's, ER Art. 62); Corporate Tax runs on the
   * entity's own financial year (CTL: "financial years beginning on or after 1 June 2023"). A shop whose year starts elsewhere says so once in its own books setting
   * (`fy_start_month`, read by accounts-packs.yearOf_ and resolve(ctx.pack)); the REGISTERED pack carries only fiscalYear (regulation.js refuses a contradicting fy_start_month).
   */
  const FISCAL_YEAR = { startMonth: 1, label: 'single' };

  /** records — TPL-ER Art. 3(1): five years after the Tax Period (a Taxable Person); ER Art. 71(2): real-estate VAT records 15 years; TPL-ER Art. 3(2)(3): the extensions */
  const RECORDS = {
    years: { standard: 5, real_estate_vat: 15, real_estate_tpl: 7, dispute_extra: 4, audit_extra: 4, voluntary_disclosure_extra: 1 },
    emirate_evidence:
      'records must prove the Emirate of the fixed establishment related to each supply (ER Art. 72(2)); an e-commerce supplier above AED 100,000,000 a year proves the Emirate where the supply is received (ER Art. 72(3)–(6))',
    einvoices: 'stored within the State for the Tax Procedures Law timeline (MD243 Art. 11)',
    cite: 'DL Art. 78(1); ER Art. 71(1)(2), Art. 72; TPL-ER Art. 3(1)–(3); MD243 Art. 11'
  };

  /** the Tax Period and the return, as data (ER Arts. 62, 64; RET §2.1) — the mechanism is returns.periods above */
  const TAX_PERIOD = {
    standard_months: 3,
    assigned_by: 'FTA',
    staggers: STAGGERS_AE,
    due_day: 28,
    next_business_day: true,
    nil_return: true,
    due_rule: DUE_RULE,
    cite: 'ER Art. 62(1)–(3), Art. 64(1)(3)(5); DL Art. 71; RET §2.1'
  };

  /**
   * ⭐ THE PACK — the regulation contract (regulation.js) in one object. The chart rows keep their top-level names (groups · ledgers · expense_classes · income_classes) because
   * chart.js reads them there; `sch3` is the contract's NAME for the statement-line table — its content here is IAS 1's.
   */
  /** v1.45.0 (FX1) — FOREIGN CURRENCY: which rate the tax value of a foreign-currency supply uses (data; the rate itself is evidence the owner enters or imports) */
  const FX_AE = {
    standard: 'IAS 21: a foreign-currency transaction at the spot rate of its date; monetary items at the closing rate; differences to profit or loss',
    tax_rate_source: 'official',
    tax_rate_rule: 'VAT Decree-Law Art. 69: the UAE Central Bank rate at the date of supply; the rate applied is printed on the invoice (ER Art. 59(1)(k))',
    official_name: 'CBUAE exchange rate'
  };

  /**
   * ⭐ EXPORT RULES (ACC-262, v1.90.0) — what the UAE's book pack says that is the UAE's, in the shape bookpack's exportOf_ reads (reg-au.js EXPORT is the model): the code book's columns,
   * the tax lines of a SAF-T-shaped file (Output VAT and the reverse-charge Due Tax are output tax, Input VAT is input tax; ONE head, so the rate is the percentage as given, never halved)
   * and the TRN as the registration type (FTA Tax Registration Number). No tallyXml: a UAE practice does not import Tally XML. The UAE has no SAF-T mandate (the FTA Audit File, FAF, is its own
   * shape, not built here), so the OECD shape is a completeness list, as for India and Australia.
   */
  const VAT_TAX_LINE_ROLES = { output_vat: 'output', rcm_vat: 'output', input_vat: 'input' };
  const EXPORT = {
    codeBookColumns: ['code', 'role', 'name', 'group', 'group_name', 'nature', 'statement', 'line', 'line_label', 'saft_category', 'saft_code'],
    codeBookRow: function (a) {
      return {
        code: a.code,
        role: a.role || '',
        name: a.name,
        group: a.group,
        group_name: a.group_name,
        nature: a.nature,
        statement: a.statement,
        line: a.line,
        line_label: a.line_label,
        saft_category: String(a.nature || '').toUpperCase(),
        saft_code: a.line || a.group
      };
    },
    groupName: function (row) {
      return row.group_name;
    } /* the group name trial_balance.csv prints beside a code */,
    taxScheme: 'TRN',
    taxTable: { TaxType: 'VAT', Description: 'Value Added Tax' },
    taxLine: function (a) {
      return VAT_TAX_LINE_ROLES[a.role] ? { dir: VAT_TAX_LINE_ROLES[a.role], code: 'VAT' } : null;
    },
    taxPercentage: function (t, rate) {
      var n = Number(rate);
      return rate == null || rate === '' || !Number.isFinite(n) ? null : String(n);
    },
    taxCodeDescription: function (a) {
      return a.role === 'input_vat' ? 'VAT on purchases' : a.role === 'rcm_vat' ? 'VAT due on reverse charge' : 'VAT on sales';
    }
  };

  const PACK_1_0 = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    slip: Object.freeze({
      'langs': ['ar', 'en'],
      'titles': {
        'tax': { 'ar': 'فاتورة ضريبية', 'en': 'Tax Invoice' },
        'simplified': { 'ar': 'فاتورة ضريبية مبسطة', 'en': 'Simplified Tax Invoice' },
        'credit_note': { 'ar': 'إشعار دائن ضريبي', 'en': 'Tax Credit Note' },
        'held': { 'en': 'Bill — not a tax invoice' },
        'plain': { 'ar': 'إيصال', 'en': 'Receipt' }
      },
      'cite': 'credit_note: ER Art. 60 and Ministerial Decision 7 of 2019 (title in Arabic "الفواتير الضريبية والإشعارات الدائنة الضريبية", tax.gov.ae/DataFolder/Files/Legislation/Invoices_Credit%20Notes%207%20of%202019%20-%20General.pdf) — Arabic term native reader to confirm; ER Art. 59: "Tax Invoice"; Arabic text ⚠ not yet read by a native reader; `held` (v1.73.0) in English until a native reader adds the Arabic'
    }),
    id: 'AE',
    version: '1.0.0',
    name: 'United Arab Emirates · VAT',
    verified: false,
    country: 'AE',
    basis: 'IAS 1 statement lines · IAS 16 straight-line (entity policy) · FTA VAT201 boxes',
    currency: 'AED',
    sch3: LINES_AE,
    groups: GROUPS_AE,
    ledgers: LEDGERS_AE,
    expense_classes: EXPENSE_CLASSES_AE,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES_AE,
    asset_classes: ASSET_CLASSES_AE,
    entity_bases: ENTITY_BASES_AE,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    export: EXPORT /* ACC-262 (v1.90.0): the book pack builds for the UAE instead of answering 422 */,
    payments: PAYMENTS /* v1.90.0: the tenders a shop here is offered, ids of chart.paymentModes (no UPI) */,
    depreciation: { assetClasses: ASSET_CLASSES_AE, entityBases: ENTITY_BASES_AE, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    rcmSettlement:
      'netted' /* v1.48.1: reverse-charge Due Tax (Box 3) is part of Box 12 and nets against Recoverable Tax on the form (RET §3.2) — not India's cash-only rule */,
    voucherSeries: VOUCHER_SERIES_AE,
    manualSeries: MANUAL_SERIES_AE,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX_AE,
    fx: FX_AE,
    /* v1.42.0 (CS2): the country's own locale (the row CBLocale.REGIONS.AE carried — an Arabic-region format; direction follows the LANGUAGE, locale.dir) and its one IANA zone */
    locale: { format: 'ar-AE', langs: ['ar', 'en', 'hi', 'ur', 'ml'], cur: ['AED'] },
    timeZones: ['Asia/Dubai'],
    /* the UAE's own rule functions and data (none is called by the core; the api / web read them by name) */
    trn: TRN,
    taxInvoice: taxInvoice,
    creditNote: CREDIT_NOTE,
    supplyKindOf: supplyKindOf,
    language: LANGUAGE,
    /* v1.39.0 (BAS1): the return's own words — `short` is what a screen calls it, `authority` / `portal` where the shop files it (ChitBridge prepares, it does not file) */
    returns: {
      id: 'VAT201',
      name: 'VAT return (Form VAT201)',
      short: 'VAT return',
      authority: 'FTA',
      portal: 'EmaraTax',
      frequencies: ['quarterly', 'monthly'],
      staggers: STAGGERS_AE,
      labels: BOX_LABELS,
      emirates: EMIRATES,
      periods: periods,
      vat201: vat201,
      build: buildReturn,
      /* l16-accfix ACC-new-1: a box whose AMOUNT counts only postings (entries) that also carry a line on the tax role: the host narrows these roles to those entries before handing the movements over; a pack without this reads whole accounts as before */
      taxedOnly: [{ box: '9', tax_role: 'input_vat', roles: BOX9_ROLES }],
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no VAT kind',
        role: 'sales_unanswered', /* AA-F-01 (1129): the sale waits on its own ledger (4040), so the books are asked there for what has no kind; the host's note and the to-do read this role */
        kinds: ['standard', 'zero_rated', 'exempt'],
        boxes: ['4', '5'],
        ask: 'Is this sale standard-rated, zero-rated or exempt?',
        why: 'A sale at 0% that names no kind waits on its own ledger (4040), so VAT201 Box 1 does not count it as standard-rated and boxes 4 and 5 do not count it until the kind is said. We never assume zero-rated: it is a list in the law, not a default.',
        cite: 'Federal Decree-Law 8 of 2017 on VAT (zero-rated and exempt supplies); tax.gov.ae'
      })
    },
    thresholds: {
      registration: TAX_AE.registration,
      simplified_invoice_upto_minor: TAX_AE.taxInvoice.simplified_upto_minor,
      einvoice_phase1_revenue_minor: 5000000000,
      corporate_tax_zero_band_minor: 37500000,
      small_business_relief_revenue_minor: 300000000,
      cite: 'ER Arts. 7–8 (registration); ER Art. 59(5) (AED 10,000); MD244 Art. 5(1) (AED 50,000,000); CD116 (AED 375,000); MD73 (AED 3,000,000)'
    },
    taxPeriod: TAX_PERIOD,
    records: RECORDS,
    retentionYears: 5 /* TPL-ER Art. 3(1)(a): five years following the Tax Period — the VAT-only figure; the corporate-tax figure is the dated `retention` row below */,
    /* ⭐ W-AE-11 (dated pack data, Athi 11 Nov 2026): RECORD RETENTION BY TAX, DATED. A person keeps the LONGEST period of the taxes they are in: 5 years for VAT only, 7 for a corporate-tax
       payer (and an Exempt Person under the Corporate Tax Law). `kind` names the tax, `label` is the word a screen prints; the reader is tax-packs.retentionYearsFor(pack, kinds, date).
       `retentionYears` above stays the VAT-only floor, so nothing that read it moves. The 7-year row was read on tax.gov.ae (FTA news of 28 Aug 2025: at least 7 years following the end of
       the Tax Period, under the Tax Procedures Law and the Corporate Tax Law); the article number the audit named (Art. 56) was NOT read and is not cited. Both rows are 'unconfirmed' until the law itself (the Corporate Tax Law
       record-keeping article) is read, not a news page; the VAT row is the pack's own earlier cite, not re-read. */
    retention: Object.freeze([
      Object.freeze({
        kind: 'vat',
        label: 'VAT',
        years: 5,
        from: '2018-01-01',
        to: null,
        cite: 'TPL-ER Art. 3(1)(a): five years following the Tax Period (the earlier cite of this pack, not re-read on a primary page this round)',
        source: Object.freeze({ title: 'the earlier cite of this pack (TPL-ER Art. 3(1)(a))', url: null, notification: null, date: null, primary: false }),
        status: 'unconfirmed'
      }),
      Object.freeze({
        kind: 'corporate_tax',
        label: 'corporate tax',
        years: 7,
        from: '2023-06-01',
        to: null,
        cite: 'Corporate Tax Law (Federal Decree-Law 47 of 2022) with the Tax Procedures Law: records kept at least seven years following the end of the Tax Period, for Taxable and Exempt Persons',
        source: Object.freeze({
          title: 'Federal Tax Authority news, 28 Aug 2025: the need to retain records (page opened on tax.gov.ae)',
          url: 'https://tax.gov.ae/en/media.centre/News/pr.28082025.aspx',
          notification: null,
          date: '2025-08-28',
          primary: true
        }),
        status: 'unconfirmed'
      })
    ]),
    emirates: EMIRATES,
    designatedZones: LAW.DESIGNATED,
    legalForms: LAW.LEGAL_FORMS /* AE-F-03: asked once at Country setup (the shop's own answer) */,
    einvoice: LAW.EINVOICE,
    corporateTax: LAW.CORPORATE_TAX,
    /* v1.41.0 (CPS1): what this pack LEAVES OUT and what is only PARTLY there, in its own words (the header's list, as data) — read by tools/country-matrix.cjs
     (docs/COUNTRY-STANDARD.md A10); a key names a member of the standard */
    scope: {
      out: {
        payroll: 'no payroll engine exists yet; named here so it is not forgotten'
      },
      partial: {
        taxId: 'a 15-digit FORMAT check only — no TRN check digit or fixed prefix was found in an official source (AE0 §14)',
        'tax.rcm': 'the three Decree-Law categories are data and the rcm_vat ledger exists; tax.determine does not yet assess UAE reverse charge on a purchase',
        returnBuilder: 'Box 1 is answered for ONE Emirate (the one handed in) — the sub-boxes 1a–1g are not split; Boxes 2 · 6 · 7 · 15 are left to the FTA',
        designatedZones: '23 zones are named; the FTA news count of 27 is noted — the four additions were not found in a fetched official document',
        einvoice:
          'the mandate (dates, scope, mandatory fields, doc types) is data; PINT-AE generation is not built; the FTA reporting window is not yet fixed by the Minister',
        directTax: 'the rate bands and the payable ledger are present; nothing computes or posts Corporate Tax',
        sch3: 'English labels only; an Arabic label_ar beside each label waits for an Arabic-reading accountant (AE0 §14)'
      }
    }
  };

  /* ⭐ AE pack 1.0.1 (bizINAE-new-1, 30 Nov 2026): adds only rcmBase, the ledger VAT201 Box 3 reads (tests/ae-rcm-base-1130). ⭐ AE pack 1.0.2 (1 Dec 2026, REQ-DEPRECIATION-METHOD): 1.0.0 and 1.0.1 stay as written in `previous`; every basis offers ONE method, slm, nothing to choose (the engine resolves it, no 'assumed'); the legacy words prime_cost and straight_line read only as a shop preselect. The arithmetic is 1.0.0's compute. */ const PACK = Object.assign({}, PACK_1_0, { version: '1.0.1', rcmBase: 'purchases_reverse_charge', previous: Object.freeze([PACK_1_0]) }); const PACK_1_0_2 = KIT.methodVersion(PACK, '1.0.2', { base: { owner_must_choose: false, source: 'IAS 16 straight-line (entity policy; paragraph numbers NOT verified)', source_status: 'unverified', from: null }, aliases: { prime_cost: 'slm', straight_line: 'slm' } }); /* ⭐ AE pack 1.0.3 (2 Dec 2026, W-43): 1.0.2 stays as written in `previous`; the one new member is returns.periodChoices (the setup screen's period choices as data, src/reg-ae-law.js) */ const EXPORTS = Object.assign({}, PACK_1_0_2, { version: '1.0.3', returns: Object.assign({}, PACK_1_0_2.returns, { periodChoices: LAW.PERIOD_CHOICES }), previous: Object.freeze(PACK_1_0_2.previous.concat([PACK_1_0_2])) });

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegAE. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAE = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.0 · reg-sg · sha256 fb23b745ef13258f54bf9c72f38c397e28e3c4f7d461094587f39bbded8883bd — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-sg. Edited ONLY in chitbridge-engines/src/reg-sg.js; every platform adopts a released version of it. */
(function (root) {
  'use strict';
  /* the shared country helpers (R1) — src/pack-kit.js, loaded before this pack */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse,
    pad2_ = KIT.pad2,
    ymd_ = KIT.ymd,
    lastDay_ = KIT.lastDay;
  // @stage poc
  // @stage-note [BOOKS · REGULATION PACK] Singapore · GST: the chart of accounts, the statement lines, GST as data, and the country's own rule functions.
  // @stage-note Scaffolded by tools/new-pack.cjs from packs/TEMPLATE.md — DATA first, small rule functions beside it; the SHAPE of reg-au / reg-ae, not their content.
  /**
   * reg-sg.js — THE SINGAPORE · GST REGULATION PACK.
   *
   * ⭐ HOW THIS PACK IS MADE AND CHANGED: C:/dev/docs/15-tax-and-country-packs/RUNBOOK-ADD-A-COUNTRY.md (the steps, in order, and what each proves).
   *   Facts: COUNTRY-SG-FACTS.md beside the runbook. First brought up by the runbook trial (TRIAL-SG-RUNBOOK-2026-10-16.md). A caller never names
   *   Singapore — it asks CBCountry (src/country.js) for the standard members at the foot of PACK (taxId · returns · invoice · connectors · numbering · words).
   *
   * Built from C:/dev/docs/15-tax-and-country-packs/COUNTRY-SG-FACTS.md (runbook trial 2026-10-16) — every ⚠ there is unverified against iras.gov.sg / acra.gov.sg.
   * and the short names used in the comments below.
   * ⚠️ `verified: false` until a local accountant has read it.
   * ⚠️ WHAT THE PACK LEAVES OUT (what the research marked "not found in an official source") — reverse charge on imported services; CPF / payroll; F5 boxes 2–3 by supply kind; F7 corrections; the UEN check letter (ACRA publishes none).
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */

  /* ── the statement lines — 'bs' | 'pl' — SFRS(I) 1-1 (identical to IAS 1) wording ── */
  const LINES = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Trade and other receivables' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets' },
    equity: { st: 'bs', side: 'equity', label: "Share capital / Owner's equity" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Trade and other payables' },
    tax_liabilities: { st: 'bs', side: 'liabilities', label: 'GST and other tax liabilities' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Revenue' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of sales' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) ── */
  const GROUPS = [
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Revenue', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    { code: 'bank_accounts', name: 'Bank accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* repayable on demand, so current, as reg-au (AASB 101.69) and reg-ae (IAS 1.69) carry it; this pack's own standard is not yet read (verified:false); VERIFY-TAX-01 row 33 */
    },
    { code: 'cash_on_hand', name: 'Cash on hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'tax_liabilities',
      name: 'GST and tax liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'tax_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade payables',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade receivables',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /** ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, the tax ledgers */
  const LEDGERS = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade receivables)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade payables)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* output and input tax of the one GST head (GST Act s.16 output tax; s.19–20 input tax) ⚠ */
    { role: 'output_gst', code: '2200', name: 'Output GST', group: 'tax_liabilities' },
    { role: 'input_gst', code: '2210', name: 'Input GST', group: 'tax_liabilities' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital / Share capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the common classes (policy) */
  const EXPENSE_CLASSES = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];
  /** money that comes in and is not a sale. interest_received IS the ledger 4200. */
  const INCOME_CLASSES = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /** ⭐ DEPRECIATION AS DATA — SFRS(I) 1-16 straight-line with POLICY lives (policy: true); tax capital allowances (Income Tax Act s.19/19A) are out of scope when there is none */
  const ASSET_CLASSES = [
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', life: 10, policy: true, cite: 'SFRS(I) 1-16 para 50, entity policy life' },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 5, policy: true, cite: 'SFRS(I) 1-16 para 50, entity policy life' },
    { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', life: 3, policy: true, cite: 'SFRS(I) 1-16 para 50, entity policy life' }
  ];
  const ENTITY_BASES = {
    company: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    sole_trader: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    partnership: { basis: 'straight_line', methods: ['slm'], prorata: 'days' }
  };

  /* ── the tax pack (the object tax-packs.PACKS.SG is) — every number from COUNTRY-SG-FACTS.md, with its section (⚠ = unverified) ── */
  const TAX = Object.freeze({
    country: 'SG',
    scheme: 'GST',
    supply: 'border' /* one country-wide head; no state split */,
    rates: Object.freeze([0, 9]) /* GST Act 1993 s.16: 9% from 1 Jan 2024; 0% zero-rated (s.21) ⚠ */,
    standard_rate: 9 /* GST Act s.16 ⚠ */,
    invoice_round_to: 0.01 /* cents; IRAS: GST may be rounded per line or per invoice to the nearest cent ⚠ */,
    prices_include_tax: true /* v1.65.0: the shelf price convention — displayed prices include GST (IRAS) */,
    idName: 'GST registration no.',
    supplyKinds: Object.freeze({
      standard: Object.freeze({
        id: 'standard',
        name: 'Standard-rated supply',
        rate: 9,
        credit: true,
        box: 1,
        why: 'GST at the standard rate of 9% (GST Act s.16).',
        cite: 'GST Act 1993 s.16 ⚠'
      }),
      zero_rated: Object.freeze({
        id: 'zero_rated',
        name: 'Zero-rated supply',
        rate: 0,
        credit: true,
        box: 2,
        why: 'Zero-rated: an export of goods or an international service (GST Act s.21).',
        cite: 'GST Act 1993 s.21 ⚠'
      }),
      exempt: Object.freeze({
        id: 'exempt',
        name: 'Exempt supply',
        rate: 0,
        credit: false,
        box: 3,
        why: 'Exempt (Fourth Schedule): financial services, residential property, investment precious metals.',
        cite: 'GST Act 1993 s.22, Fourth Schedule ⚠'
      })
    }),
    registration: Object.freeze({
      mandatory_minor: 100000000,
      voluntary_minor: 0,
      lookback_months: 12,
      cite: 'GST Act s.8, First Schedule: taxable supplies above S$1 million in a calendar year or expected in the next 12 months ⚠'
    }),
    registrationKinds: Object.freeze([
      { id: 'regular', name: 'GST registered' },
      { id: 'unregistered', name: 'Not registered' }
    ]),
    taxInvoice: Object.freeze({
      simplified_upto_minor: 100000,
      buyer_identity_from_minor: 100001,
      within_days: null,
      cite: 'GST (General) Regulations reg. 11: a simplified tax invoice up to S$1,000 incl. GST ⚠'
    }),
    source: 'GST Act 1993 · GST (General) Regulations · IRAS e-Tax guides — from COUNTRY-SG-FACTS.md, NOT yet read against iras.gov.sg (verified:false)'
  });

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), standard when it names none, null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'standard')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX.supplyKinds, k) ? TAX.supplyKinds[k] : null;
  }

  /** voucher series — the same standard prefixes as every pack (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry */
  const VOUCHER_SERIES = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES = 'MJ';

  /** accountExtras(row, group, pack) → the fields of a chart account that are this country's own: the group's name, the statement line, its label and statement */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS: ONE — `gst`; no reverse-charge ledger until the round that builds it (the core refuses reverse charge by name) */
  const TAX_HEADS = ['gst'];
  const TAX_LEDGERS = { gst: { output: 'output_gst', input: 'input_gst', rcm: null } };

  /** setOff({ output, input }, minor) → { utilised, payable, carried } — ONE head: input against output; what is left of the input is carried (an excess of input tax is REFUNDED by IRAS — `refund`) */
  function setOff(o, minor) {
    return KIT.singleHeadSetOff(o, minor, {
      head: 'gst',
      leftover: 'refund',
      negative: 'A GST balance is never negative here — pass the credit balance of Output GST and the debit balance of Input GST.'
    });
  }
  const EVENT_ALIASES = {};
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: no Input GST meets Output GST this period.',
    payHeadUnknown: 'A GST payment is one head — gst.',
    rcmHeadUnknown: 'Reverse-charge GST is one head — gst.',
    paymentEmpty: 'A GST payment needs the gst head with an amount.',
    rcmNotBuilt: { gst: 'Reverse charge on imported services is not built — post it as a manual entry.' },
    paymentRef: {
      label: 'Payment reference',
      ask: 'Which payment? Give the IRAS payment reference (GIRO or PayNow).',
      hint: 'The IRAS payment reference',
      narration: 'GST payment'
    },
    setOffNarration: 'GST set-off'
  };

  /* ── GST F5 — the quarterly return, its boxes READ FROM THE POSTED LEDGERS (as reg-ae's VAT201). IRAS assigns the accounting period; quarters here follow the
      calendar unless the shop says its first month (o.firstMonth). Due: one month after the period ends (GST Act s.41, IRAS) ⚠ ── */
  const MONTHS_ = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const F5_LABELS = {
    1: 'Total value of standard-rated supplies',
    2: 'Total value of zero-rated supplies',
    3: 'Total value of exempt supplies',
    4: 'Total value of (1) + (2) + (3)',
    5: 'Total value of taxable purchases',
    6: 'Output tax due',
    7: 'Input tax and refunds claimed',
    8: 'Net GST to be paid to / claimed from IRAS'
  };
  function periods(o) {
    var x = o || {},
      y = parseInt(String(x.year || x.fy || ''), 10),
      m0 = parseInt(String(x.firstMonth || 1), 10);
    if (!(y > 0)) throw refuse_('GST periods need the year they start in (year: 2026).');
    if (!(m0 >= 1 && m0 <= 12)) throw refuse_('The first month of the GST quarters is 1–12, as IRAS assigned it.');
    var out = [];
    for (var index = 0; index < 4; index++) {
      var a = m0 + index * 3,
        ys = y + Math.floor((a - 1) / 12),
        ms = ((a - 1) % 12) + 1,
        b = a + 2,
        ye = y + Math.floor((b - 1) / 12),
        me = ((b - 1) % 12) + 1;
      var d = b + 1,
        yd = y + Math.floor((d - 1) / 12),
        md = ((d - 1) % 12) + 1;
      out.push({
        period: ys + '-' + pad2_(ms) + '/' + ye + '-' + pad2_(me),
        label: MONTHS_[ms - 1] + '–' + MONTHS_[me - 1] + ' ' + (ys === ye ? ys : ys + '/' + ye),
        frequency: 'quarterly',
        start: ymd_(ys, ms, 1),
        end: ymd_(ye, me, lastDay_(ye, me)),
        due: ymd_(yd, md, lastDay_(yd, md)),
        due_rule: 'one month after the end of the accounting period (IRAS) ⚠'
      });
    }
    return out;
  }
  function net_(rows, role, side) {
    return (rows || [])
      .filter(function (item) {
        return item.role === role;
      })
      .reduce(function (total, item) {
        var d = KIT.int(item.dr_minor, role, 'cents'),
          c = KIT.int(item.cr_minor, role, 'cents');
        return total + (side === 'cr' ? c - d : d - c);
      }, 0);
  }
  /** buildReturn(pack, period, movements) → the F5 in returnFor's ONE screen shape. ⚠️ Boxes 2 and 3 need sales ledgers per supply kind, which this chart does not have yet: read as 0 and said in the notes. */
  function buildReturn(pack, period, movements) {
    var rows = movements || [],
      b1 = net_(rows, 'sales', 'cr') - net_(rows, 'sales_returns', 'dr'),
      b5 = net_(rows, 'purchases', 'dr') - net_(rows, 'purchase_returns', 'cr');
    var b6 = net_(rows, 'output_gst', 'cr'),
      b7 = net_(rows, 'input_gst', 'dr'),
      b8 = b6 - b7,
      R = pack.returns;
    var v = { 1: [b1, null], 2: [0, null], 3: [0, null], 4: [b1, null], 5: [b5, null], 6: [null, b6], 7: [null, b7], 8: [null, b8] };
    var boxes = Object.keys(v)
      .map(Number)
      .map(function (item) {
        return KIT.returnRow(
          item,
          F5_LABELS[item],
          v[item][0],
          v[item][1],
          [],
          item === 2 || item === 3 ? 'not split by supply kind yet — enter on myTax Portal' : null
        );
      });
    return {
      ok: true,
      pack: pack.id,
      form: R.id,
      name: R.name,
      short: R.short,
      authority: R.authority,
      portal: R.portal,
      period: period,
      currency: pack.currency,
      columns: ['amount', 'tax'],
      boxes: boxes,
      payable_minor: Math.max(0, b8),
      refund_minor: Math.max(0, -b8),
      net_minor: b8,
      notes: ['Boxes 2 and 3 are not read: the chart has one sales ledger.', 'Box 5 reads purchases only; expenses with GST are claimed in Box 7 as posted.'],
      cite: 'GST F5 (IRAS) ⚠',
      detail: { boxes: v }
    };
  }

  /** depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — straight-line over the life, pro rata by days, never below nil (SFRS(I) 1-16) */
  function depreciationCompute(rows, base, ctx) {
    var c = rows[0].c,
      diy = ctx.diy,
      rate = Math.round(10000 / c.life) / 100;
    var entries = rows.map(function (item) {
      if (item.cost === null && item.wdv === null) throw refuse_('Depreciation needs the cost or the opening value of asset ' + item.id + '.');
      var open = item.wdv !== null && item.wdv !== undefined ? item.wdv : item.cost,
        cost = item.cost !== null && item.cost !== undefined ? item.cost : open;
      var ch = Math.min((cost * item.days) / diy / c.life, Math.max(0, open));
      return Math.round(Number(ch.toPrecision(15)));
    });
    return {
      total: entries.reduce(function (total, item) {
        return total + item;
      }, 0),
      rate: rate,
      per: entries
    };
  }

  const list = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  const PRESENTATION = {
    lines: LINES,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES[key] ? LINES[key].label : null });
    },
    taxNetting: [
      {
        output: 'output_gst',
        input: 'input_gst',
        creditRole: 'gst_recoverable',
        payableRole: 'gst_payable',
        creditName: 'GST recoverable',
        payableName: 'GST payable'
      }
    ],
    creditLine: 'other_current_assets',
    payableLine: 'tax_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_trader', 'partnership'],
    ageing: { receivable: list, payable: list },
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the groups the core reads by KIND, and how a payment mode lands — PayNow lands in the bank, NETS on card (no UPI outside India) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card', paynow: 'bank', nets: 'card' },
    kinds: {
      tax: 'tax_liabilities',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };
  /** the words a refusal quotes — SFRS(I) 1-2 (= IAS 2) */
  const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* bank statements: the amount prefixes and the whole words a narration uses — S$ / SGD; no bank preset until checked against a real file */
  const BANK = {
    amountPrefixes: ['sgd'],
    minorUnit: 'minor units',
    presets: {},
    keywords: {
      default: {
        charges: ['CHARGES', 'FEE', 'FEES'],
        interest: ['INTEREST'],
        atm: ['ATM', 'WITHDRAWAL'],
        cash_deposit: ['CASH DEPOSIT'],
        cheque_return: ['RETURNED', 'REVERSAL'],
        transfer: ['TRANSFER']
      }
    }
  };

  /** the fiscal year — the company chooses its year (Companies Act s.197); January is only the default; a shop whose year starts elsewhere says so in its own books setting; the REGISTERED pack carries only fiscalYear */
  const FISCAL_YEAR = { startMonth: 1, label: 'single' };

  /** ⭐ THE PACK — the regulation contract (regulation.js) in one object; `sch3` is the contract's NAME for the statement-line table */
  /**
   * ⭐ taxInvoice(total_minor, { buyer_registered? }) → what the document for this total must be (v1.65.0) — read from TAX.taxInvoice:
   * up to S$1,000 incl. GST a SIMPLIFIED tax invoice (no buyer); above it a FULL one that names the buyer and their address. A tax invoice is
   * owed to a GST-registered buyer; a walk-in may be given a receipt. GST (General) Regulations reg. 11 ⚠ (pack not yet read by a local accountant).
   */
  function taxInvoice(totalMinor, opt) {
    var t = TAX.taxInvoice,
      o = opt || {},
      m = Math.abs(Number(totalMinor) || 0),
      simplified = m <= t.simplified_upto_minor;
    var must = [
      'the words "Tax invoice"',
      "the supplier's name, address and GST registration number",
      'the invoice number and date',
      'a description of the goods or services'
    ];
    must = must.concat(
      simplified
        ? ['the total payable, with the words "Price Payable includes GST"']
        : ["the buyer's name and address", 'the amount before GST, the GST rate and the GST amount for each rate', 'the total payable']
    );
    return { required: !!o.buyer_registered, kind: simplified ? 'simplified' : 'full', buyer_identity: !simplified, within_days: 30, must: must, cite: t.cite };
  }

  const PACK = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    slip: Object.freeze({
      'langs': ['en'],
      'titles': { 'tax': { 'en': 'Tax invoice' }, 'simplified': { 'en': 'Tax invoice' }, 'plain': { 'en': 'Receipt' } },
      'cite': 'GST (General) Regulations reg. 11 ⚠'
    }),
    id: 'SG',
    version: '1.0.0',
    name: 'Singapore · GST',
    verified: false,
    country: 'SG',
    basis: 'SFRS(I) statement lines · SFRS(I) 1-16 straight-line · IRAS GST F5',
    currency: 'SGD',
    sch3: LINES,
    groups: GROUPS,
    ledgers: LEDGERS,
    expense_classes: EXPENSE_CLASSES,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES,
    asset_classes: ASSET_CLASSES,
    entity_bases: ENTITY_BASES,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    depreciation: { assetClasses: ASSET_CLASSES, entityBases: ENTITY_BASES, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    voucherSeries: VOUCHER_SERIES,
    manualSeries: MANUAL_SERIES,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX,
    /* the country's own rule functions (none is called by the core; the api / web read them by name) */
    supplyKindOf: supplyKindOf,
    taxId: {
      name: 'UEN',
      hint: '201912345K',
      check: function (v) {
        var s = String(v == null ? '' : v)
          .trim()
          .toUpperCase()
          .replace(/[\s-]/g, '');
        if (/^\d{8}[A-Z]$/.test(s) || /^(19|20)\d{2}\d{5}[A-Z]$/.test(s) || /^[TSR]\d{2}[A-Z]{2}\d{4}[A-Z]$/.test(s) || /^M[A-Z0-9]\d{7}[A-Z0-9]$/.test(s))
          return { ok: true, value: s, why: null };
        return { ok: false, value: s, why: 'A UEN looks like 53312345A, 201912345K or T19LL1234A (or an M-number for GST).' };
      }
    },
    returns: {
      id: 'F5',
      name: 'GST return (Form F5)',
      short: 'GST return',
      authority: 'IRAS',
      portal: 'myTax Portal',
      frequencies: ['quarterly'],
      labels: F5_LABELS,
      periods: periods,
      build: buildReturn,
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no GST kind',
        kinds: ['standard', 'zero_rated', 'exempt'],
        boxes: ['2', '3'],
        ask: 'Is this sale standard-rated, zero-rated or exempt?',
        why: 'A sale at 0% that names no kind stays on Sales (4000), so F5 boxes 2 and 3 do not count it. We never assume zero-rated: it is a list in the law, not a default.',
        cite: 'GST Act 1993 (zero-rated and exempt supplies); iras.gov.sg'
      })
    },
    locale: { format: 'en-SG', langs: ['en', 'zh', 'ms', 'ta'] },
    timeZones: ['Asia/Singapore'],
    retentionYears: 5,
    records: { years: { standard: 5 }, cite: 'GST Act s.46; Income Tax Act s.67 (five years) ⚠' },
    invoice: {
      requiredLines: ['trade_name', 'tax_id', 'address'],
      cite: 'GST (General) Regulations reg. 11: supplier name, address and GST registration number on a tax invoice ⚠'
    },
    connectors: [
      { id: 'xero', name: 'Xero', fits: 'none' },
      { id: 'quickbooks', name: 'QuickBooks Online', fits: 'none' },
      { id: 'myob', name: 'MYOB', fits: 'none' }
    ],
    numbering: { default: { dating: 'fy', resets: 'never', dayRollHour: 0 }, law: 'none_found' },
    taxInvoice: taxInvoice,
    words: { taxName: 'GST', registration: 'GST registration', returnShort: 'GST return', taxId: 'UEN', postcode: 'Postal code', region: null },
    payments: ['cash', 'paynow', 'nets', 'card'],
    scope: {
      out: { 'tax.rcm': 'reverse charge on imported services is a later round', payroll: 'CPF and payroll are out of scope' },
      partial: { returns: 'F5 boxes 2 and 3 need per-kind sales ledgers' }
    }
  };

  const EXPORTS = PACK;

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegSG. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegSG = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.0 · reg-my · sha256 7b7f9539b37340fea6ba5e2c82452949c7575f44d997778882146d0d0fada746 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-my. Edited ONLY in chitbridge-engines/src/reg-my.js; every platform adopts a released version of it. */
(function (root) {
  'use strict';
  /* the shared country helpers (R1) — src/pack-kit.js, loaded before this pack */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse,
    pad2_ = KIT.pad2,
    ymd_ = KIT.ymd,
    lastDay_ = KIT.lastDay;
  // @stage poc
  // @stage-note [BOOKS · REGULATION PACK] Malaysia · SST: the chart of accounts, the statement lines, SST as data, and the country's own rule functions.
  // @stage-note Scaffolded by tools/new-pack.cjs from packs/TEMPLATE.md — DATA first, small rule functions beside it; the SHAPE of reg-au / reg-ae, not their content.
  /**
   * reg-my.js — THE MALAYSIA · SST REGULATION PACK.
   *
   * ⭐ HOW THIS PACK IS MADE AND CHANGED: C:/dev/docs/15-tax-and-country-packs/RUNBOOK-ADD-A-COUNTRY.md (the steps, in order, and what each proves).
   *   Facts first (runbook §1, one file per country beside the runbook, every line cited); a caller never names this country — it asks
   *   CBCountry (src/country.js) for the standard members below (taxId · returns · invoice · connectors · numbering · words).
   *
   * Built from C:/dev/docs/15-tax-and-country-packs/COUNTRY-MY-FACTS.md (2026-10-16) — from knowledge, every ⚠ there is UNVERIFIED against the RMCD MySST portal / Acts 806 and 807.
   * SST is TWO single-stage taxes (sales tax, service tax) with NO input credit: one head `sst`, the whole output is payable.
   * ⚠️ `verified: false` until a local accountant has read it.
   * ⚠️ WHAT THE PACK LEAVES OUT (what the research marked "not found in an official source") — listed, never guessed: the 6% / 8% service-tax split by service; designated areas (Labuan, Langkawi, Tioman); low-value goods tax; e-Invoice (MyInvois) submission; capital allowances; the SST registration-number check digit (none published).
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */

  /* ── the statement lines — 'bs' | 'pl' — MFRS / MPERS (IFRS-based, = IAS 1) wording ⚠ ── */
  const LINES = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Trade and other receivables' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets' },
    equity: { st: 'bs', side: 'equity', label: "Share capital / Owner's equity" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Trade and other payables' },
    tax_liabilities: { st: 'bs', side: 'liabilities', label: 'SST and other tax liabilities' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Revenue' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of sales' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) ── */
  const GROUPS = [
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Revenue', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    { code: 'bank_accounts', name: 'Bank accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* repayable on demand, so current, as reg-au (AASB 101.69) and reg-ae (IAS 1.69) carry it; this pack's own standard is not yet read (verified:false); VERIFY-TAX-01 row 33 */
    },
    { code: 'cash_on_hand', name: 'Cash on hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'tax_liabilities',
      name: 'SST and tax liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'tax_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade payables',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade receivables',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /** ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, the tax ledgers, and the country's own (each with its cite) */
  const LEDGERS = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade receivables)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade payables)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* the one SST head's output ledger (Act 806 / 807). SST is single-stage: the regulation contract still wants an input ledger, so one exists but nothing is set off against it: SST paid on purchases is a cost ⚠ */
    { role: 'output_sst', code: '2200', name: 'Output SST', group: 'tax_liabilities' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital / Share capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the common classes (policy) */
  const EXPENSE_CLASSES = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];
  /** money that comes in and is not a sale. interest_received IS the ledger 4200. */
  const INCOME_CLASSES = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /** ⭐ DEPRECIATION AS DATA — MFRS 116 straight-line with POLICY lives (policy: true); tax capital allowances (Income Tax Act 1967 Sch 3) are out of scope */
  const ASSET_CLASSES = [
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', life: 10, policy: true, cite: 'MFRS 116 para 50, entity policy life' },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 5, policy: true, cite: 'MFRS 116 para 50, entity policy life' },
    { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', life: 3, policy: true, cite: 'MFRS 116 para 50, entity policy life' }
  ];
  const ENTITY_BASES = {
    company: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    sole_trader: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    partnership: { basis: 'straight_line', methods: ['slm'], prorata: 'days' }
  };

  /* ── the tax pack (the object tax-packs.PACKS.MY is) — every number from COUNTRY-MY-FACTS.md, with its Act (⚠ = unverified) ── */
  const TAX = Object.freeze({
    country: 'MY',
    scheme: 'SST',
    supply: 'border' /* no state split (Act 806); designated areas Labuan/Langkawi/Tioman are out of scope */,
    rates: Object.freeze([
      0, 5, 6, 8, 10
    ]) /* sales tax 5 | 10 (Act 806, Rates of Tax Order 2018); service tax 8, and 6 for F&B / telecoms / parking / logistics (Act 807, from 1 Mar 2024) ⚠ */,
    standard_rate: 10 /* sales tax standard rate (Act 806) ⚠ */,
    invoice_round_to: 0.01 /* sen; the 5-sen cash rounding is a tender rule (BNM), not the invoice's ⚠ */,
    prices_include_tax: null /* v1.65.0: the shelf price convention — either is allowed; the shop decides ⚠ */,
    idName: 'SST registration no.',
    supplyKinds: Object.freeze({
      standard: Object.freeze({
        id: 'standard',
        name: 'Taxable goods (sales tax 10%)',
        rate: 10,
        credit: false,
        box: 'sales_10',
        why: 'Sales tax at 10% (Sales Tax Act 2018).',
        cite: 'Act 806 ⚠'
      }),
      sales_5: Object.freeze({
        id: 'sales_5',
        name: 'Taxable goods (sales tax 5%)',
        rate: 5,
        credit: false,
        box: 'sales_5',
        why: 'Sales tax at 5% (Sales Tax (Rates of Tax) Order 2018).',
        cite: 'Act 806 Rates Order ⚠'
      }),
      service_8: Object.freeze({
        id: 'service_8',
        name: 'Taxable service (service tax 8%)',
        rate: 8,
        credit: false,
        box: 'service_8',
        why: 'Service tax at 8% (Service Tax Act 2018, from 1 Mar 2024).',
        cite: 'Act 807 ⚠'
      }),
      service_6: Object.freeze({
        id: 'service_6',
        name: 'Taxable service (service tax 6%)',
        rate: 6,
        credit: false,
        box: 'service_6',
        why: 'Service tax at 6% (food and beverage, telecoms, parking, logistics).',
        cite: 'Act 807 Rate Order 2024 ⚠'
      }),
      exempt: Object.freeze({
        id: 'exempt',
        name: 'Exempt / not taxable',
        rate: 0,
        credit: false,
        box: 'exempt',
        why: 'Not subject to SST (an exempted good or a service that is not prescribed).',
        cite: 'Act 806 Exemption Order ⚠'
      })
    }),
    registration: Object.freeze({
      mandatory_minor: 50000000,
      voluntary_minor: 0,
      lookback_months: 12,
      cite: 'RM500,000 taxable sales or services in 12 months (F&B RM1.5 million) — RMCD guides ⚠'
    }),
    source:
      'Sales Tax Act 2018 (Act 806) · Service Tax Act 2018 (Act 807) · RMCD MySST guides — from COUNTRY-MY-FACTS.md, NOT yet read against the official pages (verified:false)'
  });

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), standard when it names none, null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'standard')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX.supplyKinds, k) ? TAX.supplyKinds[k] : null;
  }

  /** voucher series — the same standard prefixes as every pack (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry */
  const VOUCHER_SERIES = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES = 'MJ';

  /** accountExtras(row, group, pack) → the fields of a chart account that are this country's own: the group's name, the statement line, its label and statement */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS: ONE — `sst` (sales tax and service tax together, single-stage, no input side); no reverse-charge ledger until the round that builds it */
  const TAX_HEADS = ['sst'];
  const TAX_LEDGERS = {
    sst: { output: 'output_sst', input: null, rcm: null }
  }; /* SST is single-stage: no input credit (Act 806/807) — SST paid on a purchase is part of its cost (A2, v1.58.0) */

  /** setOff({ output, input }, minor) → { utilised: [], payable, carried } — SST is single-stage: NO input credit (Act 806 / 807), the whole output is payable ⚠ */
  function setOff(o, minor) {
    return KIT.noCreditSetOff(o, minor, { head: 'sst', negative: 'An SST balance is never negative here — pass the credit balance of Output SST.' });
  }
  const EVENT_ALIASES = {};
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: SST has no input credit, the whole output is payable.',
    payHeadUnknown: 'A SST payment is one head — sst.',
    rcmHeadUnknown: 'Reverse-charge SST is one head — sst.',
    paymentEmpty: 'A SST payment needs the sst head with an amount.',
    paymentRef: {
      label: 'Payment reference',
      ask: 'Which payment? Give the RMCD MySST payment reference (FPX or DuitNow).',
      hint: 'The MySST payment reference',
      narration: 'SST payment'
    },
    setOffNarration: 'SST (no input credit)',
    rcmNotBuilt: { sst: 'Reverse charge is not built in this pack yet — post it as a manual entry.' }
  };

  /* ── SST-02 — one return per TWO-month taxable period (Jan–Feb, Mar–Apr, …), due the last day of the month after the period (RMCD) ⚠ ── */
  const MONTHS_ = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const SST02_LABELS = { sales: 'Total value of taxable sales and services', output_sst: 'SST payable' };
  function periods(o) {
    var x = o || {},
      y = parseInt(String(x.year || x.fy || ''), 10);
    if (!(y > 0)) throw refuse_('SST periods need the year they start in (year: 2026).');
    var out = [];
    for (var index = 0; index < 6; index++) {
      var a = 1 + index * 2,
        b = a + 1,
        d = b + 1,
        yd = y + (d > 12 ? 1 : 0),
        md = ((d - 1) % 12) + 1;
      out.push({
        period: y + '-' + pad2_(a) + '/' + y + '-' + pad2_(b),
        label: MONTHS_[a - 1] + '–' + MONTHS_[b - 1] + ' ' + y,
        frequency: 'bimonthly',
        start: ymd_(y, a, 1),
        end: ymd_(y, b, lastDay_(y, b)),
        due: ymd_(yd, md, lastDay_(yd, md)),
        due_rule: 'the last day of the month after the two-month taxable period (RMCD) ⚠'
      });
    }
    return out;
  }
  function net_(rows, role, side) {
    return KIT.netOf(rows, role, side, 'sen');
  }
  /** buildReturn(pack, period, movements) → the SST-02 in returnFor's ONE screen shape: sales (amount) and output SST (tax); payable = output; no input box (single-stage) */
  function buildReturn(pack, period, movements) {
    var rows = movements || [],
      sales = net_(rows, 'sales', 'cr') - net_(rows, 'sales_returns', 'dr'),
      out = net_(rows, 'output_sst', 'cr'),
      R = pack.returns;
    var boxes = [KIT.returnRow('sales', SST02_LABELS.sales, sales, null, [], null), KIT.returnRow('output_sst', SST02_LABELS.output_sst, null, out, [], null)];
    return {
      ok: true,
      pack: pack.id,
      form: R.id,
      name: R.name,
      short: R.short,
      authority: R.authority,
      portal: R.portal,
      period: period,
      currency: pack.currency,
      columns: ['amount', 'tax'],
      boxes: boxes,
      payable_minor: Math.max(0, out),
      refund_minor: 0,
      net_minor: out,
      notes: [
        'SST has no input credit: the whole output SST is payable.',
        'Sales tax (5% / 10%) and service tax (6% / 8%) are not split here — one sales ledger.'
      ],
      cite: 'SST-02 (RMCD) ⚠',
      detail: { sales: sales, output: out }
    };
  }

  /** depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — straight-line over the life, pro rata by days, never below nil (MFRS 116) */
  function depreciationCompute(rows, base, ctx) {
    return KIT.straightLine(rows, ctx);
  }

  const list = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  const PRESENTATION = {
    lines: LINES,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES[key] ? LINES[key].label : null });
    },
    taxNetting: [
      {
        output: 'output_sst',
        input: null,
        creditRole: 'sst_recoverable',
        payableRole: 'sst_payable',
        creditName: 'SST recoverable',
        payableName: 'SST payable'
      }
    ] /* the input ledger is never set off (single-stage), so only the payable side is ever used */,
    creditLine: 'other_current_assets',
    payableLine: 'tax_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_trader', 'partnership'],
    ageing: { receivable: list, payable: list },
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the groups the core reads by KIND, and how a payment mode lands — DuitNow lands in the bank, FPX is a bank transfer (no UPI outside India) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card', duitnow: 'bank', fpx: 'bank' },
    kinds: {
      tax: 'tax_liabilities',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };
  /** the words a refusal quotes — MFRS 102 (= IAS 2) */
  const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* bank statements: the amount prefixes and the whole words a narration uses — RM / MYR; no preset until checked against a real file */
  const BANK = {
    amountPrefixes: ['myr', 'rm'],
    minorUnit: 'minor units',
    presets: {},
    keywords: {
      default: {
        charges: ['CHARGES', 'FEE', 'FEES'],
        interest: ['INTEREST'],
        atm: ['ATM', 'WITHDRAWAL'],
        cash_deposit: ['CASH DEPOSIT'],
        cheque_return: ['RETURNED', 'REVERSAL'],
        transfer: ['TRANSFER']
      }
    }
  };

  /** the fiscal year — the company chooses its year end (Companies Act 2016); January is only the default ⚠; a shop whose year starts elsewhere says so in its own books setting; the REGISTERED pack carries only fiscalYear */
  const FISCAL_YEAR = { startMonth: 1, label: 'single' };

  /** ⭐ THE PACK — the regulation contract (regulation.js) in one object; `sch3` is the contract's NAME for the statement-line table */
  const PACK = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    /* v1.65.0: coin rounding at the counter — the CASH tender rounds to step_minor; the difference posts as round-off */
    cashRounding: Object.freeze({
      'step_minor': 5,
      'tender': 'cash',
      'cite': 'cash totals round to the nearest 5 sen (BNM rounding mechanism, 2008); card and other tenders pay the exact total ⚠'
    }),
    slip: Object.freeze({
      'langs': ['ms', 'en'],
      'titles': { 'tax': { 'ms': 'Invois', 'en': 'Invoice' }, 'plain': { 'ms': 'Resit', 'en': 'Receipt' } },
      'cite': 'Sales Tax Act 2018 s.20 / Service Tax Act 2018 s.19: an invoice in Bahasa Malaysia or English ⚠'
    }),
    id: 'MY',
    version: '1.0.0',
    name: 'Malaysia · SST',
    verified: false,
    country: 'MY',
    basis: 'MFRS statement lines · MFRS 116 straight-line · RMCD SST-02',
    currency: 'MYR',
    sch3: LINES,
    groups: GROUPS,
    ledgers: LEDGERS,
    expense_classes: EXPENSE_CLASSES,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES,
    asset_classes: ASSET_CLASSES,
    entity_bases: ENTITY_BASES,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    depreciation: { assetClasses: ASSET_CLASSES, entityBases: ENTITY_BASES, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    voucherSeries: VOUCHER_SERIES,
    manualSeries: MANUAL_SERIES,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX,
    /* the country's own rule functions (none is called by the core; the api / web read them by name) */
    supplyKindOf: supplyKindOf,
    /* ⭐ THE STANDARD MEMBERS (runbook §2 E3; CBCountry reads them — no caller names this country) */
    taxId: {
      name: 'SST registration no.',
      hint: 'W10-1808-31000011',
      check: function (v) {
        var s = String(v == null ? '' : v)
          .trim()
          .toUpperCase()
          .replace(/\s+/g, '');
        if (/^[A-Z]\d{2}-\d{4}-\d{8}$/.test(s)) return { ok: true, value: s, why: null };
        return { ok: false, value: s, why: 'An SST registration number looks like W10-1808-31000011 (a letter, 2 digits, 4 digits, 8 digits).' };
      }
    },
    returns: {
      id: 'SST-02',
      name: 'SST return (SST-02)',
      short: 'SST return',
      authority: 'RMCD',
      portal: 'MySST',
      frequencies: ['bimonthly'],
      labels: SST02_LABELS,
      periods: periods,
      build: buildReturn,
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no SST kind',
        kinds: ['standard', 'exempt'],
        boxes: [],
        ask: 'Is this sale taxable (and at which rate) or exempt?',
        why: 'A sale at 0% that names no kind stays on Sales (4000); the SST-02 does not split it by kind yet. We never assume exempt.',
        cite: 'Sales Tax Act 2018; Service Tax Act 2018'
      })
    },
    locale: { format: 'en-MY', langs: ['en', 'ms'] },
    timeZones: ['Asia/Kuala_Lumpur'],
    retentionYears: 7,
    records: { years: { standard: 7 }, cite: 'Act 806 / Act 807 (seven years); Companies Act 2016 s.245 ⚠' },
    invoice: {
      requiredLines: ['trade_name', 'tax_id', 'address'],
      cite: 'Act 806 / 807 regulations: supplier name, address and SST registration number on an invoice ⚠'
    },
    connectors: [
      { id: 'sqlaccount', name: 'SQL Account', fits: 'none' },
      { id: 'autocount', name: 'AutoCount', fits: 'none' },
      { id: 'xero', name: 'Xero', fits: 'none' },
      { id: 'quickbooks', name: 'QuickBooks', fits: 'none' }
    ],
    numbering: { default: { dating: 'fy', resets: 'never', dayRollHour: 0 }, law: 'none_found' },
    words: {
      taxName: 'SST',
      registration: 'SST registration',
      returnShort: 'SST return',
      taxId: 'SST registration no.',
      postcode: 'Postcode',
      region: 'State'
    },
    payments: ['cash', 'duitnow', 'fpx', 'card'],
    scope: {
      out: {
        'tax.rcm': 'reverse charge / imported services is a later round',
        'tax.supply': 'designated areas (Labuan, Langkawi, Tioman) are out of scope',
        einvoice: 'MyInvois e-Invoice submission is out of scope',
        depreciation: 'capital allowances (Income Tax Act 1967 Sch 3) are out of scope',
        payroll: 'payroll is out of scope'
      },
      partial: {
        returns: 'SST-02 reads sales and output SST; the split by sales-tax 5/10 and service-tax 6/8 needs per-kind sales ledgers',
        taxId: 'no check digit is published for the SST registration number'
      }
    }
  };

  const EXPORTS = PACK;

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegMY. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegMY = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.0 · reg-us · sha256 0a5a7c574af76ab81b40739f7594f8e16e3fc374b6699271b7b482889eb7af57 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-us. Edited ONLY in chitbridge-engines/src/reg-us.js; every platform adopts a released version of it. */
(function (root) {
  'use strict';
  /* the shared country helpers (R1) — src/pack-kit.js, loaded before this pack */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse,
    pad2_ = KIT.pad2,
    ymd_ = KIT.ymd,
    lastDay_ = KIT.lastDay;
  // @stage poc
  // @stage-note [BOOKS · REGULATION PACK] United States · Sales tax: the chart of accounts, the statement lines, sales tax as data, and the country's own rule functions.
  // @stage-note Scaffolded by tools/new-pack.cjs from packs/TEMPLATE.md — DATA first, small rule functions beside it; the SHAPE of reg-au / reg-ae, not their content.
  /**
   * reg-us.js — THE UNITED STATES · SALES TAX REGULATION PACK.
   *
   * ⭐ HOW THIS PACK IS MADE AND CHANGED: C:/dev/docs/15-tax-and-country-packs/RUNBOOK-ADD-A-COUNTRY.md (the steps, in order, and what each proves).
   *   Facts first (runbook §1, one file per country beside the runbook, every line cited); a caller never names this country — it asks
   *   CBCountry (src/country.js) for the standard members below (taxId · returns · invoice · connectors · numbering · words).
   *
   * Built from C:/dev/docs/15-tax-and-country-packs/COUNTRY-US-FACTS.md (2026-10-16) — from knowledge, every ⚠ there is UNVERIFIED against the state revenue departments / IRS.
   * There is NO national VAT/GST: sales tax is set by each STATE (and county/city). The pack holds the STATE BASE rates as data (tax.stateRates); the shop's
   * combined rate (state + local) is the shop's own setting. Single-stage, NO input credit (resale exemption certificates instead).
   * ⚠️ `verified: false` until a local accountant has read it.
   * ⚠️ WHAT THE PACK LEAVES OUT (what the research marked "not found in an official source") — listed, never guessed: local (county/city) rates and sourcing rules; economic nexus thresholds; marketplace facilitators; use tax on purchases; per-state product exemptions (groceries, prescriptions, clothing); the state permit-number formats; MACRS tax depreciation; payroll.
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */

  /* ── the statement lines — 'bs' | 'pl' — US GAAP (FASB ASC 210 / 220) line wording ⚠ ── */
  const LINES = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Inventories' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Accounts receivable, net' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and cash equivalents' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets' },
    equity: { st: 'bs', side: 'equity', label: "Stockholders' / Owner's equity" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Accounts payable and accrued liabilities' },
    tax_liabilities: { st: 'bs', side: 'liabilities', label: 'Sales tax and other tax liabilities' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Revenue' },
    other_income: { st: 'pl', side: 'income', label: 'Other income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of goods sold' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Finance costs' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Other expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) ── */
  const GROUPS = [
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Revenue', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    { code: 'bank_accounts', name: 'Bank accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* repayable on demand, so current, as reg-au (AASB 101.69) and reg-ae (IAS 1.69) carry it; this pack's own standard is not yet read (verified:false); VERIFY-TAX-01 row 33 */
    },
    { code: 'cash_on_hand', name: 'Cash on hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'tax_liabilities',
      name: 'Sales tax and tax liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'tax_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade payables',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade receivables',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /** ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists and the tax ledgers */
  const LEDGERS = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade receivables)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade payables)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* the sales-tax head's output ledger (tax collected for the state). Single-stage: the regulation contract still wants an input ledger, so one exists but nothing is set off against it — tax paid on resale goods is exempt by certificate, otherwise a cost ⚠ */
    { role: 'output_sales_tax', code: '2200', name: 'Output sales tax', group: 'tax_liabilities' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital / Share capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the common classes (policy) */
  const EXPENSE_CLASSES = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];
  /** money that comes in and is not a sale. interest_received IS the ledger 4200. */
  const INCOME_CLASSES = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /** ⭐ DEPRECIATION AS DATA — the book policy: straight-line over a POLICY life (ASC 360-10); MACRS tax depreciation is out of scope */
  const ASSET_CLASSES = [
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', life: 10, policy: true, cite: 'ASC 360-10, entity policy life (straight-line)' },
    {
      class: 'furniture',
      cost_role: 'ppe_furniture',
      acc_role: 'accdep_furniture',
      life: 5,
      policy: true,
      cite: 'ASC 360-10, entity policy life (straight-line)'
    },
    {
      class: 'computers',
      cost_role: 'ppe_computers',
      acc_role: 'accdep_computers',
      life: 3,
      policy: true,
      cite: 'ASC 360-10, entity policy life (straight-line)'
    }
  ];
  const ENTITY_BASES = {
    company: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    sole_trader: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    partnership: { basis: 'straight_line', methods: ['slm'], prorata: 'days' }
  };

  /* ── STATE BASE sales-tax rates, percent (state revenue departments; base rate only — local rates add) ⚠ unverified. DC is the district. ── */
  const STATE_RATES = Object.freeze({
    AL: 4,
    AK: 0,
    AZ: 5.6,
    AR: 6.5,
    CA: 7.25,
    CO: 2.9,
    CT: 6.35,
    DE: 0,
    FL: 6,
    GA: 4,
    HI: 4,
    ID: 6,
    IL: 6.25,
    IN: 7,
    IA: 6,
    KS: 6.5,
    KY: 6,
    LA: 4.45,
    ME: 5.5,
    MD: 6,
    MA: 6.25,
    MI: 6,
    MN: 6.875,
    MS: 7,
    MO: 4.225,
    MT: 0,
    NE: 5.5,
    NV: 6.85,
    NH: 0,
    NJ: 6.625,
    NM: 4.875,
    NY: 4,
    NC: 4.75,
    ND: 5,
    OH: 5.75,
    OK: 4.5,
    OR: 0,
    PA: 6,
    RI: 7,
    SC: 6,
    SD: 4.2,
    TN: 7,
    TX: 6.25,
    UT: 6.1,
    VT: 6,
    VA: 5.3,
    WA: 6.5,
    WV: 6,
    WI: 5,
    WY: 4,
    DC: 6
  });
  const RATE_MENU = Object.freeze(
    Array.from(
      new Set(
        [0].concat(
          Object.keys(STATE_RATES).map(function (item) {
            return STATE_RATES[item];
          })
        )
      )
    ).sort(function (first, second) {
      return first - second;
    })
  );

  /* ── the tax pack (the object tax-packs.PACKS.US is) — every number from COUNTRY-US-FACTS.md (⚠ = unverified) ── */
  const TAX = Object.freeze({
    country: 'US',
    scheme: 'STAX',
    supply: 'border' /* ONE head; the state is a RATE (stateRates), not a head split: no credit moves between states */,
    rates: RATE_MENU /* the distinct state base rates plus 0 — a MENU; the shop's combined rate is its own setting ⚠ */,
    standard_rate: null /* NO national rate: sales tax is set by each state and locality; the shop's combined rate is its own setting */,
    stateRates: STATE_RATES /* state base rates, percent — state revenue departments; base rate only, local rates add ⚠ */,
    invoice_round_to: 0.01 /* cents; prices are shown EXCLUSIVE of tax; rounding rules vary by state ⚠ */,
    prices_include_tax: false,
    collect_without_tax_id: true /* v1.65.0: sales tax is collected under the STATE's seller's permit; a shop charges it with no EIN (the counter asks no federal number before it charges) ⚠ */ /* v1.65.0: the shelf price convention — shelf prices exclude sales tax; the till adds it (Athi, 2026-10-17) */,
    idName: 'EIN',
    supplyKinds: Object.freeze({
      taxable: Object.freeze({
        id: 'taxable',
        name: 'Taxable sale',
        rate: null,
        credit: false,
        box: 'taxable',
        why: "Sales tax at the shop's combined state and local rate.",
        cite: 'state sales tax law ⚠'
      }),
      exempt: Object.freeze({
        id: 'exempt',
        name: 'Exempt sale',
        rate: 0,
        credit: false,
        box: 'exempt',
        why: 'Exempt in this state (groceries and prescriptions vary by state).',
        cite: 'state sales tax law ⚠'
      }),
      resale: Object.freeze({
        id: 'resale',
        name: 'Sale for resale (certificate)',
        rate: 0,
        credit: false,
        box: 'resale',
        why: 'Exempt: the buyer gave a resale exemption certificate.',
        cite: 'state resale certificate rules ⚠'
      })
    }),
    registration: Object.freeze({
      mandatory_minor: null,
      voluntary_minor: null,
      cite: 'Registration is by state nexus (physical or economic); thresholds differ by state and are not held here ⚠'
    }),
    source:
      'State sales tax statutes · state revenue department guides (base rates) — from COUNTRY-US-FACTS.md, NOT yet read against the official pages (verified:false)'
  });

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), taxable when it names none (TAX-02 EL M-2: this pack has no 'standard' row), null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'taxable')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX.supplyKinds, k) ? TAX.supplyKinds[k] : null;
  }

  /** voucher series — the same standard prefixes as every pack (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry */
  const VOUCHER_SERIES = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES = 'MJ';

  /** accountExtras(row, group, pack) → the fields of a chart account that are this country's own: the group's name, the statement line, its label and statement */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS: ONE — `stax` (state sales tax, single-stage, no input side); no use-tax / reverse-charge ledger until the round that builds it */
  const TAX_HEADS = ['stax'];
  const TAX_LEDGERS = {
    stax: { output: 'output_sales_tax', input: null, rcm: null }
  }; /* sales tax is single-stage: no input credit — tax paid on a purchase is part of its cost (A2, v1.58.0) */

  /** setOff({ output, input }, minor) → { utilised: [], payable, carried } — sales tax is single-stage: NO input credit (resale exemption certificates instead), the whole output is payable ⚠ */
  function setOff(o, minor) {
    return KIT.noCreditSetOff(o, minor, {
      head: 'stax',
      negative: 'A sales tax balance is never negative here — pass the credit balance of Output sales tax.'
    });
  }
  const EVENT_ALIASES = {};
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: sales tax has no input credit, the whole amount collected is payable.',
    payHeadUnknown: 'A sales tax payment is one head — stax.',
    rcmHeadUnknown: 'Reverse-charge sales tax is one head — stax.',
    paymentEmpty: 'A sales tax payment needs the stax head with an amount.',
    paymentRef: {
      label: 'Payment reference',
      ask: 'Which payment? Give the state revenue department confirmation number.',
      hint: 'The state payment confirmation number',
      narration: 'Sales tax payment'
    },
    setOffNarration: 'Sales tax (no input credit)',
    rcmNotBuilt: { stax: 'Reverse charge is not built in this pack yet — post it as a manual entry.' }
  };

  /* ── the STATE sales and use tax return — frequency set by the state (monthly · quarterly · annual), due commonly the 20th of the month after the period (varies by state) ⚠ ── */
  const MONTHS_ = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const STAX_LABELS = { gross_sales: 'Gross sales', taxable_sales: 'Taxable sales', tax_collected: 'Sales tax collected' };
  const STEP_MONTHS = { monthly: 1, quarterly: 3, annual: 12 };
  function periods(o) {
    var x = o || {},
      y = parseInt(String(x.year || x.fy || ''), 10),
      f = String(x.frequency || 'quarterly').toLowerCase();
    if (!(y > 0)) throw refuse_('Sales tax periods need the year they start in (year: 2026).');
    if (!Object.prototype.hasOwnProperty.call(STEP_MONTHS, f)) throw refuse_('A sales tax return is monthly, quarterly or annual, as the state sets it.');
    var step = STEP_MONTHS[f],
      out = [];
    for (var count = 1; count <= 12; count += step) {
      var b = count + step - 1,
        d = b + 1,
        yd = y + (d > 12 ? 1 : 0),
        md = ((d - 1) % 12) + 1;
      out.push({
        period: y + '-' + pad2_(count) + '/' + y + '-' + pad2_(b),
        label: step === 1 ? MONTHS_[count - 1] + ' ' + y : step === 12 ? String(y) : MONTHS_[count - 1] + '–' + MONTHS_[b - 1] + ' ' + y,
        frequency: f,
        start: ymd_(y, count, 1),
        end: ymd_(y, b, lastDay_(y, b)),
        due: ymd_(yd, md, 20),
        due_rule: 'commonly the 20th of the month after the period; varies by state ⚠'
      });
    }
    return out;
  }
  function net_(rows, role, side) {
    return (rows || [])
      .filter(function (item) {
        return item.role === role;
      })
      .reduce(function (total, item) {
        var d = KIT.int(item.dr_minor, role, 'cents'),
          c = KIT.int(item.cr_minor, role, 'cents');
        return total + (side === 'cr' ? c - d : d - c);
      }, 0);
  }
  /** buildReturn(pack, period, movements) → the state return in returnFor's ONE screen shape: gross sales, taxable sales, tax collected; payable = collected */
  function buildReturn(pack, period, movements) {
    var rows = movements || [],
      gross = net_(rows, 'sales', 'cr') - net_(rows, 'sales_returns', 'dr'),
      col = net_(rows, 'output_sales_tax', 'cr'),
      R = pack.returns;
    var boxes = [
      KIT.returnRow('gross_sales', STAX_LABELS.gross_sales, gross, null, [], null),
      KIT.returnRow(
        'taxable_sales',
        STAX_LABELS.taxable_sales,
        gross,
        null,
        [],
        'exempt and resale sales are not split from taxable sales yet — adjust on the state form'
      ),
      KIT.returnRow('tax_collected', STAX_LABELS.tax_collected, null, col, [], null)
    ];
    return {
      ok: true,
      pack: pack.id,
      form: R.id,
      name: R.name,
      short: R.short,
      authority: R.authority,
      portal: R.portal,
      period: period,
      currency: pack.currency,
      columns: ['amount', 'tax'],
      boxes: boxes,
      payable_minor: Math.max(0, col),
      refund_minor: 0,
      net_minor: col,
      notes: ['Sales tax has no input credit: the whole tax collected is payable.', 'Each state has its own form and due date; this is the common shape.'],
      cite: 'state sales and use tax return ⚠',
      detail: { gross: gross, collected: col }
    };
  }

  /** depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — straight-line over the life, pro rata by days, never below nil (ASC 360-10) */
  function depreciationCompute(rows, base, ctx) {
    var c = rows[0].c,
      diy = ctx.diy,
      rate = Math.round(10000 / c.life) / 100;
    var entries = rows.map(function (item) {
      if (item.cost === null && item.wdv === null) throw refuse_('Depreciation needs the cost or the opening value of asset ' + item.id + '.');
      var open = item.wdv !== null && item.wdv !== undefined ? item.wdv : item.cost,
        cost = item.cost !== null && item.cost !== undefined ? item.cost : open;
      var ch = Math.min((cost * item.days) / diy / c.life, Math.max(0, open));
      return Math.round(Number(ch.toPrecision(15)));
    });
    return {
      total: entries.reduce(function (total, item) {
        return total + item;
      }, 0),
      rate: rate,
      per: entries
    };
  }

  const list = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  const PRESENTATION = {
    lines: LINES,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES[key] ? LINES[key].label : null });
    },
    taxNetting: [
      {
        output: 'output_sales_tax',
        input: null,
        creditRole: 'stax_recoverable',
        payableRole: 'stax_payable',
        creditName: 'Sales tax recoverable',
        payableName: 'Sales tax payable'
      }
    ],
    creditLine: 'other_current_assets',
    payableLine: 'tax_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_trader', 'partnership'],
    ageing: { receivable: list, payable: list },
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the groups the core reads by KIND, and how a payment mode lands — ACH, check and Zelle land in the bank (no UPI outside India) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card', ach: 'bank', check: 'bank', zelle: 'bank' },
    kinds: {
      tax: 'tax_liabilities',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };
  /** the words a refusal quotes — ASC 330 Inventory (the cost formulas the pack cites are IAS 2's wording) */
  const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* bank statements: the amount prefixes and the whole words a narration uses — USD; no preset until checked against a real file */
  const BANK = {
    amountPrefixes: ['usd'],
    minorUnit: 'minor units',
    presets: {},
    keywords: {
      default: {
        charges: ['CHARGES', 'FEE', 'FEES'],
        interest: ['INTEREST'],
        atm: ['ATM', 'WITHDRAWAL'],
        cash_deposit: ['CASH DEPOSIT'],
        cheque_return: ['RETURNED', 'REVERSAL'],
        transfer: ['TRANSFER']
      }
    }
  };

  /** the fiscal year — the calendar year is the default (many states and the IRS accept any year end) ⚠; a shop whose year starts elsewhere says so in its own books setting; the REGISTERED pack carries only fiscalYear */
  const FISCAL_YEAR = { startMonth: 1, label: 'single' };

  /** ⭐ THE PACK — the regulation contract (regulation.js) in one object; `sch3` is the contract's NAME for the statement-line table */
  const PACK = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    slip: Object.freeze({
      'langs': ['en'],
      'titles': { 'tax': { 'en': 'Receipt' }, 'plain': { 'en': 'Receipt' } },
      'cite': 'no federal invoice title; state law varies ⚠'
    }),
    id: 'US',
    version: '1.0.0',
    name: 'United States · Sales tax',
    verified: false,
    country: 'US',
    basis: 'US GAAP statement lines · ASC 360 straight-line · state sales and use tax return',
    currency: 'USD',
    sch3: LINES,
    groups: GROUPS,
    ledgers: LEDGERS,
    expense_classes: EXPENSE_CLASSES,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES,
    asset_classes: ASSET_CLASSES,
    entity_bases: ENTITY_BASES,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    depreciation: { assetClasses: ASSET_CLASSES, entityBases: ENTITY_BASES, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    voucherSeries: VOUCHER_SERIES,
    manualSeries: MANUAL_SERIES,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX,
    /* the country's own rule functions (none is called by the core; the api / web read them by name) */
    supplyKindOf: supplyKindOf,
    /* ⭐ THE STANDARD MEMBERS (runbook §2 E3; CBCountry reads them — no caller names this country) */
    taxId: {
      name: 'EIN',
      hint: '12-3456789',
      check: function (v) {
        var s = String(v == null ? '' : v)
          .trim()
          .replace(/\s+/g, '');
        var m = /^(\d{2})-?(\d{7})$/.exec(s);
        if (m) return { ok: true, value: m[1] + '-' + m[2], why: null };
        return { ok: false, value: s, why: 'An EIN looks like 12-3456789 (2 digits, a dash, 7 digits).' };
      }
    },
    returns: {
      id: 'STATE-ST',
      name: 'State sales and use tax return',
      short: 'Sales tax return',
      authority: 'State revenue department',
      portal: 'the state tax portal',
      frequencies: ['monthly', 'quarterly', 'annual'],
      labels: STAX_LABELS,
      periods: periods,
      build: buildReturn,
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no sales tax kind',
        kinds: ['taxable', 'exempt', 'resale'],
        boxes: [],
        ask: 'Is this sale taxable, exempt or a sale for resale?',
        why: 'A sale at 0% that names no kind stays on Sales (4000); the state return does not split it by kind yet. We never assume exempt or resale (a resale needs a certificate).',
        cite: 'State sales and use tax law (each state sets its own exemptions)'
      })
    },
    locale: { format: 'en-US', langs: ['en'] },
    timeZones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'],
    retentionYears: 4,
    records: { years: { standard: 4 }, cite: 'IRS employment-tax records 4 years; many states 3–4 years ⚠' },
    invoice: {
      requiredLines: ['trade_name', 'address'],
      cite: 'A US receipt need not show a tax ID, so no tax_id line is required; state rules for sales-tax lines differ ⚠'
    },
    connectors: [
      { id: 'quickbooks', name: 'QuickBooks Online', fits: 'none' },
      { id: 'xero', name: 'Xero', fits: 'none' },
      { id: 'sage', name: 'Sage', fits: 'none' }
    ],
    numbering: { default: { dating: 'fy', resets: 'never', dayRollHour: 0 }, law: 'none_found' },
    words: { taxName: 'Sales tax', registration: 'Sales tax permit', returnShort: 'Sales tax return', taxId: 'EIN', postcode: 'ZIP code', region: 'State' },
    payments: ['cash', 'card', 'ach', 'check', 'zelle'],
    scope: {
      out: {
        'tax.rcm': 'use tax on out-of-state purchases is a later round',
        'tax.supply': "local (county/city) rates and sourcing rules are the shop's own combined-rate setting",
        depreciation: 'MACRS tax depreciation is out of scope',
        einvoice: 'no national e-invoicing exists',
        payroll: 'payroll is out of scope'
      },
      partial: {
        returns: 'every state has its own form, frequency and due date; the pack builds a generic state return',
        taxId: 'a state sales-tax permit number has no common format; only the EIN is checked',
        'tax.rates': 'state BASE rates only, local rates add'
      }
    }
  };

  const EXPORTS = PACK;

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegUS. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegUS = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.110.0 · reg-jp · sha256 5d270cbe1ad8aa441adc23168bbd86e0bd6231ead10ce8587b64793d912fb9d0 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-jp. Edited ONLY in chitbridge-engines/src/reg-jp.js; every platform adopts a released version of it. */
(function (root) {
  'use strict';
  /* the shared country helpers (R1) — src/pack-kit.js, loaded before this pack */
  var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
  var refuse_ = KIT.refuse,
    pad2_ = KIT.pad2,
    ymd_ = KIT.ymd,
    lastDay_ = KIT.lastDay;
  // @stage poc
  // @stage-note [BOOKS · REGULATION PACK] Japan · Consumption tax: the chart of accounts, the statement lines, consumption tax as data, and the country's own rule functions.
  // @stage-note Scaffolded by tools/new-pack.cjs from packs/TEMPLATE.md — DATA first, small rule functions beside it; the SHAPE of reg-au / reg-ae, not their content.
  /**
   * reg-jp.js — THE JAPAN · CONSUMPTION TAX REGULATION PACK.
   *
   * ⭐ HOW THIS PACK IS MADE AND CHANGED: C:/dev/docs/15-tax-and-country-packs/RUNBOOK-ADD-A-COUNTRY.md (the steps, in order, and what each proves).
   *   Facts first (runbook §1, one file per country beside the runbook, every line cited); a caller never names this country — it asks
   *   CBCountry (src/country.js) for the standard members below (taxId · returns · invoice · connectors · numbering · words).
   *
   * Built from C:/dev/docs/15-tax-and-country-packs/COUNTRY-JP-FACTS.md (2026-10-16) — from knowledge, every ⚠ there is UNVERIFIED against the National Tax Agency (nta.go.jp).
   * Consumption tax is VAT-like (input credit), standard 10% / reduced 8% / export 0%; JPY has NO minor unit (whole yen). The scheme code is JCT (head `jct`).
   * ⚠️ `verified: false` until a local accountant has read it.
   * ⚠️ WHAT THE PACK LEAVES OUT (what the research marked "not found in an official source") — listed, never guessed: the simplified (simplified-taxation) scheme and the 80% transitional input credit for non-qualified invoices; interim returns and their amounts by size; local consumption tax (the 2.2 of the 10 points is collected as a share, not a second tax); reverse charge on imported electronic services; the T-number check digit for individuals; J-GAAP statement forms beyond line wording; tax depreciation (statutory useful lives).
   *
   * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
   *
   * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
   */

  /* ── the statement lines — 'bs' | 'pl' — J-GAAP (ASBJ) line wording ⚠ ── */
  const LINES = {
    ppe: { st: 'bs', side: 'assets', label: 'Property, plant and equipment' },
    investments: { st: 'bs', side: 'assets', label: 'Investments' },
    inventories: { st: 'bs', side: 'assets', label: 'Merchandise and finished goods' },
    trade_receivables: { st: 'bs', side: 'assets', label: 'Notes and accounts receivable - trade' },
    cash: { st: 'bs', side: 'assets', label: 'Cash and deposits' },
    other_current_assets: { st: 'bs', side: 'assets', label: 'Other current assets' },
    equity: { st: 'bs', side: 'equity', label: "Capital stock / Owner's equity" },
    retained_earnings: { st: 'bs', side: 'equity', label: 'Retained earnings' },
    borrowings: { st: 'bs', side: 'liabilities', label: 'Borrowings' },
    trade_payables: { st: 'bs', side: 'liabilities', label: 'Notes and accounts payable - trade' },
    tax_liabilities: { st: 'bs', side: 'liabilities', label: 'Consumption tax and other tax liabilities' },
    other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities' },
    provisions: { st: 'bs', side: 'liabilities', label: 'Provisions' },
    suspense: { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
    revenue: { st: 'pl', side: 'income', label: 'Net sales' },
    other_income: { st: 'pl', side: 'income', label: 'Non-operating income' },
    cost_of_sales: { st: 'pl', side: 'expense', label: 'Cost of sales' },
    changes_inventories: { st: 'pl', side: 'expense', label: 'Changes in inventories' },
    employee_benefits: { st: 'pl', side: 'expense', label: 'Employee benefits expense' },
    finance_costs: { st: 'pl', side: 'expense', label: 'Interest expenses' },
    depreciation: { st: 'pl', side: 'expense', label: 'Depreciation and amortisation expense' },
    other_expenses: { st: 'pl', side: 'expense', label: 'Selling, general and administrative expenses' }
  };

  /* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) ── */
  const GROUPS = [
    { code: 'equity', name: 'Equity', type: 'personal', nature: 'equity', side: 'cr', parent: null, range: [3000, 3199], line: 'equity' },
    {
      code: 'current_assets',
      name: 'Current assets',
      type: 'real',
      nature: 'asset',
      side: 'dr',
      parent: null,
      range: [1800, 1899],
      line: 'other_current_assets'
    },
    {
      code: 'current_liabilities',
      name: 'Current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2400, 2899],
      line: 'other_current_liabilities'
    },
    { code: 'non_current_assets', name: 'Non-current assets', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1000, 1099], line: 'ppe' },
    { code: 'investments', name: 'Investments', type: 'real', nature: 'asset', side: 'dr', parent: null, range: [1100, 1199], line: 'investments' },
    {
      code: 'non_current_liabilities',
      name: 'Non-current liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: null,
      range: [2030, 2099],
      line: 'borrowings'
    },
    { code: 'suspense', name: 'Suspense', type: 'personal', nature: 'liability', side: 'cr', parent: null, range: [2900, 2999], line: 'suspense' },
    { code: 'cost_of_sales', name: 'Cost of sales', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5100, 5999], line: 'cost_of_sales' },
    { code: 'other_income', name: 'Other income', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4200, 4999], line: 'other_income' },
    {
      code: 'operating_expenses',
      name: 'Operating expenses',
      type: 'nominal',
      nature: 'expense',
      side: 'dr',
      parent: null,
      range: [6000, 6999],
      line: 'other_expenses'
    },
    { code: 'purchases', name: 'Purchases', type: 'nominal', nature: 'expense', side: 'dr', parent: null, range: [5000, 5099], line: 'cost_of_sales' },
    { code: 'sales', name: 'Revenue', type: 'nominal', nature: 'income', side: 'cr', parent: null, range: [4000, 4199], line: 'revenue' },
    { code: 'bank_accounts', name: 'Bank accounts', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1500, 1599], line: 'cash' },
    {
      code: 'bank_overdraft',
      name: 'Bank overdraft',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2020, 2029],
      line: 'borrowings',
      term: 'current' /* repayable on demand, so current, as reg-au (AASB 101.69) and reg-ae (IAS 1.69) carry it; this pack's own standard is not yet read (verified:false); VERIFY-TAX-01 row 33 */
    },
    { code: 'cash_on_hand', name: 'Cash on hand', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1400, 1499], line: 'cash' },
    {
      code: 'tax_liabilities',
      name: 'Consumption tax and tax liabilities',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2200, 2299],
      line: 'tax_liabilities'
    },
    {
      code: 'advances',
      name: 'Advances and prepayments',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1700, 1799],
      line: 'other_current_assets'
    },
    {
      code: 'provisions',
      name: 'Provisions',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2300, 2399],
      line: 'provisions'
    },
    {
      code: 'retained_earnings',
      name: 'Retained earnings',
      type: 'personal',
      nature: 'equity',
      side: 'cr',
      parent: 'equity',
      range: [3200, 3999],
      line: 'retained_earnings'
    },
    {
      code: 'loans',
      name: 'Loans',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'non_current_liabilities',
      range: [2000, 2019],
      line: 'borrowings'
    },
    { code: 'inventory', name: 'Inventory', type: 'real', nature: 'asset', side: 'dr', parent: 'current_assets', range: [1200, 1299], line: 'inventories' },
    {
      code: 'trade_creditors',
      name: 'Trade payables',
      type: 'personal',
      nature: 'liability',
      side: 'cr',
      parent: 'current_liabilities',
      range: [2100, 2199],
      line: 'trade_payables'
    },
    {
      code: 'trade_debtors',
      name: 'Trade receivables',
      type: 'personal',
      nature: 'asset',
      side: 'dr',
      parent: 'current_assets',
      range: [1300, 1399],
      line: 'trade_receivables'
    }
  ];

  /** ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, the tax ledgers */
  const LEDGERS = [
    { role: 'stock', code: '1200', name: 'Inventory on hand', group: 'inventory' },
    { role: 'ppe_plant', code: '1020', name: 'Plant and equipment', group: 'non_current_assets' },
    { role: 'accdep_plant', code: '1021', name: 'Accumulated depreciation — plant and equipment', group: 'non_current_assets' },
    { role: 'ppe_furniture', code: '1030', name: 'Furniture and fittings', group: 'non_current_assets' },
    { role: 'accdep_furniture', code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
    { role: 'ppe_computers', code: '1060', name: 'Computers', group: 'non_current_assets' },
    { role: 'accdep_computers', code: '1061', name: 'Accumulated depreciation — computers', group: 'non_current_assets' },
    { role: 'debtors', code: '1300', name: 'Customers (Trade receivables)', group: 'trade_debtors' },
    { role: 'cash', code: '1400', name: 'Cash on hand', group: 'cash_on_hand' },
    { role: 'bank', code: '1500', name: 'Business bank account', group: 'bank_accounts' },
    { role: 'card', code: '1520', name: 'Card settlements', group: 'bank_accounts' },
    { role: 'prepaid_expenses', code: '1810', name: 'Prepayments', group: 'current_assets' },
    { role: 'accrued_income', code: '1820', name: 'Accrued income', group: 'current_assets' },
    { role: 'supplier_advance', code: '1700', name: 'Advances to suppliers', group: 'advances' },
    { role: 'creditors', code: '2100', name: 'Suppliers (Trade payables)', group: 'trade_creditors' },
    { role: 'secured_loan', code: '2000', name: 'Secured loans', group: 'loans' },
    { role: 'unsecured_loan', code: '2010', name: 'Unsecured loans', group: 'loans' },
    { role: 'bank_od', code: '2020', name: 'Bank overdraft', group: 'bank_overdraft' },
    /* output and input consumption tax of the one head (Consumption Tax Act: tax on sales, credit for tax on purchases) ⚠ */
    { role: 'output_consumption_tax', code: '2200', name: 'Output consumption tax', group: 'tax_liabilities' },
    { role: 'input_consumption_tax', code: '2210', name: 'Input consumption tax', group: 'tax_liabilities' },
    { role: 'customer_advance', code: '2400', name: 'Customer deposits (advances)', group: 'current_liabilities' },
    { role: 'accrued_expenses', code: '2410', name: 'Accrued expenses', group: 'current_liabilities' },
    { role: 'wages_payable', code: '2420', name: 'Wages and salaries payable', group: 'current_liabilities' },
    { role: 'income_in_advance', code: '2430', name: 'Income received in advance', group: 'current_liabilities' },
    { role: 'suspense', code: '2900', name: 'Suspense', group: 'suspense' },
    { role: 'capital', code: '3000', name: "Owner's capital / Share capital", group: 'equity' },
    { role: 'drawings', code: '3100', name: 'Drawings', group: 'equity' },
    { role: 'retained', code: '3900', name: 'Retained earnings', group: 'retained_earnings' },
    { role: 'sales', code: '4000', name: 'Sales', group: 'sales' },
    { role: 'sales_returns', code: '4090', name: 'Sales returns and allowances', group: 'sales' },
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'gain_on_disposal', code: '4250', name: 'Gain on disposal of assets', group: 'other_income' },
    { role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' },
    { role: 'purchase_returns', code: '5090', name: 'Purchase returns', group: 'purchases' },
    { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories', group: 'purchases', line: 'changes_inventories' },
    { role: 'discount_allowed', code: '6800', name: 'Discounts allowed', group: 'operating_expenses' },
    { role: 'bad_debts', code: '6850', name: 'Bad debts written off', group: 'operating_expenses' },
    { role: 'depreciation', code: '6200', name: 'Depreciation', group: 'operating_expenses', line: 'depreciation' },
    { role: 'loss_on_disposal', code: '6210', name: 'Loss on disposal of assets', group: 'operating_expenses' },
    { role: 'round_off', code: '6900', name: 'Rounding', group: 'operating_expenses' }
  ];

  /** what a shop pays for that is not stock — the common classes (policy) */
  const EXPENSE_CLASSES = [
    { role: 'wages', code: '6015', name: 'Wages', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'rent', code: '6010', name: 'Rent', group: 'operating_expenses' },
    { role: 'salary', code: '6020', name: 'Salaries', group: 'operating_expenses', line: 'employee_benefits' },
    { role: 'electricity', code: '6030', name: 'Electricity and water', group: 'operating_expenses' },
    { role: 'telephone', code: '6040', name: 'Telephone and internet', group: 'operating_expenses' },
    { role: 'transport', code: '6050', name: 'Freight and delivery', group: 'operating_expenses' },
    { role: 'repairs', code: '6060', name: 'Repairs and maintenance', group: 'operating_expenses' },
    { role: 'bank_charges', code: '6090', name: 'Bank and merchant fees', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'professional', code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
    { role: 'insurance', code: '6140', name: 'Insurance', group: 'operating_expenses' },
    { role: 'interest_paid', code: '6150', name: 'Interest paid', group: 'operating_expenses', line: 'finance_costs' },
    { role: 'sundry_expense', code: '6190', name: 'Sundry expenses', group: 'operating_expenses' }
  ];
  /** money that comes in and is not a sale. interest_received IS the ledger 4200. */
  const INCOME_CLASSES = [
    { role: 'interest_received', code: '4200', name: 'Interest received', group: 'other_income' },
    { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
    { role: 'discount_received', code: '4230', name: 'Discounts received', group: 'other_income' },
    { role: 'sundry_income', code: '4290', name: 'Sundry income', group: 'other_income' }
  ];

  /** ⭐ DEPRECIATION AS DATA — book depreciation: straight-line over a POLICY life (J-GAAP); the statutory tax useful lives are out of scope */
  const ASSET_CLASSES = [
    { class: 'plant', cost_role: 'ppe_plant', acc_role: 'accdep_plant', life: 10, policy: true, cite: 'J-GAAP, entity policy life (straight-line)' },
    { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 5, policy: true, cite: 'J-GAAP, entity policy life (straight-line)' },
    { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', life: 3, policy: true, cite: 'J-GAAP, entity policy life (straight-line)' }
  ];
  const ENTITY_BASES = {
    company: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    sole_trader: { basis: 'straight_line', methods: ['slm'], prorata: 'days' },
    partnership: { basis: 'straight_line', methods: ['slm'], prorata: 'days' }
  };

  /* ── the tax pack (the object tax-packs.PACKS.JP is) — every number from COUNTRY-JP-FACTS.md (⚠ = unverified) ── */
  const TAX = Object.freeze({
    country: 'JP',
    scheme: 'JCT',
    supply: 'border' /* one country-wide head; no state split */,
    rates: Object.freeze([0, 8, 10]) /* Consumption Tax Act: 10% standard (7.8 national + 2.2 local), 8% reduced (from 1 Oct 2019), 0% export ⚠ */,
    standard_rate: 10 /* Consumption Tax Act ⚠ */,
    invoice_round_to: 1 /* JPY has NO minor unit: a total is a whole yen; the fraction rule (round · floor · ceil) is the business's own per invoice per rate ⚠ */,
    prices_include_tax: true /* v1.65.0: the shelf price convention — total-price display, tax included (Consumption Tax Act art. 63) ⚠ */,
    idName: 'Registration number (T-number)',
    supplyKinds: Object.freeze({
      standard: Object.freeze({
        id: 'standard',
        name: 'Standard-rated supply (10%)',
        rate: 10,
        credit: true,
        box: 'taxable',
        why: 'Consumption tax at the standard rate of 10%.',
        cite: 'Consumption Tax Act ⚠'
      }),
      reduced: Object.freeze({
        id: 'reduced',
        name: 'Reduced-rate supply (8%)',
        rate: 8,
        credit: true,
        box: 'taxable',
        why: 'Reduced rate of 8%: food and drink (not alcohol, not dining in) and newspapers by subscription — marked on a qualified invoice.',
        cite: 'Consumption Tax Act, reduced rate ⚠'
      }),
      export: Object.freeze({
        id: 'export',
        name: 'Export (0%)',
        rate: 0,
        credit: true,
        box: 'export',
        why: 'Exempt from consumption tax as an export (zero-rated: the input credit is kept).',
        cite: 'Consumption Tax Act, export exemption ⚠'
      }),
      exempt: Object.freeze({
        id: 'exempt',
        name: 'Exempt supply',
        rate: 0,
        credit: false,
        box: 'exempt',
        why: 'Non-taxable: land, financial services, medical care, education.',
        cite: 'Consumption Tax Act, non-taxable transactions ⚠'
      })
    }),
    registration: Object.freeze({
      mandatory_minor: 10000000,
      voluntary_minor: 0,
      lookback_months: 24,
      cite: 'Taxable once taxable sales in the base period (two years before) exceed ¥10 million; a qualified-invoice issuer registers voluntarily ⚠'
    }),
    taxInvoice: Object.freeze({
      simplified_upto_minor: null,
      within_days: null,
      qualified_from: '2023-10-01',
      cite: 'Qualified Invoice System (from 1 Oct 2023): issuer name and registration number, date, items (reduced-rate items marked), totals and tax per rate ⚠'
    }),
    source: 'Consumption Tax Act · National Tax Agency guides — from COUNTRY-JP-FACTS.md, NOT yet read against nta.go.jp (verified:false)'
  });

  /** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), standard when it names none, null when it names one the pack does not know */
  function supplyKindOf(line) {
    var l = line || {},
      k = String(l.supply_kind || l.tax_kind || 'standard')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(TAX.supplyKinds, k) ? TAX.supplyKinds[k] : null;
  }

  /** voucher series — the same standard prefixes as every pack (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry */
  const VOUCHER_SERIES = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
  const MANUAL_SERIES = 'MJ';

  /** accountExtras(row, group, pack) → the fields of a chart account that are this country's own: the group's name, the statement line, its label and statement */
  function accountExtras(r, g, pack) {
    return KIT.lineExtras(r, g, pack || PACK);
  }

  /** ⭐ THE TAX HEADS: ONE — `jct` (consumption tax); no reverse-charge ledger until the round that builds it (the core refuses reverse charge by name) */
  const TAX_HEADS = ['jct'];
  const TAX_LEDGERS = { jct: { output: 'output_consumption_tax', input: 'input_consumption_tax', rcm: null } };

  /** setOff({ output, input }, minor) → { utilised, payable, carried, refund } — ONE head: input tax against output tax; an excess of input tax is REFUNDED (National Tax Agency) ⚠ */
  function setOff(o, minor) {
    return KIT.singleHeadSetOff(o, minor, {
      head: 'jct',
      leftover: 'refund',
      negative:
        'A consumption tax balance is never negative here — pass the credit balance of Output Consumption tax and the debit balance of Input consumption tax.'
    });
  }
  const EVENT_ALIASES = {};
  const MESSAGES = {
    nothingToSetOff: 'Nothing to set off: no Input consumption tax meets Output consumption tax this period.',
    payHeadUnknown: 'A consumption tax payment is one head — jct.',
    rcmHeadUnknown: 'Reverse-charge consumption tax is one head — jct.',
    paymentEmpty: 'A consumption tax payment needs the jct head with an amount.',
    paymentRef: {
      label: 'Payment reference',
      ask: 'Which payment? Give the National Tax Agency payment reference (bank transfer or e-Tax).',
      hint: 'The National Tax Agency payment reference',
      narration: 'Consumption tax payment'
    },
    setOffNarration: 'Consumption tax set-off',
    rcmNotBuilt: { jct: 'Reverse charge is not built in this pack yet — post it as a manual entry.' }
  };

  /* ── the consumption tax return — ANNUAL, for the fiscal year; due two months after its end (interim returns by size ⚠ are not built). The year starts at o.startMonth (default April, as many Japanese companies) ── */
  const JCT_LABELS = {
    taxable_sales: 'Taxable sales',
    output_tax: 'Consumption tax on sales',
    input_tax: 'Consumption tax on purchases',
    net: 'Tax to pay / refund'
  };
  function periods(o) {
    var x = o || {},
      y = parseInt(String(x.year || x.fy || ''), 10),
      m0 = x.startMonth == null ? FISCAL_YEAR.startMonth : parseInt(String(x.startMonth), 10);
    if (!(y > 0)) throw refuse_('The consumption tax year needs the year it starts in (year: 2026).');
    if (!(m0 >= 1 && m0 <= 12)) throw refuse_('The first month of the fiscal year is 1–12.');
    var b = m0 + 11,
      ye = y + Math.floor((b - 1) / 12),
      me = ((b - 1) % 12) + 1,
      d = b + 2,
      yd = y + Math.floor((d - 1) / 12),
      md = ((d - 1) % 12) + 1;
    return [
      {
        period: y + '-' + pad2_(m0) + '/' + ye + '-' + pad2_(me),
        label: 'FY ' + (m0 === 1 ? String(y) : y + '/' + ye),
        frequency: 'annual',
        start: ymd_(y, m0, 1),
        end: ymd_(ye, me, lastDay_(ye, me)),
        due: ymd_(yd, md, lastDay_(yd, md)),
        due_rule: 'two months after the end of the fiscal year (National Tax Agency) ⚠'
      }
    ];
  }
  function net_(rows, role, side) {
    return KIT.netOf(rows, role, side, 'yen');
  }
  /** buildReturn(pack, period, movements) → the return in returnFor's ONE screen shape: taxable sales, output tax, input tax, net (positive pays, negative is refunded) */
  function buildReturn(pack, period, movements) {
    var rows = movements || [],
      sales = net_(rows, 'sales', 'cr') - net_(rows, 'sales_returns', 'dr'),
      out = net_(rows, 'output_consumption_tax', 'cr'),
      inp = net_(rows, 'input_consumption_tax', 'dr'),
      net = out - inp,
      R = pack.returns;
    var boxes = [
      KIT.returnRow('taxable_sales', JCT_LABELS.taxable_sales, sales, null, [], 'not split by rate or export yet — enter the split on e-Tax'),
      KIT.returnRow('output_tax', JCT_LABELS.output_tax, null, out, [], null),
      KIT.returnRow('input_tax', JCT_LABELS.input_tax, null, inp, [], null),
      KIT.returnRow('net', JCT_LABELS.net, null, net, [], null)
    ];
    return {
      ok: true,
      pack: pack.id,
      form: R.id,
      name: R.name,
      short: R.short,
      authority: R.authority,
      portal: R.portal,
      period: period,
      currency: pack.currency,
      columns: ['amount', 'tax'],
      boxes: boxes,
      payable_minor: Math.max(0, net),
      refund_minor: Math.max(0, -net),
      net_minor: net,
      notes: ['Amounts are whole yen.', 'Only the annual return is built; interim returns by size are not.'],
      cite: 'Consumption tax return (National Tax Agency) ⚠',
      detail: { sales: sales, output: out, input: inp }
    };
  }

  /** depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — straight-line over the life, pro rata by days, never below nil (J-GAAP) */
  function depreciationCompute(rows, base, ctx) {
    return KIT.straightLine(rows, ctx);
  }

  const list = [
    ['not_due', null],
    ['lt_1m', [0, 1]],
    ['m1_2', [1, 2]],
    ['m2_3', [2, 3]],
    ['gt_3m', [3, null]]
  ];
  const PRESENTATION = {
    lines: LINES,
    lineOf: function (a) {
      return a.line;
    },
    labelOf: function (a) {
      return a.line_label;
    },
    placed: function (a, key) {
      return Object.assign({}, a, { line: key, line_label: LINES[key] ? LINES[key].label : null });
    },
    taxNetting: [
      {
        output: 'output_consumption_tax',
        input: 'input_consumption_tax',
        creditRole: 'jct_recoverable',
        payableRole: 'jct_payable',
        creditName: 'Consumption tax recoverable',
        payableName: 'Consumption tax payable'
      }
    ],
    creditLine: 'other_current_assets',
    payableLine: 'tax_liabilities',
    profitLine: 'retained_earnings',
    ownerCapitalBases: ['sole_trader', 'partnership'],
    ageing: { receivable: list, payable: list },
    labels: {
      advancesFromCustomers: 'Customer deposits',
      advancesToSuppliers: 'Advances to suppliers',
      profitToDate: 'Profit for the year to date',
      profitLine: 'Retained earnings',
      openingCapital: 'Opening capital',
      netProfitToDate: 'Add: Net profit for the year to date',
      netLossToDate: 'Less: Net loss for the year to date',
      drawings: 'Less: Drawings',
      capitalAccount: "Owner's equity",
      openingStock: 'Opening inventory',
      closingStock: 'Closing inventory'
    }
  };
  /** the groups the core reads by KIND, and how a payment mode lands — IC e-money settles on card, PayPay and bank transfer in the bank (no UPI outside India) */
  const CHART = {
    paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card', ic: 'card', paypay: 'bank' },
    kinds: {
      tax: 'tax_liabilities',
      stock: 'inventory',
      cash: 'cash_on_hand',
      bank: 'bank_accounts',
      loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
      sales: 'sales',
      purchases: 'purchases',
      directIncome: 'sales',
      directExpense: 'cost_of_sales',
      indirectIncome: 'other_income',
      indirectExpense: 'operating_expenses'
    }
  };
  /** the words a refusal quotes — ASBJ Statement No. 9 (inventories; the pack cites the IAS 2 wording) */
  const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
  function accrualPayableFor(a) {
    return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses';
  }

  /* bank statements: the amount prefixes and the whole words a narration uses — JPY / yen (no minor unit); no preset until checked against a real file */
  const BANK = {
    amountPrefixes: ['jpy', 'yen'],
    minorUnit: 'minor units',
    presets: {},
    keywords: {
      default: {
        charges: ['CHARGES', 'FEE', 'FEES'],
        interest: ['INTEREST'],
        atm: ['ATM', 'WITHDRAWAL'],
        cash_deposit: ['CASH DEPOSIT'],
        cheque_return: ['RETURNED', 'REVERSAL'],
        transfer: ['TRANSFER']
      }
    }
  };

  /** the fiscal year — April to March is common (many Japanese companies) but the company sets its own ⚠; a shop whose year starts elsewhere says so in its own books setting; the REGISTERED pack carries only fiscalYear */
  const FISCAL_YEAR = { startMonth: 4, label: 'split' };

  /** ⭐ THE PACK — the regulation contract (regulation.js) in one object; `sch3` is the contract's NAME for the statement-line table */
  /**
   * ⭐ taxInvoice(total_minor, { buyer_registered? }) → what the document must be (v1.65.0). With a registered buyer the answer is the full qualified invoice (kind 'qualified', buyer named). A retailer's counter issues a SIMPLIFIED qualified
   * invoice (適格簡易請求書, Consumption Tax Act art. 57-4(2)): the issuer's name and T-number, the date, the items with the reduced-rate (8%) ones
   * marked, the total of each rate, and the tax of each rate (or the rate). No buyer name. ⚠ pack not yet read by a local accountant.
   */
  function taxInvoice(totalMinor, opt) {
    var t = TAX.taxInvoice;
    /* VERIFY-TAX-01 row 22: a buyer who is a registered business takes the FULL qualified invoice (適格請求書, CTA art. 57-4(1)): the same particulars plus the RECIPIENT's name. The simplified slip (57-4(2)) is for a retail counter's anonymous sale. ⚠ pack not yet read by a local accountant */
    if (opt && opt.buyer_registered === true)
      return {
        required: true,
        kind: 'qualified',
        buyer_identity: true,
        per_rate: true,
        reduced_mark: true,
        within_days: null,
        must: [
          "the issuer's name and registration number (T-number)",
          'the date of the transaction',
          'the items, the reduced-rate (8%) ones marked',
          'the total of each tax rate',
          'the consumption tax of each rate',
          "the name of the buyer (the recipient)"
        ],
        cite: t.cite
      };
    return {
      required: true,
      kind: 'simplified_qualified',
      buyer_identity: false,
      per_rate: true,
      reduced_mark: true,
      within_days: null,
      must: [
        "the issuer's name and registration number (T-number)",
        'the date of the transaction',
        'the items, the reduced-rate (8%) ones marked',
        'the total of each tax rate',
        'the consumption tax of each rate, or the rate'
      ],
      cite: t.cite
    };
  }

  const PACK = {
    /* v1.65.0: the counter slip's titles in the shop's languages (first = the main line); the till reads them, never types a country's title */
    slip: Object.freeze({
      'langs': ['ja', 'en'],
      'titles': { 'tax': { 'ja': '適格簡易請求書', 'en': 'Qualified invoice (simplified)' }, 'plain': { 'ja': '領収書', 'en': 'Receipt' } },
      'cite': 'Consumption Tax Act art. 57-4(2): a retailer may issue a simplified qualified invoice; Japanese text ⚠ not yet read by a native reader'
    }),
    id: 'JP',
    version: '1.0.0',
    name: 'Japan · Consumption tax',
    verified: false,
    country: 'JP',
    basis: 'J-GAAP statement lines · straight-line policy lives · consumption tax return',
    currency: 'JPY',
    sch3: LINES,
    groups: GROUPS,
    ledgers: LEDGERS,
    expense_classes: EXPENSE_CLASSES,
    retired: [{ code: '5100', name: 'Wages (before 6015)', group: 'operating_expenses', line: 'employee_benefits' }],
    income_classes: INCOME_CLASSES,
    asset_classes: ASSET_CLASSES,
    entity_bases: ENTITY_BASES,
    fiscalYear: FISCAL_YEAR,
    accountExtras: accountExtras,
    presentation: PRESENTATION,
    chart: CHART,
    depreciation: { assetClasses: ASSET_CLASSES, entityBases: ENTITY_BASES, compute: depreciationCompute },
    bank: BANK,
    cite: CITE,
    accrualPayableFor: accrualPayableFor,
    setOff: setOff,
    eventAliases: EVENT_ALIASES,
    messages: MESSAGES,
    taxHeads: TAX_HEADS,
    payHeads: TAX_HEADS,
    optionalHeads: [],
    taxLedgers: TAX_LEDGERS,
    voucherSeries: VOUCHER_SERIES,
    manualSeries: MANUAL_SERIES,
    voucherFormat: '{series}/{fy}/{n:6}',
    tax: TAX,
    /* the country's own rule functions (none is called by the core; the api / web read them by name) */
    supplyKindOf: supplyKindOf,
    /* ⭐ THE STANDARD MEMBERS (runbook §2 E3; CBCountry reads them — no caller names this country) */
    taxId: {
      name: 'Registration number (T-number)',
      hint: 'T1234567890123',
      check: function (v) {
        var s = String(v == null ? '' : v)
          .trim()
          .toUpperCase()
          .replace(/[\s-]/g, '');
        if (/^T\d{13}$/.test(s)) return { ok: true, value: s, why: null };
        return { ok: false, value: s, why: 'A qualified-invoice registration number is T followed by 13 digits, like T1234567890123.' };
      }
    },
    returns: {
      id: 'JCT',
      name: 'Consumption tax return',
      short: 'Consumption tax return',
      authority: 'National Tax Agency',
      portal: 'e-Tax',
      frequencies: ['annual'],
      labels: JCT_LABELS,
      periods: periods,
      build: buildReturn,
      unknownKind: KIT.unknownKind({
        name: 'Sale at 0% with no consumption tax kind',
        kinds: ['standard', 'reduced', 'export', 'exempt'],
        boxes: [],
        ask: 'Is this sale standard-rated, reduced-rate, an export or exempt?',
        why: 'A sale at 0% that names no kind stays on Sales (4000); the consumption tax return does not split it by kind yet. We never assume export or exempt.',
        cite: 'Consumption Tax Act (export and exempt supplies); nta.go.jp'
      })
    },
    locale: { format: 'ja-JP', langs: ['ja', 'en'] },
    timeZones: ['Asia/Tokyo'],
    retentionYears: 7,
    records: { years: { standard: 7 }, cite: 'Consumption Tax Act / Corporate Tax Act books and documents (seven years) ⚠' },
    invoice: {
      requiredLines: ['trade_name', 'tax_id'],
      cite: 'Qualified invoice: issuer name and registration number (T-number), date, items with reduced-rate items marked, totals and tax per rate ⚠'
    },
    connectors: [
      { id: 'freee', name: 'freee', fits: 'none' },
      { id: 'moneyforward', name: 'Money Forward', fits: 'none' },
      { id: 'yayoi', name: 'Yayoi', fits: 'none' }
    ],
    numbering: { default: { dating: 'fy', resets: 'never', dayRollHour: 0 }, law: 'none_found' },
    taxInvoice: taxInvoice,
    words: {
      taxName: 'Consumption tax',
      registration: 'Qualified invoice issuer registration',
      returnShort: 'Consumption tax return',
      taxId: 'T-number',
      postcode: 'Postal code',
      region: 'Prefecture'
    },
    payments: ['cash', 'card', 'ic', 'paypay', 'bank'],
    scope: {
      out: {
        'tax.rcm': 'reverse charge on imported electronic services is a later round',
        depreciation: 'statutory tax useful lives are out of scope',
        einvoice: 'Peppol-based e-invoicing is out of scope',
        payroll: 'payroll is out of scope'
      },
      partial: {
        'tax.line_tax_rounding':
          'the shared tax engine rounds the tax of a line to the number of decimals the currency has (whole yen for JPY, v1.63.0 A3) and the invoice TOTAL to the whole yen',
        returns: 'annual return only; interim returns by size are not built',
        taxId: 'the T-number shape is checked, not a check digit',
        'tax.taxInvoice': 'qualified-invoice particulars are cited, the 80% transitional credit is not modelled'
      }
    }
  };

  const EXPORTS = PACK;

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegJP. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegJP = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.136.0 · regulation · sha256 0a441d57287874d5201eaca819ad0e94e14338f8b36f6d5aee621eb0806d1b10 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · regulation. Edited ONLY in chitbridge-engines/src/regulation.js; every platform adopts a released version of it.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the registry of country regulation packs and the contract a pack must meet: register · packFor · lookup · resolve · list · validate · status; the REQUIRED and OPTIONAL member lists (OPTIONAL gained remitHeads in AU 1.0.8)
 * CALLED BY src/accounts-packs.js, src/tax-packs.js, src/tax.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 * FLOW      a pack object ──▶ validate (REQUIRED present and typed, OPTIONAL typed when present, every tax ledger names a chart role) ──▶ register ──▶ packFor / lookup / resolve hand it to the core by country and date
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note [BOOKS · REGULATION] The registry of country regulation packs and the contract a pack must meet: register · packFor · lookup · resolve · list · validate · status.
  // @stage-note The accounting core never reads a global country: it is handed a pack (ctx.pack) and, when it is not, asks resolve(ctx) here.
  /**
   * regulation.js — THE REGISTRY OF COUNTRY PACKS, AND THE CONTRACT THEY MEET (core-vs-packs step a3, v1.21.0, 2026-10-03).
   *
   * Athi, 2026-10-03: accounting principle and a country's regulation are SEPARATE layers; a country is a plug-in. docs/design/core-vs-packs/PLAN.md.
   * The core (posting, ledger, period, receivables …) holds double entry and the mechanisms; a PACK holds one country's chart, tax heads, set-off
   * order, statutory presentation, depreciation law, fiscal year and voucher prefixes. This file knows no country's law: it only knows which packs
   * are registered, which one a caller means, and whether a pack is whole.
   *
   * ── THE CONTRACT ───────────────────────────────────────────────────────────────────────────────────────────
   *   REQUIRED lists every member a pack must have (name · type), and `since` the step that made it required. A pack that fails validate() is refused
   *   by register() — never half-loaded. A pack may carry OPTIONAL members (tax · returns · einvoice · thresholds · bank · export · checks ·
   *   retentionYears); the core never calls them. The members are described in the plan, section 2.2.
   *   REQUIRED_ROLES lists the ledger ROLES the core looks up by name (debtors · creditors · round_off · suspense · stock · …): validate() refuses a pack whose chart has no ledger with one of them, and one whose
   *   taxLedgers[head].output / input / rcm names a role the chart lacks (rcm may be null — the core then refuses reverse charge on that head by name;
   *   input may be null — the head gives no input credit, and the core adds tax paid on a purchase to the purchase's own cost).
   *   ⚠️ A pack states its year ONCE, in fiscalYear. accounts-packs.yearOf_ still reads a legacy fy_start_month first (an ENTITY's own start month, handed in as ctx.pack), so a REGISTERED pack must carry no
   *   fy_start_month — or the one equal to fiscalYear.startMonth, as reg-in does; register() refuses a contradiction. A new country pack (reg-ae …) carries fiscalYear only.
   *   resolve({ pack }) validates a pack handed in and refuses one that is not whole, in plain words. A new BUILT-IN pack registers by one line in BUILT_IN_ (its script global and file) — nothing else here changes.
   *     id            ISO 3166-1 alpha-2, upper case       version     'major.minor.patch'      name   what a person reads      verified   boolean
   *     currency      the functional-currency default      fiscalYear  { startMonth 1-12, label 'split' | 'single' }
   *     groups · ledgers · expense_classes · income_classes   the chart, as rows (accounts-packs documents the row shapes)
   *     sch3          the statutory statement lines, in statement order     asset_classes · entity_bases   the depreciation tables
   *     accountExtras(row, group, pack) → the account fields that are the country's own (b1)     voucherSeries · manualSeries · voucherFormat   the voucher prefixes and shape (b1)
   *     taxHeads · payHeads · optionalHeads · taxLedgers   the tax heads in line order, the heads a payment may name, the heads shown only with an amount, and each head's output / input / rcm ledger (b2)
   *     setOff({ output, input }, minor) → { utilised, payable, carried } in minor units — the ORDER of set-off; eventAliases { oldName: neutralName }; messages — the refusals that name the country's terms (b3)
   *     messages.paymentRef { label, ask, hint, narration } · messages.setOffNarration — the words a statutory tax payment / set-off is recorded under (v1.48.0; MAY, checked for shape when present)
   *     rcmSettlement 'cash' | 'netted' — how reverse-charge tax is settled: paid in cash beside the set-off (IN s.49(4)) or netted on the return with the recoverable tax (AE Box 12/13) (v1.48.1; MUST for a pack with an rcm ledger)
   *     rcmBase a ledger role | null — where the BASE of a reverse-charge purchase is booked (the ledger the return's box reads; null = it stays on the bill's own base); MAY (a version written before it says nothing, and its bills keep their base where they always put it); AE 1.0.1 declares it (bizINAE-new-1)
   *     depreciation { assetClasses, entityBases, compute(rows, base, ctx) → { total, rate, per } } — the depreciation law, per asset class, in minor units (b4)
   *     presentation { lines, lineOf, labelOf, placed, taxNetting, creditLine, payableLine, profitLine, ownerCapitalBases, ageing, labels } — the form of the statements; chart.kinds — the groups the core reads by kind (b5)
   *     chart.paymentModes — mode → the real account it lands on; cite — the standards a refusal quotes; accrualPayableFor(account) → the ledger an accrued expense is owed on (b6)
   *
   * ── WHICH PACK ─────────────────────────────────────────────────────────────────────────────────────────────
   *   resolve({ pack?, country? }) → the pack object a caller handed in (ctx.pack), else the registered pack for ctx.country, else DEFAULT.
   *   lookup(country)              → the registered pack, or — for a country with no pack — the DEFAULT one with { fallback: true, asked } said, never silent.
   *   packFor(id, version?)        → the registered pack or null. Case and spaces do not matter; an unknown id or version is null, never a guess.
   *   status(country, { name? })   → { country, name, pack, version, books, code, why }: whether books may open there, and the ONE sentence when not (v1.36.0).
   *
   * ── ZERO DEPENDENCIES BUT THE PACKS · NO CLOCK · NO STORAGE ──────────────────────────────────────────────────
   */
  /* ⭐ v1.28.0 (review fix): the BUILT-IN packs, registered below. A country pack is added by listing its script global and file here — one entry, no other edit; register() and the core know no country. The default (IN) comes first. */
  var BUILT_IN_ = [
    ['CBRegIN', './reg-in'],
    ['CBRegAU', './reg-au'],
    ['CBRegAE', './reg-ae'],
    ['CBRegSG', './reg-sg'],
    ['CBRegMY', './reg-my'],
    ['CBRegUS', './reg-us'],
    ['CBRegJP', './reg-jp'],
    ['CBRegNZ', './reg-nz']
  ]; /* v1.34.0 (AU1): Australia; v1.37.0 (AE1): the UAE — the one line a new country adds (packs/TEMPLATE.md, tools/new-pack.cjs) */
  function builtIns_() {
    var G = typeof globalThis !== 'undefined' ? globalThis : root,
      out = [];
    BUILT_IN_.forEach(function (item) {
      var v = G[item[0]] && G[item[0]].id ? G[item[0]] : null;
      if (!v && typeof require === 'function') v = require(item[1]);
      /* a pack may keep its earlier versions in `previous` (IN 1.1.0, 21 Nov 2026): registered first, so packFor(id) is still the latest and a book stamped with an old version still resolves */
      if (v) (Array.isArray(v.previous) ? v.previous : []).concat([v]).forEach(function (one) { out.push(one); });
    });
    return out;
  }

  /** [member, type, since]: type 'string' | 'boolean' | 'number' | 'object' | 'array' | 'function'; a dotted member is read through its parent */
  const REQUIRED = [
    ['id', 'string', 'a'],
    ['version', 'string', 'a'],
    ['name', 'string', 'a'],
    ['verified', 'boolean', 'a'],
    ['currency', 'string', 'a'],
    ['fiscalYear', 'object', 'a'],
    ['fiscalYear.startMonth', 'number', 'a'],
    ['fiscalYear.label', 'string', 'a'],
    ['groups', 'array', 'a'],
    ['ledgers', 'array', 'a'],
    ['expense_classes', 'array', 'a'],
    ['income_classes', 'array', 'a'],
    ['sch3', 'object', 'a'],
    ['asset_classes', 'array', 'a'],
    ['entity_bases', 'object', 'a'],
    ['accountExtras', 'function', 'b1'],
    ['voucherSeries', 'object', 'b1'],
    ['manualSeries', 'string', 'b1'],
    ['voucherFormat', 'string', 'b1'],
    ['taxHeads', 'array', 'b2'],
    ['payHeads', 'array', 'b2'],
    ['optionalHeads', 'array', 'b2'],
    ['taxLedgers', 'object', 'b2'],
    ['setOff', 'function', 'b3'],
    ['eventAliases', 'object', 'b3'],
    ['messages', 'object', 'b3'],
    ['depreciation', 'object', 'b4'],
    ['depreciation.assetClasses', 'array', 'b4'],
    ['depreciation.entityBases', 'object', 'b4'],
    ['depreciation.compute', 'function', 'b4'],
    ['presentation', 'object', 'b5'],
    ['presentation.lines', 'object', 'b5'],
    ['presentation.lineOf', 'function', 'b5'],
    ['presentation.labelOf', 'function', 'b5'],
    ['presentation.placed', 'function', 'b5'],
    ['presentation.taxNetting', 'array', 'b5'],
    ['presentation.creditLine', 'string', 'b5'],
    ['presentation.payableLine', 'string', 'b5'],
    ['presentation.profitLine', 'string', 'b5'],
    ['presentation.ownerCapitalBases', 'array', 'b5'],
    ['presentation.ageing', 'object', 'b5'],
    ['presentation.labels', 'object', 'b5'],
    ['chart', 'object', 'b5'],
    ['chart.kinds', 'object', 'b5'],
    ['chart.paymentModes', 'object', 'b6'],
    ['chart.kinds.loans', 'array', 'b6'],
    ['chart.kinds.cash', 'string', 'b6'],
    ['chart.kinds.bank', 'string', 'b6'],
    ['cite', 'object', 'b6'],
    ['cite.inventoryFormula', 'string', 'b6'],
    ['cite.lowerOfCostNrv', 'string', 'b6'],
    ['accrualPayableFor', 'function', 'b6']
  ];

  /** members a pack MAY have — the core never calls them; the engines at its edges (receivables, bank-recon, bookpack) refuse in plain words when theirs is missing. Checked for type only when present. */
  /** the ledger ROLES the core looks up by name (posting · ledger · period · receivables · bookpack) — a pack must carry a ledger with each, or the core fails mid-book; every taxLedgers[head].output / input / rcm must name one too */
  const REQUIRED_ROLES = [
    'debtors',
    'creditors',
    'round_off',
    'suspense',
    'stock',
    'retained',
    'sales',
    'purchases',
    'sales_returns',
    'purchase_returns',
    'changes_in_inventories',
    'cash',
    'bank',
    'capital',
    'drawings',
    'depreciation',
    'customer_advance',
    'supplier_advance',
    'prepaid_expenses',
    'accrued_income',
    'income_in_advance',
    'gain_on_disposal',
    'loss_on_disposal',
    'bad_debts'
  ];
  /* fx: v1.45.0 (FX1) — { standard, tax_rate_source, tax_rate_rule, official_name }: which rate the law wants for the tax value of a foreign-currency supply (never a number) */
  const OPTIONAL = [
    ['tax', 'object'],
    ['returns', 'object'],
    ['einvoice', 'object'],
    ['thresholds', 'object'],
    ['bank', 'object'],
    ['export', 'object'],
    ['checks', 'object'],
    ['retentionYears', 'number'],
    ['moveIn', 'object'],
    ['scope', 'object'],
    ['locale', 'object'],
    ['timeZones', 'array'],
    ['fx', 'object'],
    ['moveInNoTax', 'boolean'],
    ['remitHeads', 'array']
  ]; /* remitHeads: AU 1.0.8 — heads a statutory payment may ALSO name that are not part of tax determination (AU: payg_withholding, paid with the BAS); each needs taxLedgers[head].output */ /* moveIn: v1.38.0 (IM1) — their account types / tax codes → this chart, as data. scope: v1.41.0 (CPS1) — { out, partial }: what the pack leaves out and why, in its own words (docs/COUNTRY-STANDARD.md A10). locale · timeZones: v1.42.0 (CS2) — the country's { format, langs, cur } and its IANA zones (A1 · A3), so the Country setup step reads the PACK and not locale.js / govcontext.js */

  function typeOk_(v, t) {
    if (t === 'array') return Array.isArray(v);
    if (t === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
    return typeof v === t;
  }
  function read_(o, path) {
    var parts = path.split('.'),
      v = o;
    for (var index = 0; index < parts.length; index++) {
      if (v === null || v === undefined) return undefined;
      v = v[parts[index]];
    }
    return v;
  }

  /** the tax-head ledgers a pack names that its chart lacks: output / input / rcm are required (input and rcm may be null), v1.85.0 (ACC-336 s0) advance is OPTIONAL (a pack without it = excess shown, no entry) but, when present, must name a chart role */
  function taxLedgersMissing_(taxLedgers, roles, missing) {
    if (!taxLedgers || typeof taxLedgers !== 'object') return;
    Object.keys(taxLedgers).forEach(function (item) {
      var t = taxLedgers[item] || {};
      ['output', 'input', 'rcm'].forEach(function (k) {
        /* rcm may be null: the head has no reverse-charge ledger, and the core refuses it by name */
        if ((k === 'rcm' || k === 'input') && t[k] === null)
          return; /* A1/A2 (v1.58.0): input null = the tax gives NO input credit (single-stage: SST, US sales tax) — tax paid on a purchase is part of its cost */
        if (!t[k] || !roles[t[k]]) missing.push('taxLedgers.' + item + '.' + k + ' naming a ledger role in the chart');
      });
      if (t.advance !== undefined && (!t.advance || !roles[t.advance])) missing.push('taxLedgers.' + item + '.advance naming a ledger role in the chart');
    });
  }

  /** validate(pack) → the REQUIRED members it lacks or has the wrong type for, each as 'member (type)' — [] when the pack is whole */
  /** v1.98.0: a `term` is 'current' or 'non_current' (on a statement line, a group or a ledger); a pack's statementAgeing words every bucket of the side it ages */
  function termProblems_(pack) {
    var out = [],
      pres = pack.presentation || {};
    var bad = function (where, row) {
      if (row && row.term != null && row.term !== 'current' && row.term !== 'non_current') out.push(where + '.term (current or non_current)');
    };
    Object.keys(pres.lines || {}).forEach(function (key) {
      bad('presentation.lines.' + key, pres.lines[key]);
    });
    (Array.isArray(pack.groups) ? pack.groups : []).forEach(function (item) {
      bad('groups.' + item.code, item);
    });
    var note = pres.statementAgeing;
    if (note != null)
      ['receivable', 'payable'].forEach(function (side) {
        var labels = (note[side] && note[side].labels) || {};
        ((pres.ageing || {})[side] || []).forEach(function (bucket) {
          if (typeof labels[bucket[0]] !== 'string') out.push('presentation.statementAgeing.' + side + '.labels.' + bucket[0] + ' (string)');
        });
        if (!note[side] || typeof note[side].title !== 'string') out.push('presentation.statementAgeing.' + side + '.title (string)');
      });
    return out;
  }
  function validate(pack) {
    if (pack === null || typeof pack !== 'object')
      return REQUIRED.map(function (item) {
        return item[0] + ' (' + item[1] + ')';
      });
    var missing = REQUIRED.filter(function (item) {
      return !typeOk_(read_(pack, item[0]), item[1]);
    }).map(function (item) {
      return item[0] + ' (' + item[1] + ')';
    });
    OPTIONAL.forEach(function (item) {
      if (pack[item[0]] !== undefined && !typeOk_(pack[item[0]], item[1])) missing.push(item[0] + ' (' + item[1] + ', when present)');
    });
    if (typeof pack.id === 'string' && !/^[A-Z]{2}$/.test(pack.id) && missing.indexOf('id (string)') < 0)
      missing.push('id (an ISO 3166-1 alpha-2 code, upper case)');
    if (typeof pack.version === 'string' && !/^\d+\.\d+\.\d+$/.test(pack.version) && missing.indexOf('version (string)') < 0)
      missing.push('version (major.minor.patch)');
    if (
      pack.fiscalYear &&
      typeof pack.fiscalYear.startMonth === 'number' &&
      !(pack.fiscalYear.startMonth >= 1 && pack.fiscalYear.startMonth <= 12 && Math.floor(pack.fiscalYear.startMonth) === pack.fiscalYear.startMonth)
    )
      missing.push('fiscalYear.startMonth (1-12)');
    if (pack.fiscalYear && typeof pack.fiscalYear.label === 'string' && pack.fiscalYear.label !== 'split' && pack.fiscalYear.label !== 'single')
      missing.push("fiscalYear.label ('split' or 'single')");
    /* v1.48.0: a pack that names its payment-reference words names all four, as strings — a platform paints them as the label, the question, the hint and the narration */
    if (pack.messages && pack.messages.paymentRef != null) {
      var pr = pack.messages.paymentRef;
      if (
        typeof pr !== 'object' ||
        ['label', 'ask', 'hint', 'narration'].some(function (item) {
          return typeof pr[item] !== 'string' || !pr[item];
        })
      )
        missing.push('messages.paymentRef with label, ask, hint and narration (strings)');
    }
    if (pack.messages && pack.messages.setOffNarration != null && typeof pack.messages.setOffNarration !== 'string')
      missing.push('messages.setOffNarration (string)');
    if (pack.retentionYears != null && !(typeof pack.retentionYears === 'number' && pack.retentionYears > 0)) missing.push('retentionYears above nothing');
    termProblems_(pack).forEach(function (item) {
      missing.push(item);
    });
    /* v1.48.1: a pack whose chart holds a reverse-charge ledger says how that tax is settled — the platform's close pays it in cash or refuses to guess a netting it cannot post */
    var hasRcm = !!(
      pack.taxLedgers &&
      typeof pack.taxLedgers === 'object' &&
      Object.keys(pack.taxLedgers).some(function (item) {
        return pack.taxLedgers[item] && pack.taxLedgers[item].rcm;
      })
    );
    if (hasRcm && pack.rcmSettlement !== 'cash' && pack.rcmSettlement !== 'netted')
      missing.push("rcmSettlement ('cash' or 'netted') for a pack with a reverse-charge ledger");
    if (!hasRcm && pack.rcmBase != null) missing.push('rcmBase on a pack with no reverse-charge ledger');
    if (!hasRcm && pack.rcmSettlement != null) missing.push('rcmSettlement on a pack with no reverse-charge ledger');
    if (Array.isArray(pack.ledgers)) {
      var roles = Object.create(null);
      pack.ledgers.forEach(function (item) {
        if (item && item.role) roles[item.role] = true;
      });
      REQUIRED_ROLES.forEach(function (item) {
        if (!roles[item]) missing.push('a ledger with role ' + item);
      });
      taxLedgersMissing_(pack.taxLedgers, roles, missing);
      if (typeof pack.rcmBase === 'string' && !roles[pack.rcmBase]) missing.push('rcmBase naming a ledger role in the chart');
    }
    return missing;
  }

  const REGISTRY = Object.create(null); /* id → [packs, in the order registered] */
  /* ⭐ CTRY-94: THE words for "no country given" — said once; status(), unknown_() and noCountry_() all read this and nothing else */
  const NO_COUNTRY_WHY = 'Set the shop country first. The books never open on a guess.';
  /* ⚠️ CTRY-94: DEFAULT is NOT a country fallback any more. lookup() and resolve() never read it: a missing country is UNKNOWN (unknown_ below, the one builder, in status()'s words), never India.
     It stays exported only as the anchor of the static legacy tables (accounts-packs SCH3, posting/ledger/bank-recon default tables) whose export shape callers pin. */
  const DEFAULT = 'IN';

  /** register(pack) → the pack — refused (throws) when it fails validate() or when that id + version is already registered */
  function register(pack) {
    var bad = validate(pack);
    if (bad.length) throw new Error('A regulation pack is refused: it lacks ' + bad.join(', ') + '.');
    var rows = REGISTRY[pack.id] || (REGISTRY[pack.id] = []);
    if (
      rows.some(function (item) {
        return item.version === pack.version;
      })
    )
      throw new Error('The regulation pack ' + pack.id + '@' + pack.version + ' is already registered.');
    /* accounts-packs.yearOf_ prefers a legacy fy_start_month over fiscalYear. An ENTITY's pack may override the month (resolve accepts it), but a REGISTERED country pack must not contradict its own fiscalYear — a pack with fiscalYear carries no fy_start_month (reg-ae must not) */
    if (pack.fy_start_month !== undefined && pack.fy_start_month !== pack.fiscalYear.startMonth)
      throw new Error(
        'A regulation pack is refused: it carries fy_start_month ' +
          pack.fy_start_month +
          ' beside fiscalYear.startMonth ' +
          pack.fiscalYear.startMonth +
          ' — a pack states its year once, in fiscalYear.'
      );
    rows.push(pack);
    return pack;
  }
  function key_(id) {
    return String(id == null ? '' : id)
      .trim()
      .toUpperCase();
  }
  /** packFor('in') → the latest registered pack for that id; packFor('IN', '1.0.0') → that exact version; an unknown id or version is null, never a guess */
  function packFor(id, version) {
    var rows = REGISTRY[key_(id)];
    if (!rows || !rows.length) return null;
    if (version == null || version === '') return rows[rows.length - 1];
    for (var index = 0; index < rows.length; index++) if (rows[index].version === String(version)) return rows[index];
    return null;
  }
  /** the packs registered, the latest version of each id, in the order the ids were first registered */
  function list() {
    return Object.keys(REGISTRY).map(function (item) {
      return REGISTRY[item][REGISTRY[item].length - 1];
    });
  }
  /**
   * unknown_(country) → THE answer for a country that is not given or has no pack (CTRY-94): { fallback: true, unknown: true, asked, country: null, id: null,
   * books: false, code: 'NO_COUNTRY' | 'NO_COUNTRY_PACK', why } — status()'s words, no India chart, tax or words in it. `fallback` and `asked` keep the names
   * callers already test (api books-payables); a caller that needs a pack reads `unknown` and refuses with `code` + `why`.
   * ⚠️ Test for 'no pack' with pack.unknown (or pack.fallback), NEVER member presence: 'chart' in u is TRUE here, since each pack member is a getter.
   */
  function unknown_(country) {
    var c = key_(country),
      st = status(c);
    var u = { fallback: true, unknown: true, asked: c || null, country: null, id: null, pack: null, books: false, code: st.code, why: st.why };
    /* ⭐ a caller that reads a PACK member off the unknown answer (u.chart.ledgers, u.fiscalYear.startMonth …) gets the NAMED refusal, never a bare TypeError: each pack member is a
       non-enumerable getter that throws it (so JSON, spread and deep-equal still see only the plain members above) */
    REQUIRED.concat(OPTIONAL).forEach(function (row) {
      var member = row[0].split('.')[0];
      if (member in u || member === 'name' || member === 'version' || member === 'verified') return;
      Object.defineProperty(u, member, {
        enumerable: false,
        get: function () {
          throw refuse_(st.why, st.code);
        }
      });
    });
    return Object.freeze(u);
  }
  /** lookup(country) → its pack, or the UNKNOWN answer (unknown_) — a missing or pack-less country is said, never silently India */
  function lookup(country) {
    var c = key_(country),
      p = packFor(c);
    if (p) return p;
    return unknown_(c);
  }
  /**
   * resolve(ctx, { strict? }) → ctx.pack when one was handed in; else lookup(ctx.country); no country is a refusal NO_COUNTRY (CTRY-94: never India).
   * ⭐ { strict: true } is what a RUNTIME uses (Athi, 2026-10-03: a shop with no country is REFUSED — no silent fallback to India): no pack and no country is
   * a refusal in plain words, and so is a country with no pack — the books are never opened on a guess. With NO country BOTH forms refuse (noCountry_: code NO_COUNTRY, 422); a country with no pack returns, lenient, the UNKNOWN answer
   * ({ unknown: true, fallback: true, code, why }) and, strict, refuses. Neither reads India.
   */
  function resolve(ctx, opt) {
    var c = ctx || {};
    if (c.pack !== null && typeof c.pack === 'object') {
      var bad = validate(c.pack);
      if (bad.length)
        throw refuse_(
          'The regulation pack handed in is not whole: it lacks ' +
            bad.slice(0, 5).join(', ') +
            (bad.length > 5 ? ' and ' + (bad.length - 5) + ' more' : '') +
            '.'
        );
      return c.pack;
    }
    if (!key_(c.country)) throw noCountry_(); /* CTRY-94: no country is a refusal in BOTH forms — the lenient one no longer reads India */
    if (opt && opt.strict) {
      var id = key_(c.country);
      var p = packFor(id, c.pack_version);
      if (!p)
        throw refuse_(
          'There is no regulation pack for ' +
            id +
            (c.pack_version ? ' version ' + String(c.pack_version).slice(0, 20) : '') +
            ' yet, so its books cannot be opened.'
        );
      return p;
    }
    return lookup(c.country);
  }
  function refuse_(why, code) {
    var e = new Error(why);
    e.refused = true;
    e.status = 422;
    if (code) e.code = code;
    return e;
  }
  /** noCountry_() → THE refusal for "no country given" (CTRY-94): code NO_COUNTRY, 422, plain words; what every engine path that finds no country throws */
  function noCountry_() {
    return refuse_(NO_COUNTRY_WHY, 'NO_COUNTRY');
  }

  /**
   * ⭐ v1.36.0 (CS1): status(country, { name? }) → WHAT A SHOP IN THAT COUNTRY GETS, SAID ONCE — the server's books gate and the
   * Country setup screen both read this object, so a country with no pack is told in the same words everywhere (Athi, 2026-10-03:
   * a shop with no country is refused; a country with no pack is said, never silently India). The lookup() fallback above stays
   * for READING old chits only; nothing that OPENS books reads it.
   *   { country: 'AU', name: 'Australia', pack: null, version: null, books: false, code: 'NO_COUNTRY_PACK', why: '<the sentence>' }
   *   { country: 'IN', name: 'India', pack: 'IN', version: '1.0.0', books: true, code: null, why: null }
   *   { country: null, …, books: false, code: 'NO_COUNTRY', why: 'Set the shop country first …' }
   * name is what a person reads (the caller's locale knows it); without one the ISO code stands in — never a guess.
   */
  function status(country, opt) {
    var c = key_(country),
      name = opt && opt.name ? String(opt.name) : '';
    if (!c)
      return {
        country: null,
        name: '',
        pack: null,
        version: null,
        books: false,
        code: 'NO_COUNTRY',
        why: NO_COUNTRY_WHY
      };
    var p = packFor(c);
    if (p) return { country: c, name: name || p.name, pack: p.id, version: p.version, books: true, code: null, why: null };
    return {
      country: c,
      name: name || c,
      pack: null,
      version: null,
      books: false,
      code: 'NO_COUNTRY_PACK',
      why: 'ChitBridge does not keep books for ' + (name || c) + ' yet — selling and the rail still work; books arrive when its pack ships.'
    };
  }

  builtIns_().forEach(register);

  const EXPORTS = { DEFAULT, REQUIRED, REQUIRED_ROLES, OPTIONAL, register, packFor, lookup, resolve, list, validate, status, unknownCountry: unknown_, noCountry: noCountry_ };

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegulation. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegulation = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.136.0 · country · sha256 053e83c8f11c43e20e931a5c4db1f477437370c9b1a04003121adc4c3cd57732 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · country. Edited ONLY in chitbridge-engines/src/country.js; every platform adopts a released version of it. */
/*
 * OWNS      the country table a screen draws (rulesTable, meta, packFor, taxId, returnInfo): each pack's words and rules, read from the registered packs, never decided here.
 * CALLED BY the api (lib/country.js · lib/country-setup.js · lib/pack-words.js) and the web's Country lab and setup screens (window.CBCountry).
 * FLOW      a country id ──▶ regulation.packFor ──▶ its members (tax, retention, thresholds, words) ──▶ one row per rule, one value per country
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note [BOOKS · COUNTRY REGISTRY] the ONE door a caller asks about a country: its tax ID, its return, its words for screens (R5, v1.53.0).
  // @stage-note A caller never names a country (`if (cc === 'AU')`, `pack.abn || pack.trn`); it asks here, and a new country answers through its own pack.
  /**
   * country.js — THE COUNTRY REGISTRY (split R5, DESIGN-COUNTRY-ENGINE-SPLIT §4 · DESIGN-SG-COUNTRY-ENGINE §2 · TRIAL-SG-RUNBOOK-2026-10-16).
   * Athi, 2026-10-16: "when we create another country what code change we are expecting to the existing code … and how we can avoid that".
   * Answer: callers ask this file for a STANDARD member; a new country's pack carries that member; nothing existing is edited.
   *
   *   ids()                       → ['IN', 'AU', 'AE', …] — the registered packs, in registry order
   *   packFor(code)               → the pack, or null — NEVER a silent India (unlike regulation.lookup)
   *   taxId(codeOrPack)           → { word, hint, check(v) → { ok, value, why } | null, legacy } — the tax-ID's name, an example, and its check
   *   returnInfo(codeOrPack)      → { form, short, authority, portal, frequencies, builds } | null — the return the pack names (null: none in the books, e.g. India's is read from the rail)
   *   meta(codeOrPack)            → { invoice, connectors, numbering, words, payments, slip } — screen data the pack carries (each null when it carries none)
   *   contractGaps(codeOrPack)    → ['taxId', …] — the standard members the pack does not answer yet (Country Lab shows them)
   *   rulesTable({ year })        → the country accounting rules, one row per rule, every registered pack (v1.60.0)
   *   moveInFor(code)             → { id, pack, map, noTax } — the move-in gate's one door: the shop's pack and ITS move-in map, each null when absent (v1.67.0);
   *                                 noTax: the pack takes the lanes that carry no tax before its map exists (pack `moveInNoTax`, v1.68.0)
   *   fingerprint(code, { source, codes, taxIds }) → the file's tax codes / tax IDs that belong to ANOTHER pack, not ours (v1.67.0)
   *
   * ⭐ THE STANDARD MEMBERS a pack carries for this door (a new country fills them; IN · AU · AE are answered by the frozen adapters below):
   *   taxId:   { name: 'UEN', hint: '201912345K', check(v) → { ok, value, why } }
   *   returns: { id, short, authority, portal, frequencies, periods(o), build(pack, period, movements, opts) }   (gst-returns.returnFor asks `build`)
   *   invoice: { requiredLines: ['trade_name', 'tax_id', …] } · connectors: [{ id, name, fits }] · numbering: { default: docnumber scheme } · words: { taxName, … }
   *
   * ── NEEDS regulation (the pack registry) · NO CLOCK · NO STORAGE ─────────────────────────────────────────────
   */
  var globalRef = typeof globalThis !== 'undefined' ? globalThis : root;
  /** the pack registry, found when asked (a page may load this file before regulation) */
  function reg_() {
    return globalRef.CBRegulation && globalRef.CBRegulation.packFor ? globalRef.CBRegulation : typeof require === 'function' ? require('./regulation') : null;
  }

  /** the tax-pack readers (menuAsOf), found when asked */
  function packs_() {
    return globalRef.CBTaxPacks && globalRef.CBTaxPacks.menuAsOf ? globalRef.CBTaxPacks : typeof require === 'function' ? require('./tax-packs') : null;
  }

  /* ⭐ LEGACY ADAPTERS — the three packs written before this door; their members keep their own names (abn · trn; India's check is the profile-map engine's).
   FROZEN: never a row for a new country — a new country carries `taxId` itself. Words and hints are what the screens showed before R5 (web cap-country.js:86); requiredLines the print setup's (web cap-print.js:33). */
  var LEGACY_ = {
    IN: {
      word: 'GSTIN',
      hint: '27AAPFU0939F1ZV',
      member: null,
      requiredLines: ['trade_name', 'tax_id', 'address'],
      returnText: 'GSTR-1 · GSTR-3B — GSTN (read from the invoices, not the ledgers)',
      words: { taxName: 'GST', taxId: 'GSTIN', postcode: 'PIN', region: 'State' }
    },
    AU: {
      word: 'ABN',
      hint: 'ABN · 11 digits',
      member: 'abn',
      requiredLines: ['trade_name', 'tax_id'],
      words: { taxName: 'GST', taxId: 'ABN', postcode: 'Postcode', region: 'State' }
    },
    AE: {
      word: 'TRN',
      hint: 'TRN · 15 digits',
      member: 'trn',
      requiredLines: ['trade_name', 'tax_id', 'address'],
      words: { taxName: 'VAT', taxId: 'TRN', postcode: 'P.O. Box', region: 'Emirate' }
    }
  };

  function packOf_(x) {
    if (x && typeof x === 'object') return x;
    var code = String(x == null ? '' : x)
      .trim()
      .toUpperCase();
    var R = reg_();
    if (!code || !R) return null;
    return R.packFor(code) || null; /* packFor answers null for an unknown id; it never throws */
  }
  function ids() {
    var R = reg_();
    return R
      ? R.list().map(function (item) {
          return item.id;
        })
      : [];
  }
  function packFor(code) {
    return packOf_(String(code == null ? '' : code));
  }

  /** one shape for every check: { ok, value, why } — abn.check answers { ok, abn, formatted, why }, trn.check { ok, trn, tin, why } */
  function normalCheck_(fn, key) {
    return function (v) {
      var r = fn(v) || {};
      return {
        ok: !!r.ok,
        value: r.value != null ? r.value : r[key] != null ? r[key] : r.formatted != null ? r.formatted : null,
        why: r.ok ? null : r.why || null
      };
    };
  }
  /** taxId's sources, in order: the pack's own `taxId` object, a legacy row (LEGACY_), the scheme's word alone */
  function taxIdOfRule_(pack, idRule) {
    var check = typeof idRule.check === 'function' ? normalCheck_(idRule.check, 'value') : null;
    return { word: idRule.name || (pack.tax && pack.tax.idName) || null, hint: idRule.hint || null, check: check, registers: idRule.registers !== false /* A-F-14: false = a business number; typing it does not make the shop registered */, legacy: false };
  }
  function taxIdOfLegacy_(pack, legacyRow) {
    var member = legacyRow.member && pack[legacyRow.member];
    return { word: legacyRow.word, hint: legacyRow.hint, check: member && typeof member.check === 'function' ? normalCheck_(member.check, legacyRow.member) : null, legacy: true };
  }
  function legacyRowOf_(pack) { return pack.id && Object.prototype.hasOwnProperty.call(LEGACY_, pack.id) ? LEGACY_[pack.id] : null; }
  /** taxId(x) → { word, hint, check, legacy }: the pack's own tax-ID rule, else the legacy row, else only the scheme's word */
  function taxId(x) {
    var pack = packOf_(x);
    if (!pack) return { word: null, hint: null, check: null, legacy: false };
    if (pack.taxId && typeof pack.taxId === 'object') return taxIdOfRule_(pack, pack.taxId);
    var legacyRow = legacyRowOf_(pack);
    if (legacyRow) return taxIdOfLegacy_(pack, legacyRow);
    return { word: (pack.tax && pack.tax.idName) || null, hint: null, check: null, legacy: false };
  }
  function returnInfo(x) {
    var pack = packOf_(x),
      returns = pack && pack.returns;
    if (!returns || !returns.id) return null;
    return {
      form: returns.id,
      short: returns.short || returns.id,
      name: returns.name || returns.id,
      authority: returns.authority || null,
      portal: returns.portal || null,
      frequencies: Array.isArray(returns.frequencies) ? returns.frequencies.slice() : [],
      builds: typeof returns.build === 'function' || typeof returns.bas === 'function' /* VERIFY-TAX-01 row 27: the pack's own builder (AU names it `bas`), never a form id */
    };
  }
  function listOrNull_(value) { return Array.isArray(value) ? value.slice() : null; }
  /** meta(x) → the pack's invoice, connectors, numbering, words, payments and slip members (null for each it lacks; legacy rows fill invoice and words) */
  function meta(x) {
    var pack = packOf_(x) || {};
    var pick = function (k) { return pack[k] && typeof pack[k] === 'object' ? pack[k] : null; };
    var legacyRow = legacyRowOf_(pack);
    return {
      invoice: pick('invoice') || (legacyRow ? { requiredLines: legacyRow.requiredLines.slice(), legacy: true } : null),
      connectors: listOrNull_(pack.connectors),
      numbering: pick('numbering'),
      words: pick('words') || (legacyRow && legacyRow.words ? Object.assign({ legacy: true }, legacyRow.words) : null),
      payments: listOrNull_(pack.payments),
      slip: pick('slip')
    };
  }
  var STANDARD_ = ['taxId', 'returns', 'invoice', 'connectors', 'numbering', 'words'];
  function contractGaps(x) {
    var pack = packOf_(x);
    if (!pack) return STANDARD_.slice();
    var idInfo = taxId(pack),
      returnsInfo = returnInfo(pack),
      metaInfo = meta(pack);
    return STANDARD_.filter(function (item) {
      if (item === 'taxId') return !idInfo.check && !(idInfo.legacy && pack.id === 'IN');
      if (item === 'returns') return !returnsInfo;
      return metaInfo[item] == null;
    });
  }

  /* ── ⭐ THE COUNTRY ACCOUNTING RULES (v1.60.0) — one table, read from the packs: docs/ACCOUNTING-RULES.md (tools/accounting-rules.cjs) and the
      Country Lab's "All countries" view call THIS, so the page and the README can never disagree. Athi, 17 Oct: "what are country specific
      accounting rules … in the same table format … in the country lab we have to present". ── */
  var MONTH_NAMES_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  /* v1.64.1: no inner catches — Intl does not throw for a pack's ISO 4217 code; a rule that throws is caught ONCE in rulesTable and shown in its cell ('error: …') */
  function decimals_(cur) {
    return new Intl.NumberFormat('en', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits;
  }
  /** the pack's own format tag (BCP-47) */
  function tag_(p) {
    return (p.locale && p.locale.format) || 'en';
  }
  /** an amount in the country's own symbol and grouping (Intl) */
  var BIDI_ = /[\u200e\u200f\u061c]/g;
  function looks_(p, amount, display) {
    return new Intl.NumberFormat(tag_(p), { style: 'currency', currency: p.currency, currencyDisplay: display || 'symbol' }).format(amount).replace(BIDI_, '');
  }
  /** the symbol as written abroad (English, international): A$ · S$ · US$ — where several countries use the same local sign */
  function abroad_(p) {
    var s = new Intl.NumberFormat('en', { style: 'currency', currency: p.currency }).formatToParts(1).filter(function (x) {
      return x.type === 'currency';
    })[0];
    return s ? s.value : null;
  }
  /** the symbol alone (narrow: ₹ · $ · ¥ · RM) */
  function symbol_(p) {
    var parts = new Intl.NumberFormat(tag_(p), { style: 'currency', currency: p.currency, currencyDisplay: 'narrowSymbol' }).formatToParts(1);
    var s = parts.filter(function (x) {
      return x.type === 'currency';
    })[0];
    return s ? s.value : null;
  }
  function moneyText_(p, minor) {
    var d = decimals_(p.currency);
    return p.currency + ' ' + (Number(minor) / Math.pow(10, d)).toLocaleString('en', { maximumFractionDigits: d });
  }
  /** does the pack credit input tax, and what is an excess called — asked of its own setOff (100 out, 150 in) */
  function creditOf_(pack) {
    var head = (pack.taxHeads || [])[0];
    if (!head || typeof pack.setOff !== 'function') return { credit: null, excess: null };
    var outputTax = {},
      i = {};
    outputTax[head] = 100;
    i[head] = 150;
    try {
      var result = pack.setOff({ output: outputTax, input: i }, function (v) {
        return Number(v || 0);
      });
      if (!result.utilised || !result.utilised.length) return { credit: 'No — single-stage; tax on a purchase is its cost', excess: null };
      var extra = Object.keys(result).filter(function (item) {
        return ['utilised', 'payable', 'carried'].indexOf(item) < 0;
      });
      return { credit: 'Yes — input tax set off against output', excess: extra.length ? extra[0] + ' (or carried)' : 'carried forward' };
    } catch (e) {
      return { credit: 'refused: ' + e.message, excess: null };
    }
  }
  /**
   * CTRY-43 · the depreciation row said "company: div40; sole_trader: div40; ..." - the pack's CODE, four times over, which a reader took for a
   * broken cell ("Div"). The row now says the law in words, once per law, with the entity types that follow it. A code this table does not know
   * is spelled out (underscores to spaces), never dropped; the words are the same ones the Labs switcher uses (web lab-kit WORDS).
   */
  var BASIS_WORDS_ = {
    div40: 'Capital allowances (Division 40)',
    schedule_ii: 'Companies Act schedule rates',
    it_act_wdv: 'Income-tax Act written-down value',
    ias16: 'International standard rates (IAS 16)',
    straight_line: 'Same amount every year'
  };
  function spelled_(code) {
    return String(code).replace(/_/g, ' ');
  }
  /** the "Keep records" words: each tax the pack dates a retention row for ("5 years (VAT) · 7 years (corporate tax)"), else its one flat number; null when it states none */
  function retentionWords_(pack) {
    const rows = ((pack && pack.retention) || []).filter((row) => row.to == null);
    if (rows.length) return rows.map((row) => row.years + ' years (' + row.label + ')').join(' · ');
    return pack.retentionYears ? pack.retentionYears + ' years' : null;
  }
  function depreciationOf_(pack) {
    var depRule = pack.depreciation || {},
      bases = depRule.entityBases || {},
      classes = depRule.assetClasses || [],
      laws = [],
      whoInfo = {};
    Object.keys(bases).forEach(function (item) {
      var code = bases[item].basis || bases[item].method;
      var words = bases[item].label || BASIS_WORDS_[code] || (code ? spelled_(code) : 'not stated by the pack');
      if (!whoInfo[words]) {
        whoInfo[words] = [];
        laws.push(words);
      }
      whoInfo[words].push(spelled_(item));
    });
    return {
      how: laws
        .map(function (words) {
          return words + ' — ' + whoInfo[words].join(', ');
        })
        .join('; '),
      lives: classes
        .map(function (item) {
          return item.class + ' ' + (item.life ? item.life + ' y' : item.rate != null ? item.rate + '%' : item.rates ? 'by rate table' : 'not stated by the pack');
        })
        .join(', ')
    };
  }
  function filingOf_(pack, year) {
    var info = returnInfo(pack),
      legacyRow = Object.prototype.hasOwnProperty.call(LEGACY_, pack.id) ? LEGACY_[pack.id] : null;
    if (!info) return { form: legacyRow && legacyRow.returnText ? legacyRow.returnText : null, when: null };
    var stag = pack.returns.staggers ? Object.keys(pack.returns.staggers)[0] : undefined,
      first = null;
    first = (pack.returns.periods({ year: year, fy: year, frequency: info.frequencies[0], stagger: stag }) ||
      [])[0]; /* a refusal is shown in the cell by rulesTable */
    return {
      form: info.name + ' — ' + [info.authority, info.portal].filter(Boolean).join(' · '),
      when:
        info.frequencies.join(' / ') + (first ? '; e.g. ' + (first.label || first.period) + ' due ' + first.due : '') + (stag ? ' (stagger ' + stag + ')' : '')
    };
  }
  var RULES_ = [
    [
      'currency',
      'Currency',
      function (p) {
        return p.currency + ' · ' + decimals_(p.currency) + ' decimals';
      }
    ],
    [
      'symbol',
      'Currency symbol',
      function (p) {
        var text = symbol_(p),
          a = abroad_(p);
        return text ? text.replace(BIDI_, '') + (a && a !== text ? ' · abroad ' + a : '') : null;
      }
    ],
    [
      'money',
      'Money looks like',
      function (p) {
        return looks_(p, 1234567.891);
      }
    ],
    /* A3 (v1.63.0): a line's tax keeps the currency's own decimals (0 JPY · 2 most · 3 OMR KWD BHD); the invoice TOTAL rounds to the pack's unit */
    [
      'rounding',
      'Rounding',
      function (pack) {
        var places = decimals_(pack.currency),
          unit = pack.tax && pack.tax.invoice_round_to;
        return (
          'line tax to ' +
          (places === 0 ? 'whole ' + pack.currency : places + ' decimals') +
          ' · invoice total to ' +
          (unit == null ? 'the line sum' : unit >= 1 ? 'whole ' + pack.currency : unit + ' ' + pack.currency) +
          ' (half up)'
        );
      }
    ],
    [
      'date',
      'Dates look like',
      function (p, o) {
        if (o.year === null) return null;
        var date = new Date(Date.UTC(o.year, 9, 17, 12));
        return (
          date.toLocaleDateString(tag_(p), { timeZone: 'UTC' }) +
          ' · ' +
          date.toLocaleDateString(tag_(p), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        ).replace(BIDI_, '');
      }
    ],
    [
      'langs',
      'Languages',
      function (p) {
        return ((p.locale && p.locale.langs) || []).join(', ') || null;
      }
    ],
    [
      'zones',
      'Time zones',
      function (p) {
        return (p.timeZones || []).join(', ') || null;
      }
    ],
    [
      'address',
      'Address words',
      function (p) {
        var w = meta(p).words || {};
        return w.postcode || w.region ? [w.postcode, w.region === null ? 'no region row' : w.region].filter(Boolean).join(' · ') : null;
      }
    ],
    [
      'year',
      'Financial year starts',
      function (p) {
        var f = p.fiscalYear || {};
        return MONTH_NAMES_[f.startMonth - 1] + ' (' + f.label + ' label)';
      }
    ],
    [
      'statements',
      'Statements follow',
      function (p) {
        return p.basis;
      }
    ],
    [
      'chart',
      'Chart',
      function (p) {
        return (p.groups || []).length + ' groups · ' + (p.ledgers || []).length + ' ledgers';
      }
    ],
    [
      'tax',
      'Tax',
      function (p) {
        return ((p.words && p.words.taxName) || (p.tax && p.tax.scheme)) + ' — heads: ' + (p.taxHeads || []).join(', ');
      }
    ],
    [
      'shelf',
      'Shelf prices',
      function (p) {
        var v = p.tax && p.tax.prices_include_tax;
        return v === true ? 'Include tax' : v === false ? 'Exclude tax — the counter adds it' : v === null ? 'Either — the shop decides' : null;
      }
    ],
    [
      'cashround',
      'Cash rounds to',
      function (p) {
        var r = p.cashRounding;
        return r && r.step_minor ? moneyText_(p, r.step_minor) + ' (cash only; card pays the exact total)' : 'No rounding';
      }
    ],
    [
      'slip',
      'Counter slip title',
      function (p) {
        var s = p.slip;
        if (!s || !s.titles || !s.titles.tax) return null;
        return s.langs
          .map(function (item) {
            return s.titles.tax[item];
          })
          .filter(Boolean)
          .join(' · ');
      }
    ],
    [
      'rates',
      'Rates',
      function (p) {
        var menu = p.tax && packs_() ? packs_().menuAsOf(p.tax) : null; /* the row in force, read without a clock (CTRY-54/85) */
        return (menu && menu.rates ? menu.rates.join('% · ') + '%' : null) + (p.tax && p.tax.stateRates ? " (+ each state's base rate)" : '');
      }
    ],
    [
      'kinds',
      'Supply kinds (rate · input credit)',
      function (pack) {
        var k = (pack.tax && pack.tax.supplyKinds) || {};
        return (
          Object.keys(k)
            .map(function (item) {
              var s = k[item];
              return (s.name || item) + ' ' + (s.rate == null ? 'own rate' : s.rate + '%') + (s.credit ? ' ✓' : ' —');
            })
            .join('; ') || 'by slab (HSN)'
        );
      }
    ],
    [
      'credit',
      'Input tax credit',
      function (p) {
        return creditOf_(p).credit;
      }
    ],
    [
      'excess',
      'Excess input tax',
      function (p) {
        return creditOf_(p).excess;
      }
    ],
    [
      'supply',
      'Tax across a state line',
      function (p) {
        return p.tax && p.tax.supply === 'state' ? 'Split by place of supply (inside vs another state)' : 'One rate country-wide';
      }
    ],
    [
      'rcm',
      'Reverse charge ledger',
      function (p) {
        return (p.taxHeads || []).some(function (item) {
          return p.taxLedgers[item] && p.taxLedgers[item].rcm;
        })
          ? 'Yes'
          : 'Not built';
      }
    ],
    /* the threshold's key differs by pack (AU turnover_minor · others mandatory_minor) — a Country Standard item; no single figure → the pack's own sentence */
    [
      'register',
      'Must register above',
      function (p) {
        var g = (p.tax && p.tax.registration) || {},
          m = g.mandatory_minor != null ? g.mandatory_minor : g.turnover_minor;
        return m != null ? moneyText_(p, m) : g.cite ? g.cite.replace(/ ⚠$/, '') : null;
      }
    ],
    [
      'taxid',
      'Tax ID',
      function (p) {
        var t = taxId(p);
        return t.word ? t.word + (t.hint ? ' (e.g. ' + t.hint + ')' : '') + (t.check ? '' : ' — checked elsewhere') : null;
      }
    ],
    [
      'invoice',
      'A tax invoice must show',
      function (p) {
        return ((meta(p).invoice || {}).requiredLines || []).join(', ').replace(/_/g, ' ') || null;
      }
    ],
    [
      'simplified',
      'Simplified invoice up to',
      function (p) {
        var ti = p.tax && p.tax.taxInvoice;
        return ti && ti.simplified_upto_minor != null ? moneyText_(p, ti.simplified_upto_minor) : null;
      }
    ],
    [
      'return',
      'Tax return',
      function (p, o) {
        return o.year === null ? null : filingOf_(p, o.year).form;
      }
    ],
    [
      'filed',
      'Filed',
      function (p, o) {
        return o.year === null ? null : filingOf_(p, o.year).when;
      }
    ],
    [
      'depreciation',
      'Depreciation',
      function (p) {
        return depreciationOf_(p).how;
      }
    ],
    [
      'lives',
      'Asset lives / rates',
      function (p) {
        return depreciationOf_(p).lives;
      }
    ],
    [
      'records',
      'Keep records',
      function (p) {
        return retentionWords_(p);
      }
    ],
    [
      'voucher',
      'Voucher number',
      function (pack) {
        return (
          pack.voucherFormat +
          ' · series ' +
          Object.keys(pack.voucherSeries || {})
            .map(function (item) {
              return pack.voucherSeries[item];
            })
            .join(' ')
        );
      }
    ],
    [
      'pay',
      'Ways to pay → ledger',
      function (p) {
        var m = (p.chart || {}).paymentModes || {};
        return Object.keys(m)
          .map(function (item) {
            return item + '→' + m[item];
          })
          .join(', ');
      }
    ]
  ];
  /**
   * ⭐ rulesTable({ year }?) → { countries: [{ id, name, verified }], rules: [{ key, name, values: { CC: text | null } }] } — every registered pack's
   * accounting rules, one row per rule. `year` names the year whose first return period is shown (no clock here: the caller hands it). A null value
   * is the pack's silence — painted as "—", never filled in.
   */
  function rulesTable(opts) {
    /* VERIFY-TAX-01 row 27: no clock here and no guessed year: a caller that hands none gets the pack's silence (a dash) on the rows that need one */
    var options = { year: opts && Number.isInteger(opts.year) && opts.year > 0 ? opts.year : null },
      registry = reg_(),
      packs = registry ? registry.list() : [];
    return {
      countries: packs.map(function (item) {
        return { id: item.id, name: item.name, verified: !!item.verified };
      }),
      rules: RULES_.map(function (item) {
        var values = {};
        packs.forEach(function (p) {
          var v;
          try {
            v = item[2](p, options);
          } catch (e) {
            if (!e || !e.refused) throw e; /* a bug is a bug, not a sentence in a cell; only a pack's own refusal is shown there */
            v = 'error: ' + e.message;
          }
          values[p.id] = v == null || v === '' ? null : String(v);
        });
        return { key: item[0], name: item[1], values: values };
      })
    };
  }

  /* ── ⭐ THE MOVE-IN GATE (v1.67.0, move-in W1.1 · DECISIONS 2026-10-18:62) — "the country and its rule has to exactly match". A move-in reads the
      SHOP's pack through packFor (never a fallback) and only that pack's own `moveIn` map; a pack with no map takes no move-in (C2). ── */
  function mapOf_(p) {
    var m = p && p.moveIn;
    return m && typeof m.supplyKindFor === 'function' ? m : null;
  }
  /** moveInFor(code) → { id, pack, map, noTax } — pack null for a country we do not hold, map null for a pack that has no move-in map yet. Never India for an unknown.
   *  noTax (v1.68.0): true only for a pack with NO map that says `moveInNoTax: true` — its owner decided the lanes that carry no tax may move in before the map. */
  function moveInFor(code) {
    var pack = packOf_(code == null ? '' : code),
      map = mapOf_(pack);
    return {
      id: pack
        ? pack.id
        : String(code == null ? '' : code)
            .trim()
            .toUpperCase() || null,
      pack: pack || null,
      map: map,
      noTax: !!(pack && !map && pack.moveInNoTax === true)
    };
  }
  /** the registered packs other than `shopId`, each with its own check / map */
  function others_(shopId) {
    var R = reg_();
    return R
      ? R.list().filter(function (item) {
          return item.id !== shopId;
        })
      : [];
  }
  /** a tax code OUR map does not know (neither maps nor `recognises` it: a code of ours whose meaning is not sourced is held, never foreign) but another pack's map does → which packs know it (exact, as each map matches) */
  function codePacks_(ownMap, rest, source, code) {
    if (ownMap && (ownMap.supplyKindFor(source, code) !== undefined || (typeof ownMap.recognises === 'function' && ownMap.recognises(source, code)))) return [];
    return rest
      .filter(function (item) {
        var m = mapOf_(item);
        return m && m.supplyKindFor(source, code) !== undefined;
      })
      .map(function (item) {
        return item.id;
      });
  }
  /** a tax ID OUR check refuses but another pack's check passes → which packs it belongs to */
  function idPacks_(ownCheck, rest, value) {
    if (ownCheck && ownCheck(value).ok) return [];
    return rest
      .filter(function (item) {
        var c = taxId(item).check;
        return c && c(value).ok;
      })
      .map(function (item) {
        return item.id;
      });
  }
  /**
   * fingerprint(shopCode, { source, codes, taxIds }) → { codes: [{ value, packs }], taxIds: [{ value, packs }] } — the file's own words that belong to ANOTHER
   * country (C3): a tax code another pack's map knows and ours does not, a tax ID another pack's check passes and ours refuses. Empty lists = nothing foreign.
   */
  function fingerprint(shopCode, options) {
    var ownRules = moveInFor(shopCode),
      rest = others_(ownRules.id),
      opt = options || {},
      ownCheck = ownRules.pack ? taxId(ownRules.pack).check : null;
    /** the distinct, trimmed, non-empty words of a list, in order */
    var uniq = function (list) {
      var seen = {};
      return (list || [])
        .map(function (item) {
          return String(item == null ? '' : item).trim();
        })
        .filter(function (item) {
          if (!item || seen[item]) return false;
          seen[item] = 1;
          return true;
        });
    };
    var codes = uniq(opt.codes).map(function (item) {
      return { value: item, packs: codePacks_(ownRules.map, rest, opt.source, item) };
    });
    var ids2 = uniq(opt.taxIds).map(function (item) {
      return { value: item, packs: idPacks_(ownCheck, rest, item) };
    });
    var isForeign = function (x) {
      return x.packs.length > 0;
    };
    return { codes: codes.filter(isForeign), taxIds: ids2.filter(isForeign) };
  }

  /**
   * countryOfTaxId(value) → 'IN' | 'AU' | 'AE' … | null — which ONE country's pack accepts this tax number by its own rule (VERIFY-TAX-01 row 6).
   * Each pack answers by its own check (taxId.check: ABN 11 digits + modulus 89, TRN 15 digits, a UEN, …); a pack that declares
   * registrationForm.idCheck 'profilemap' (India) is answered by the GSTIN check (15 characters, state code, PAN holder letter, check character).
   * ⚠️ UNKNOWN STAYS UNKNOWN: no pack accepts it, or more than one does → null. Never India by default. A format check only: whether the number is registered
   * is the tax authority's answer.
   */
  function countryOfTaxId(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return null;
    var hits = ids().filter(function (id) {
      var p = packOf_(id),
        c = taxId(p).check;
      if (c) return !!c(text).ok;
      var PM = globalRef.CBProfileMap || (typeof require === 'function' ? require('./profilemap') : null);
      var TP = packs_(),
        tp = TP && TP.packFor ? TP.packFor(id) : null;
      return !!(tp && tp.registrationForm && tp.registrationForm.idCheck === 'profilemap' && PM && PM.gstinChecksum(text).ok);
    });
    return hits.length === 1 ? hits[0] : null;
  }

  /**
   * countryOfParty({ country, gstin, profile }) → ISO code | null — the stated country (jurisdiction.countryOf), else the one the tax number's format says (countryOfTaxId).
   * The caller that holds a number and maybe no country asks HERE; null when it cannot be told.
   */
  function countryOfParty(o) {
    var J = globalRef.CBJurisdiction || (typeof require === 'function' ? require('./jurisdiction') : null),
      stated = J ? J.countryOf(o) : null;
    return stated || (o && o.gstin ? countryOfTaxId(o.gstin) : null);
  }

  const EXPORTS = {
    ids: ids,
    packFor: packFor,
    taxId: taxId,
    countryOfTaxId: countryOfTaxId,
    countryOfParty: countryOfParty,
    returnInfo: returnInfo,
    meta: meta,
    contractGaps: contractGaps,
    rulesTable: rulesTable,
    STANDARD: STANDARD_.slice(),
    moveInFor: moveInFor,
    fingerprint: fingerprint
  };

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBCountries (after regulation and the packs). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined')
    root.window.CBCountries = EXPORTS; /* CBCountries, not CBCountry: the web's Country setup screen owns window.CBCountry */
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.111.4 · tax-packs · sha256 21c940119e567b2f5ede6b4369fd2ac2ee19524902f0ffcb296f2bdd590e399b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · tax-packs. Edited ONLY in chitbridge-engines/src/tax-packs.js; every platform adopts a released version of it. */
/*
 * OWNS      a country's tax as data (scheme, supply rule, rate menu, invoice round-off) and the ONE readers of its dated rows: rowAsOf, menuAsOf, rateOnMenu, bandFor, rateInBand, retentionYearsFor.
 * CALLED BY tax.js and tax-slab.js (the rate and the band), gst-returns.js (the dated late fee), country.js, the api and the web (adopted copies, window.CBTaxPacks).
 * FLOW      a seller's country ──▶ packFor ──▶ pack.tax ──▶ a dated row read as of a day ──▶ a rate, a band, a limit or a number of years
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
(function (root) {
  'use strict';
  /**
   * tax-packs.js — WHAT A COUNTRY'S TAX IS, AS DATA. The tax engines hold the arithmetic; this file holds the country.
   *
   * Athi, 2026-09-27: *"we create the tax engine in such a way that it works for any country and each platform can refer
   * this codebase."* So a country is an ENTRY here, never a branch in tax.js. Adding one is a data change with its own tests;
   * the engines do not change.
   *
   * ── WHAT A PACK SAYS ────────────────────────────────────────────────────────────────────────────────────────────
   *   country           ISO 3166-1 alpha-2
   *   scheme            the scheme code a slab and an invoice carry ('GST', 'VAT' …)
   *   supply            how the supply is classified, which decides the heads:
   *                       'state'  — the seller's state against the PLACE OF SUPPLY: same state → split across two heads
   *                                  (CGST + SGST), another state → one head (IGST). India.
   *                       'border' — the seller's country against the buyer's: domestic → the full rate on one head,
   *                                  cross-border → nothing charged (the buyer accounts for it). A VAT country.
   *   rates             the rates the scheme DEFINES, offered as a picker. ⚠️ A MENU, NOT A MAPPING: it says which numbers
   *                     are legal to type, not which one a product attracts (that is per HSN, and the merchant's).
   *   invoice_round_to  the unit the invoice TOTAL rounds to; the difference is declared as RndOffAmt, never hidden.
   *   source            where the rule comes from, so it can be checked rather than believed.
   *
   * ⭐ DEFAULT_COUNTRY is the pack a party with NO country is read under. It is India because every invoice this engine has
   * ever produced was read that way — the default is not new, it is NAMED here instead of being a bare 'GST' inside tax.js.
   * ⚠️ A scheme with no pack (a slab citing 'VAT' before its country is written) keeps the behaviour it always had: the
   * border rule, and a whole-unit round. That round is wrong for most VAT countries — a pack for the country fixes it.
   *
   * ── ZERO DEPENDENCIES · DATA ONLY ───────────────────────────────────────────────────────────────────────────────
   */
  /* ⭐ v1.21.0 (core-vs-packs a2): the India tax pack moved, unchanged, to src/reg-in.js (its `tax` member). PACKS.IN is that same frozen object.
   v1.28.0 (review fix): no second registry — PACKS is read from the regulation registry (every registered pack's `tax` member), as accounts-packs reads its chart. */
  var REG_ = typeof CBRegulation !== 'undefined' && CBRegulation && CBRegulation.list ? CBRegulation : null;
  if (!REG_ && typeof require === 'function') REG_ = require('./regulation');
  if (!REG_)
    throw new Error(
      'tax-packs.js needs regulation.js (CBRegulation, with the India pack) loaded before it — add the regulation scripts ahead of this one on the page; see the CHANGELOG, v1.28.0.'
    );
  const PACKS = Object.freeze(
    REG_.list().reduce(function (total, item) {
      if (item.tax) total[item.id] = item.tax;
      return total;
    }, {})
  );

  const DEFAULT_COUNTRY = REG_.DEFAULT;

  /** packFor('in') → the pack for that country, or null. Case and spaces do not matter; an unknown country is null, never a guess. */
  function packFor(country) {
    const c = String(country == null ? '' : country)
      .trim()
      .toUpperCase();
    return Object.prototype.hasOwnProperty.call(PACKS, c) ? PACKS[c] : null;
  }

  /** packForScheme('gst') → the pack whose scheme that is, or null. One scheme, one pack — a second would be ambiguous. */
  function packForScheme(scheme) {
    const s = String(scheme == null ? '' : scheme)
      .trim()
      .toUpperCase();
    for (const k of Object.keys(PACKS)) if (PACKS[k].scheme === s) return PACKS[k];
    return null;
  }

  /**
   * rcmCategoryFor(pack, { id?, code? }) → the reverse-charge category (by id, or the first whose code prefix the SAC / HSN starts with), or null.
   * A lookup in the pack's DATA — it decides nothing about who pays; tax.determine applies the supplier's registration to it.
   */
  function rcmCategoryFor(pack, q) {
    const list = (pack && pack.rcm && pack.rcm.categories) || [],
      x = q || {};
    if (x.id != null && x.id !== '') {
      const id = String(x.id);
      for (const c of list) if (c.id === id) return c;
      return null;
    }
    return byCode(list, x.code);
  }

  /**
   * byCode(list, code) → the first row whose `codes` holds a prefix the SAC / HSN starts with, or null. THE one prefix matcher (v1.72.0):
   * rcmCategoryFor and suggestFor both call it, so the two lists can never match differently. Spaces inside the code are ignored; a blank code is null.
   */
  function byCode(list, code) {
    const cleanCode = String(code == null ? '' : code).replace(/\s+/g, '');
    if (!cleanCode) return null;
    for (const row of Array.isArray(list) ? list : []) for (const prefix of row.codes || []) if (cleanCode.indexOf(prefix) === 0) return row;
    return null;
  }

  /**
   * suggestFor(pack, code) → the pack's SUGGESTED rate row for that SAC / HSN (`{ id, codes, rate, itc, name, note, from, cite, status }`), or null.
   * A screen OFFERS it with its citation; the shop taps "Use" or does not. ⚠️ Never applied by itself, and tax-slab.resolve never reads it
   * (DECISIONS 2026-10-24 "yes F5" (a)). A pack without `suggest` (AU · AE …) answers null, never a guess.
   */
  function suggestFor(pack, code) {
    return byCode((pack && pack.suggest) || [], code);
  }

  /**
   * menuAsOf(pack, asOf?, zone?) → the rate menu in force on `asOf` (YYYY-MM-DD; a Date is read as the day in the shop's IANA `zone`, UTC when none): `{ from, to, rates, cite, … }` from the pack's dated `rate_menu`
   * (ACC-2 / W-IN-1, v1.72.0). An OMITTED `asOf` → the row still in force (`to` null): the menu a picker offers today, read without a clock; `null` / '' / unreadable → null (CTRY-83).
   * A pack with no `rate_menu` answers its flat `rates` in the same row shape, whatever the date; no pack → null; a date before the first row → null.
   * ⚠️ A slab or bill is checked against the menu OF ITS OWN DATE, never today's: that is how an issued 12% bill is never flagged after 22 Sep 2025.
   */
  function menuAsOf(pack, asOf, zone) {
    if (!pack || !pack.rates) return null;
    const rows = Array.isArray(pack.rate_menu) ? pack.rate_menu : null;
    if (!rows || !rows.length) return { from: null, to: null, rates: pack.rates, cite: pack.source || null };
    if (asOf === undefined) return rowInForce_(rows);          /* CTRY-83: only an OMITTED date reads the open row; null and '' are a date that was meant and is missing = no menu */
    return rowAsOf(rows, asOf == null || asOf === '' ? 'none' : asOf, zone);
  }
  /* the row with no end date (the law today), else the last row written */
  function rowInForce_(rows) {
    for (const row of rows) if (row.to == null) return row;
    return rows[rows.length - 1];
  }

  /**
   * rateOnMenu(pack, rate, asOf) → { ok, on_menu, row_from, status, only, why } — may a slab or bill dated `asOf` carry `rate`? v1.81.0 (CTRY-68).
   * Reads menuAsOf, so the answer is the dated DATA row of that day: 12 is on the menu on 2025-09-21 and not on 2025-09-22; 28 is on the 22 Sep 2025 row only
   * for the class its `only` line names (`only` is returned so a screen can say it). `status` is the row's 'confirmed' | 'unconfirmed' (the screen shows it).
   * An omitted date → the row in force (no clock); null or '' → no menu (CTRY-83). A day with no menu row answers on_menu false with the reason.
   */
  function rateOnMenu(pack, rate, asOf, zone) {
    const row = menuAsOf(pack, asOf, zone);
    if (!row) return { ok: true, on_menu: false, row_from: null, status: null, only: null, why: asOf == null || asOf === '' ? 'no date was given, so no rate menu can be named' : 'no GST rate menu was in force on ' + dayOf_(asOf, zone) };
    const has = Array.prototype.indexOf.call(row.rates, Number(rate)) >= 0;
    const only = row.only && row.only[Number(rate)] ? row.only[Number(rate)] : null;
    return {
      ok: true,
      on_menu: has,
      row_from: row.from,
      status: row.status || null,
      only: only,
      why: has ? (only ? rate + '% is on the menu only for: ' + only : null) : rate + '% is not on the menu in force from ' + row.from + ' (' + row.cite + ')'
    };
  }

  /** the YYYY-MM-DD day of a date: a string by its first ten characters; a real Date by the calendar day in the shop's IANA `zone` (UTC when none or unknown), never the machine's zone (CTRY-83) */
  function dayOf_(asOf, zone) {
    if (!(asOf instanceof Date)) return String(asOf).slice(0, 10);
    if (isNaN(asOf.getTime())) return '';
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: zone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(asOf); } catch (e) { return asOf.toISOString().slice(0, 10); }
  }

  /** a bill day is YYYY-MM-DD exactly: the one date-shape check (tax.js, tax-slab.js); an instant sliced to a date would be the UTC day, not the shop's */
  const isBillDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

  /** is a dated row in force on `asOf`? No asOf = the row still open (`to` null), read without a clock; an unreadable date = in force nowhere */
  function inForce_(row, asOf, zone) {
    if (asOf == null || asOf === '') return row.to == null;
    const wantedDay = dayOf_(asOf, zone);
    return /^\d{4}-\d{2}-\d{2}$/.test(wantedDay) && row.from <= wantedDay && (row.to == null || wantedDay <= row.to);
  }

  /**
   * rowAsOf(rows, asOf) → the DATED row in force on `asOf` (YYYY-MM-DD): `from <= day` and (`to` null or `day <= to`), else null. THE one dated-row reader of a pack's
   * moving facts (price bands, late fee, penalty unit, retention), so no two of them read "in force" differently. No `asOf` → the row still open (`to` null), read without a
   * clock, as menuAsOf does. An unreadable date answers null, never the open row. Rows are the pack's own DATA.
   */
  function rowAsOf(rows, asOf, zone) {
    for (const row of Array.isArray(rows) ? rows : []) if (inForce_(row, asOf, zone)) return row;
    return null;
  }

  /**
   * retentionYearsFor(pack, kinds, asOf) → the years a person in these taxes keeps records: the LONGEST `years` among the pack's dated `retention` rows whose `kind` is in `kinds`
   * and that are in force on `asOf` (none = the open rows). A pack with no `retention` rows, or no row for these kinds, answers its flat `retentionYears` (or null). Pure data read.
   */
  function retentionYearsFor(pack, kinds, asOf) {
    const wanted = Array.isArray(kinds) ? kinds : [];
    const years = ((pack && pack.retention) || []).filter((row) => wanted.indexOf(row.kind) >= 0 && inForce_(row, asOf)).map((row) => row.years);
    if (years.length) return Math.max.apply(null, years);
    return pack && typeof pack.retentionYears === 'number' ? pack.retentionYears : null;
  }

  /**
   * bandFor(pack, code, asOf) → the price-band row (pack.price_bands, dated) that names this SAC / HSN on `asOf`, or null. A row names codes by prefix (`codes`) minus the
   * prefixes it excepts (`except`); the match is byCode's, so it can never differ from the other code lists. A pack with no `price_bands`, a blank code, a code no row names
   * or a day no row covers answers null: the line keeps the rate it carried.
   */
  function bandFor(pack, code, asOf) {
    for (const row of (pack && pack.price_bands) || []) {
      if (inForce_(row, asOf) && byCode([row], code) && !byCode([{ codes: row.except || [] }], code)) return row;
    }
    return null;
  }

  /**
   * rateInBand(band, netMinor, pieces, inclusive) → { rate, side: 'up_to' | 'above' } — the rate a price band gives a line. `netMinor` is the line's value in minor units (a whole integer, after
   * discount, as the shop states it) and `pieces` its quantity: the value per piece is at or below `up_to_minor` exactly when netMinor <= up_to_minor × pieces, so the test is on integers, never a
   * division (exactly the limit is the LOWER side; one minor unit more is the upper). The limit is on the TRANSACTION (taxable) value, so a TAX-INCLUSIVE value (`inclusive`) is compared on the
   * taxable value it holds at the band's LOWER rate: netMinor × 100 <= up_to_minor × pieces × (100 + rate_up_to). A bad band, quantity or value answers null.
   */
  function rateInBand(band, netMinor, pieces, inclusive) {
    const count = Number(pieces),
      value = Number(netMinor);
    if (!band || !(band.up_to_minor > 0) || !(count > 0) || !Number.isFinite(value) || value < 0) return null;
    const factor = inclusive ? 100 + Number(band.rate_up_to) : 100;
    const atOrBelow = Number((value * 100).toPrecision(15)) <= Number((band.up_to_minor * count * factor).toPrecision(15));
    return { rate: atOrBelow ? band.rate_up_to : band.rate_above, side: atOrBelow ? 'up_to' : 'above' };
  }

  /**
   * openingCarry(tax, basis, reported) → what an open invoice/bill carried in at the start date does when it is paid, read from the pack's `timing` row (country-neutral: no country named).
   *   null when the pack has no timing row or the basis is unknown / not one the pack offers (an unknown stays unknown, never defaulted)
   *   { carry: 'already_reported' | 'report_at_start' | 'on_payment' | null, ask: null | 'reported_on_earlier_return', cite, status }
   *   already_reported: tax went on an earlier return, so payment reports nothing · on_payment: tax is reported in the period of payment · report_at_start: invoiced but never on a return, so the first period carries it
   */
  function openingCarry(tax, basis, reported) {
    var t = tax && tax.timing;
    if (!t || t.bases.indexOf(basis) < 0) return null;
    var carry = t.opening[basis], ask = null;
    if (carry === 'already_reported') {
      if (reported === false) carry = 'report_at_start';
      else if (reported !== true) { carry = null; ask = 'reported_on_earlier_return'; }
    }
    return { carry: carry, ask: ask, cite: t.cite, status: t.status };
  }

  const EXPORTS = { PACKS,openingCarry, DEFAULT_COUNTRY, packFor, packForScheme, rcmCategoryFor, byCode, suggestFor, menuAsOf, rateOnMenu, rowAsOf, retentionYearsFor, bandFor, rateInBand, isBillDay };

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBTaxPacks. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBTaxPacks = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.112.0 · tax-slab-words · sha256 d938d89e95088644c0f3e2d51b5cb0ac284235a28a9994feb06810766060138f — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/tax-slab-words.js — the long sentence a screen shows for a resolved tax slab; edited ONLY in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      wording
 * OWNS      describeLong: the one long sentence a screen shows for a resolved slab ("GST 5% · on this product", "Cites slab X, which is not active here. ...")
 * CALLED BY tax-slab.js describe (the short chip form stays there: it reads the tax packs)
 * FLOW      a resolved slab answer ──▶ describeLong ──▶ one sentence; no pack, no clock, no host
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note Moved out of tax-slab.js describe (the file was over its size baseline), split into small named parts; every sentence is the same word for word. Pure.
  /** " ⚠️ Its categories disagree — A 5% vs B ? — cite a slab on the product to settle it." when the answer carries two or more clashing categories, else '' */
  function clashWords(answer) {
    return answer && Array.isArray(answer.conflict) && answer.conflict.length > 1
      ? ' ⚠️ Its categories disagree — ' +
          answer.conflict
            .map((item) => (item.category_name || item.category_id) + ' ' + (item.rate === null || item.rate === undefined ? '?' : item.rate + '%'))
            .join(' vs ') +
          ' — cite a slab on the product to settle it.'
      : '';
  }
  /** the slab's name and rate: "GST 5%", "Name — 5%", or "a slab" when it has no rate */
  function headWords(answer) {
    const named = answer.name ? answer.name : answer.rate === null ? 'a slab' : 'GST ' + answer.rate + '%';
    return named + (answer.rate !== null && answer.name ? ' — ' + answer.rate + '%' : '');
  }
  /** where the answer came from: the product, a category (and the one it inherits from), or the catalogue default */
  function sourceWords(answer) {
    if (answer.source === 'product') return 'on this product';
    if (answer.source !== 'category') return 'catalogue default';
    return 'from category ' + (answer.via_category_name || 'it belongs to') + (answer.inherited_from ? ' (inherits ' + answer.inherited_from + ')' : '');
  }
  /** describeLong(resolved) → the long sentence; resolved is the answer of tax-slab resolve (null-safe) */
  function describeLong(resolved) {
    const dead = resolved && resolved.unresolved && resolved.cited ? 'Cites slab "' + resolved.cited + '", which is not active here. ' : '';
    if (!resolved || resolved.source === 'none')
      return dead
        ? dead + 'Nothing below it answers either — attach another slab, or set a category or catalogue default.'
        : 'Not set — no slab on the product, its categories or the catalogue.';
    const pending = resolved.pending ? ' · not confirmed in force (starts ' + resolved.effective_from + ')' : '';
    return dead + (dead ? 'Using ' : '') + headWords(resolved) + ' · ' + sourceWords(resolved) + pending + clashWords(resolved);
  }

  const EXPORTS = { describeLong };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBTaxSlabWords (loaded before tax-slab.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBTaxSlabWords = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.112.0 · tax-slab · sha256 387e3756a90d9ec79fcfeb0477afc1699c6a2be7c08fc4aa47d37fa598906fd9 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · tax-slab. Edited ONLY in chitbridge-engines/src/tax-slab.js; every platform adopts a released version of it.
 * OWNS      which tax slab answers for a product (its own, its category's, the catalogue's) and WHO answered; `pending` for a slab dated after the shop day.
 * CALLED BY the api (lib/tax-lines, lib/catalogue-view, routes/catalogue), the counter and the catalogue screens, via the adopted tag.
 * FLOW      item_data + face + slabs + categories (+ asOf = the shop day) ──▶ resolve ──▶ { slab_id, rate, source, pending } ──▶ applyToLine · describe
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note Which slab answers for this product, and WHO answered. Pure — no I/O, no DB, no rate table.
  /**
   * tax-slab.js — a named tax slab, cited by a product, inherited when it is not.
   *
   * Athi, 2026-09-03: *"in india tax is not simple, each product has different tax criteria, so it has to be
   * product specific, but there are slabs, so define slab and attach the slab to the product, check how other
   * products are doing"*.
   *
   * ── ⭐⭐ WHAT THE OTHER PRODUCTS DO, AND WHAT WAS TAKEN FROM THEM ────────────────────────────────────────────────
   *
   * Tally, Zoho Books and Odoo all land on the SAME shape, independently, which is the strongest evidence a shape
   * is right: **a named tax rate is its own record, a product points at it, and an unset product inherits.**
   *
   *   Tally      "GST Rate Details" set at Stock Item · Stock Group · Company — the item's own answer wins, else
   *              the group's, else the company's. That THREE-LEVEL fallback is the part copied here verbatim.
   *   Zoho       a "Tax" record (name + rate), selected on an item; unset items fall to the org default.
   *   Odoo       `account.tax` records, defaulted per product category (`property_account_..._categ_id`).
   *
   * ⚠️ NOT COPIED — their tax ENGINE. Odoo's `account.tax` carries computation modes, sequences and repartition
   * lines because it also POSTS the entries. We do not post; `tax.js` determines and stops. Importing their engine
   * would be importing an accounting ledger we do not have.
   *
   * ⚠️⚠️ AND STILL NO RATE TABLE. `tax.js` says it plainly and it holds here: this file ships **no** rates. The
   * merchant authors the slabs — "GST 5%", "GST 18%" — as `definition` rows they own, version and freeze. A rate
   * hard-coded in our repository would be wrong silently, wrong for everyone, and discovered at filing time.
   * `GST_SLAB_RATES` below is a list of the rates the SCHEME defines, offered as a picker; it is not a mapping from
   * any product to any rate, and nothing here resolves one.
   *
   * ── ⭐ THE SHAPE IS defaults.js's, DELIBERATELY ────────────────────────────────────────────────────────────────
   * `defaults.js` already says "the catalogue declares it, a row overrides it, and we know which answered", and
   * returns `{ value, from }` for exactly that reason. This is the same rule with one extra rung in the middle (the
   * category), so it returns the same kind of answer — a value AND the source that produced it — using the same
   * vocabulary. It is deliberately NOT registered in `DEFAULTABLE`: that registry decides which keys earn a
   * SPREADSHEET COLUMN, and a slab must never be one (see the SYSTEM field note in column-rules.js).
   *
   * ── ZERO DEPENDENCIES · TIER A ─────────────────────────────────────────────────────────────────────────────────
   */

  /**
   * The rates the GST scheme itself defines. ⚠️ A MENU, NOT A MAPPING — this says which numbers are legal to type,
   * not which one any product attracts. That second question is per-HSN, changes at every Council meeting, and is
   * the merchant's (or their CA's) to answer. Offering it as a picker stops "18.5" being typed; it decides nothing.
   * ⭐ 2026-09-28: THE NUMBERS LIVE IN THE INDIA PACK (tax-packs: IN.rates) — GST_SLAB_RATES below reads them there, so
   * the menu is changed as data, once, for every surface.
   */
  /* ⭐ THE COUNTRY IS DATA (tax-packs, 2026-09-28): found wherever this runs — window.CBTaxPacks on a page (the bundle
   loads it first), lib/tax-packs.js on the server. ⚠️ It FAILS LOUDLY when absent: there is no second copy of a country's
   rules in here to fall back to, and a quiet default would be exactly the second copy the packs exist to remove. */
  var PACKS_ = null;
  var WORDS_ = (root && root.CBTaxSlabWords) || (typeof require === 'function' ? require('./tax-slab-words') : null); /* the long sentence of describe lives in src/tax-slab-words.js, loaded first */
  /* a slab that names no scheme belongs to the DEFAULT country's (tax-packs: India → 'GST', as it always did) */
  function homeScheme_() {
    var P = taxPacks_();
    return P.packFor(P.DEFAULT_COUNTRY).scheme;
  }
  function taxPacks_() {
    var P =
      typeof CBTaxPacks !== 'undefined' && CBTaxPacks.packFor
        ? CBTaxPacks
        : root.window && root.window.CBTaxPacks && root.window.CBTaxPacks.packFor
          ? root.window.CBTaxPacks
          : PACKS_;
    if (P === null && typeof require === 'function') {
      try {
        P = PACKS_ = require('./tax-packs');
      } catch (_) {
        P = PACKS_ = false;
      }
    }
    if (!P || !P.packFor)
      throw new Error("the tax-packs engine is not loaded — load it before this one (a country's tax rules are data, and without them nothing can be decided)");
    return P;
  }

  /** The key a product cites a slab by. ⚠️ Named once — the web mirror, the RESERVED list and the SYSTEM field all
    have to agree, and three string literals is how they stop agreeing. */
  const SLAB_KEY = 'tax_slab';
  const SLAB_NAME_KEY = 'tax_slab_name';
  const RATE_KEY = 'gst_rate';
  const KIND_KEY = 'tax_kind'; /* the pack's supply-kind id, beside the rate (see kindWord_) */

  /** WHY a 0% slab is 0 — the returns' own words (gst-returns table 8 · 3.1(c) / (e)): nil-rated · exempt · outside the tax. One list, read by slabOf. */
  const NIL_KINDS = Object.freeze(['nil', 'exempt', 'non_gst']);

  /* TAX-02 F1: a blank (null · '' · whitespace) is NO number, never 0 — Number('') and Number(null) are 0 and read as a nil-rated slab */
  const num = (v) => {
    if (v === null || (typeof v === 'string' && v.trim() === '')) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const blank = (v) => v === null || v === undefined || String(v).trim() === '';
  /** TAX-EXPLICIT: a cess the slab or product DECLARES (a non-blank value) that is not a number is UNREADABLE: the line is refused, never read as no cess. A blank / absent cess is no cess (a known rate, no extra component: SAFE). */
  const cessUnreadable_ = (raw) => !blank(raw) && num(raw) === null;
  /** the cess a product carries beside its copied rate: `cess` (0 when blank), and `cess_unreadable` when it declared one that is not a number */
  const cessOfProduct_ = (it) => Object.assign({ cess: num(it.cess_rate) === null ? 0 : num(it.cess_rate) }, cessUnreadable_(it.cess_rate) ? { cess_unreadable: true } : {});
  const nilKindOf = (word) => (NIL_KINDS.indexOf(word) >= 0 ? word : null);
  /* the slab's declared nil word, as `{ nil_kind }` to assign, or nothing — so a slab without one keeps its exact shape */
  const nilOf_ = (slab) => (slab && slab.nil_kind ? { nil_kind: slab.nil_kind } : {});
  /* SUPPLY KIND (AE-F-11, ACC-290): `tax_kind`, the id of one row of the SHOP PACK's own kind table (reg-ae zero_rated · exempt, reg-au gst_free · input_taxed), stored beside the rate.
     It is the engine's own spelling (trim · lower case · "-" as "_", tax.js) and nothing else is decided here: the pack's table is the judge, at the catalogue door and at send.
     No default, ever: a 0% slab that names no kind stays UNKNOWN. India's `nil_kind` is another fact and is not touched. Present only when declared, so every slab keeps its shape. */
  const kindWord_ = (word) => (blank(word) ? null : String(word).trim().toLowerCase().replace(/-/g, '_') || null);
  const kindOf_ = (slab) => (slab && kindWord_(slab.tax_kind) ? { tax_kind: kindWord_(slab.tax_kind) } : {});

  /**
   * normalise(definition) → { id, name, rate, cess, hsn, effective_from, label } | null
   *
   * Accepts a raw `definition` row (with `rules` joined on) OR the flattened shape the front end keeps
   * (`{ id, name, rules }`), because both exist and a second reader is how the two drift.
   */
  function slabOf(def) {
    const d = def || {};
    const id = d.definition_id || d.id || null;
    if (!id) return null;
    /* ⚠️ IDEMPOTENT. A slab that has ALREADY been normalised (no `rules`, a top-level `rate`) must survive a second
     pass unchanged — the send path handed the shelf's normalised slabs back in as an array and every rate came out
     null, so every chit line went unrated while the product page beside it showed 18% ([TAX-03], 2026-09-05). */
    const r = d.rules && typeof d.rules === 'object' ? d.rules : d.rules === undefined && d.rate !== undefined ? d : {};
    const rate = num(r.rate);
    const slab = {
      id: String(id),
      name: String(d.name || r.label || '').trim(),
      /* ⚠️ `null`, NOT 0, when no rate is declared. Zero is a REAL GST answer (exempt/nil-rated goods), so
       defaulting an unanswered slab to 0 would make "nobody said" indistinguishable from "nil-rated" — and the
       invoice would look correct while charging nothing. */
      rate,
      cess: num(r.cess) === null ? 0 : num(r.cess),
      hsn: Array.isArray(r.hsn) ? r.hsn.map(String).filter(Boolean) : blank(r.hsn) ? [] : [String(r.hsn)],
      effective_from: blank(r.effective_from) ? null : String(r.effective_from),
      label: String(r.label || d.name || '').trim(),
      /* The scheme the slab belongs to — GST unless the governance layer says otherwise (b202: DE-VAT-19 …). tax.js
       reads it off the line to pick the head: CGST/SGST/IGST for GST, ONE head for a VAT-type scheme. */
      scheme:
        String(r.scheme || homeScheme_())
          .trim()
          .toUpperCase() || homeScheme_()
    };
    /* ⭐ v1.72.0 (F5 E1, critic 5): WHY a 0% slab is 0 — `nil_kind` 'nil' | 'exempt' | 'non_gst', the word GSTR-1 table 8 files it under.
     Present only when the slab declares it (a merchant's "Exempt" slab), so every slab authored before keeps its shape and the returns'
     default ('nil') stands. Never an `exempt: true` flag beside it: one word, one slot. */
    if (cessUnreadable_(r.cess)) slab.cess_unreadable = true;
    return withNilKind_(slab, r, d);
  }
  function withNilKind_(slab, rules, definition) {
    const nilKind = nilKindOf(rules.nil_kind || definition.nil_kind);
    if (nilKind) slab.nil_kind = nilKind;
    const kind = kindWord_(rules.tax_kind || definition.tax_kind);
    if (kind) slab.tax_kind = kind;
    return slab;
  }

  /**
   * ⭐ inputOf(itemRow) → the `item_data` resolve() reads, built ONCE for every host (v1.72.0, F5 E1, critic 2).
   *
   * The till built its own narrowed copy in five places ({ name, tax_slab, hsn, category }) and the api projected a sixth: a rate typed on the
   * item (`gst_rate`) never reached the counter and billed 0%. This is the one builder: it reads the slab citation and its travelling copy
   * (tax_slab · tax_slab_name · gst_rate · cess_rate), the categories (`categories[]`, or the legacy single `category`, exactly as
   * categoryIdsOf does) and the code the invoice stamps (`hsn || sac`). Accepts the row (`{ item_data }`) or the item_data itself.
   * ⚠️ It NEVER reads `code` as an HSN (critic 12): a shop code "D01" would land on a tax invoice. `code` is for a SUGGESTION (tax-packs.suggestFor),
   * which the caller asks for and the shop accepts; it is never a rate. Keys that are blank are left out, so "nobody said" stays distinguishable.
   */
  function inputOf(itemRow) {
    const row = itemRow && typeof itemRow === 'object' ? itemRow : {};
    const data = row.item_data && typeof row.item_data === 'object' ? row.item_data : row;
    const out = {};
    for (const key of [SLAB_KEY, SLAB_NAME_KEY, RATE_KEY, KIND_KEY, 'cess_rate']) if (!blank(data[key])) out[key] = data[key];
    const cats = categoryIdsOf(data);
    if (cats.length) out.categories = cats;
    const code = !blank(data.hsn) ? data.hsn : !blank(data.sac) ? data.sac : null;
    if (code !== null) out.hsn = String(code).replace(/\s+/g, '');
    return out;
  }

  /** Index a list of slab definitions by id. Tolerant of a list that is already normalised. */
  function indexSlabs(list) {
    const lookup = new Map();
    for (const d of Array.isArray(list) ? list : []) {
      const s = slabOf(d);
      if (s) lookup.set(s.id, s);
    }
    return lookup;
  }

  /** The category ids a product cites — BOTH shapes, the same rule core.js's catgIdsOf follows. */
  function categoryIdsOf(item_data) {
    const d = item_data || {};
    if (Array.isArray(d.categories)) return d.categories.map(String).filter(Boolean);
    if (d.category) return [String(d.category)]; // legacy single — read, never written again
    return [];
  }

  /**
   * ⭐⭐ resolve({ item_data, face, slabs, categories, asOf }) → the answer AND who gave it.
   *
   *   { slab_id, rate, cess, name, hsn, source, effective_from, pending }
   *
   * `source` ∈ 'product' | 'category' | 'catalogue' | 'none' — the same "which one answered" contract defaults.js
   * returns, because a screen that shows a rate without saying where it came from cannot be argued with. "GST 5% —
   * from category Grains" is checkable; a bare "5%" is a number someone has to trust.
   *
   * INPUTS
   *   item_data   the product row (free-form jsonb).           `item_data.tax_slab` is a definition_id.
   *   face        the catalogue face.                          `face.tax.default_slab` is a definition_id.
   *   slabs       kind:'tax' definitions — array or Map.
   *   categories  kind:'category' definitions — array or Map.  `rules.default_slab` is a definition_id.
   *   asOf        the SHOP's day, exactly YYYY-MM-DD, for the effective_from check. No default: with no asOf (or one not in that
   *               shape) a DATED slab stays `pending` (cannot be confirmed in force, so applyToLine does not stamp it); an undated slab is never pending. The engine reads no clock,
   *               and the UTC day is never the shop's (an IN/AU/AE shop between local and UTC midnight would get yesterday).
   *
   * ⚠️⚠️ THE ORDER IS TALLY'S AND IT IS NOT NEGOTIABLE: the product's own citation wins outright, then the FIRST
   * category it sits in that declares one, then the catalogue. Reversing any pair would make the general answer
   * override the specific one — which is the whole reason a per-product slab exists.
   *
   * ⚠️ A PRODUCT IN THREE CATEGORIES TAKES THE FIRST THAT ANSWERS, in the order the product lists them. Two
   * categories with different slabs is a genuine ambiguity that no rule here can settle honestly, so the choice is
   * DECLARED (first wins, and the answer names which category it was) rather than hidden behind a max/min. The
   * caller can see the source and say so.
   */
  function resolve(input) {
    const inp = input || {};
    const it = inp.item_data && typeof inp.item_data === 'object' ? inp.item_data : {};
    const face = inp.face && typeof inp.face === 'object' ? inp.face : {};
    const slabs = inp.slabs instanceof Map ? inp.slabs : indexSlabs(inp.slabs);
    const cats =
      inp.categories instanceof Map
        ? inp.categories
        : new Map((Array.isArray(inp.categories) ? inp.categories : []).map((item) => [String(item.definition_id || item.id), item]));

    const answer = (slab, source, extra) =>
      Object.assign(
        Object.assign(nilOf_(slab), kindOf_(slab), slab && slab.cess_unreadable ? { cess_unreadable: true } : {}),
        {
          slab_id: slab ? slab.id : null,
          rate: slab ? slab.rate : null,
          cess: slab ? slab.cess : 0,
          name: slab ? slab.name || slab.label : null,
          scheme: slab ? slab.scheme || homeScheme_() : null,
          hsn: slab ? slab.hsn : [],
          effective_from: slab ? slab.effective_from : null,
          /**
           * ⚠️ A SLAB DATED IN THE FUTURE IS REPORTED, NOT SKIPPED. Silently falling through to the catalogue default
           * because a rate starts next month would charge the OLD rate with nothing on screen to say why — the same
           * class of failure as tax.js's "unknown place of supply", and the same answer: say it, let the caller decide.
           */
          pending: !!(slab && slab.effective_from && !(taxPacks_().isBillDay(inp.asOf) && slab.effective_from <= inp.asOf)) /* a dated slab not confirmed in force by the shop day is pending, never judged on the UTC day */,
          source
        },
        extra || {}
      );

    /* 1 · the product's own citation. */
    const own = blank(it[SLAB_KEY]) ? null : String(it[SLAB_KEY]);
    if (own) {
      const s = slabs.get(own);
      /**
       * ⚠️⚠️ AN UNRESOLVABLE ID FALLS BACK TO THE TRAVELLING COPY, NOT TO THE CATEGORY. A counterparty holding my
       * product in THEIR copy cannot resolve MY definition_id and never will ([[reference-cb-core-principle]]) —
       * but the rate rode along beside it. Inheriting their own category's slab instead would silently re-rate my
       * goods under their tax rules, which is exactly the wrong answer and looks completely reasonable.
       */
      if (s) return answer(s, 'product');
      const copied = num(it[RATE_KEY]);
      if (copied !== null) {
        return answer(
          {
            id: own,
            name: String(it[SLAB_NAME_KEY] || '').trim() || null,
            rate: copied,
            ...cessOfProduct_(it),
            hsn: [],
            effective_from: null,
            tax_kind: it[KIND_KEY]
          },
          'product',
          { unresolved: true }
        );
      }
      /* ⭐ THE CITATION IS DEAD — FALL THROUGH, AND SAY SO. Athi, 2026-09-05: "for some reason an existing slab can be
       made unavailable — retired, a jurisdiction change, mismanagement — the engine should detect that and allow
       another one to attach." The chain continues (category → catalogue); the answer carries `cited` and
       `unresolved: true` so every screen says "cites X, which is not active — using Y", and the product pane offers
       the attach. Only when NOTHING below answers is the source 'none'. (Until today this returned 'none' here —
       "say so rather than inherit" — which left a product with a good category default showing no rate at all.) */
      return Object.assign(resolveBelow(it, cats, slabs, face, answer), { unresolved: true, cited: own });
    }
    return resolveBelow(it, cats, slabs, face, answer);
  }

  /* The rungs below the product's own citation — ONE function, reached with or without a dead citation above it. */
  function resolveBelow(it, cats, slabs, face, answer) {
    /**
     * 1b · a BARE RATE with no slab. `gst_rate` is a declarable catalogue column with a full synonym set in
     * csv-preflight, so a merchant who imports a sheet of HSN codes and GST rates has typed the answer already.
     * Returning 'none' beside a row that plainly states 18 would be the software disagreeing with the data in front
     * of it. It is the PRODUCT's own answer, so it ranks exactly where a slab citation does.
     */
    const bare = num(it[RATE_KEY]);
    if (bare !== null) {
      return answer(
        {
          id: null,
          name: String(it[SLAB_NAME_KEY] || '').trim() || null,
          rate: bare,
          ...cessOfProduct_(it),
          hsn: [],
          effective_from: null, tax_kind: it[KIND_KEY]
        },
        'product'
      );
    }

    /* 2 · the first category that declares one, in the product's own order. */
    /* ⭐ EVERY CATEGORY IS HEARD, AND A DISAGREEMENT IS SAID. Athi, 2026-09-05: "what if the product is in two or more
     categories and they are in different slabs?" — until today the first category with a slab won, in list order,
     silently. Now the first still answers (nothing goes blank), but when the categories name DIFFERENT slabs the
     answer carries `conflict` and every screen says so: the product must cite a slab itself. */
    /* ⭐ A CATEGORY INHERITS ITS PARENT'S SLAB. Athi, 2026-09-05: "I applied 5% for the top category — this means it
     should automatically reflect the categories underneath?" Yes: a category that names no slab asks its parent
     (`rules.parent`), up the tree, and the answer says which ancestor spoke. */
    const heard = [];
    for (const cid of categoryIdsOf(it)) {
      const own = cats.get(cid);
      let c = own,
        hops = 0,
        via = null;
      while (c && hops++ < 16) {
        const dflt = c.rules && c.rules.default_slab;
        if (!blank(dflt)) {
          const s = slabs.get(String(dflt));
          if (s) {
            via = { c, s };
          }
          break;
        }
        const pid = c.rules && c.rules.parent;
        c = blank(pid) ? null : cats.get(String(pid));
      }
      if (via)
        heard.push({
          category_id: cid,
          category_name: (own && own.name) || null,
          slab_id: via.s.id,
          slab_name: via.s.name || via.s.label || null,
          rate: via.s.rate,
          inherited_from: via.c === own ? null : via.c.name || String(via.c.definition_id || via.c.id)
        });
    }
    if (heard.length) {
      const first = heard[0];
      const distinct = new Set(heard.map((item) => String(item.slab_id)));
      return answer(
        slabs.get(String(first.slab_id)),
        'category',
        Object.assign(
          { via_category_id: first.category_id, via_category_name: first.category_name, inherited_from: first.inherited_from || null },
          distinct.size > 1 ? { conflict: heard } : {}
        )
      );
    }

    /* 3 · the catalogue's declared default. Accepts the nested key and a flat one, exactly as defaults.declared does. */
    const t = face.tax && typeof face.tax === 'object' ? face.tax : {};
    const cdflt = !blank(t.default_slab) ? t.default_slab : !blank(face.default_tax_slab) ? face.default_tax_slab : null;
    if (cdflt) {
      const s = slabs.get(String(cdflt));
      if (s) return answer(s, 'catalogue');
    }

    /* ⚠️ 'none' IS A REAL ANSWER, and it is not 0%. Nobody has said what this product attracts; a caller that
     needs a rate must refuse or ask, never assume nil-rated. Same rule as tax.js's 'unknown' supply type. */
    return answer(null, 'none');
  }

  /**
   * ⭐ setOn(item_data, slab) — write the citation AND the travelling copy, in one act, in place.
   *
   * ⚠️⚠️ BOTH, ALWAYS, AND THIS IS THE ONLY FUNCTION THAT WRITES EITHER. Exactly the rule `catgSetOn` follows for
   * categories: the id is MY reference (edit the slab and every product of mine follows), the name and the rate are
   * a VALUE copy for a counterparty who cannot resolve my definition_id — [[reference-cb-core-principle]]. Written
   * apart, they drift; written here, they cannot.
   *
   * ⚠️ CLEARING MEANS INHERIT, NOT ZERO. Passing null removes all three keys, so the product falls back to its
   * category and then the catalogue — it does not become a nil-rated product. (defaults.js: "a blank cell means
   * INHERIT, not CLEAR".)
   */
  function setOn(item_data, slab) {
    const d = item_data && typeof item_data === 'object' ? item_data : {};
    const s = slab && slab.rules !== undefined ? slabOf(slab) : slab;
    if (!s || !s.id) {
      delete d[SLAB_KEY];
      delete d[SLAB_NAME_KEY];
      delete d[RATE_KEY];
      delete d[KIND_KEY];
      delete d.cess_rate; /* TAX-02 F4: the cess travels with the slab, so it goes with it */
      return d;
    }
    d[SLAB_KEY] = String(s.id);
    d[SLAB_NAME_KEY] = s.name || s.label || '';
    /* ⚠️ Only when there IS a rate. A slab authored with no rate yet must not stamp `gst_rate: 0` onto a product —
     that copy is what a counterparty reads, and it would read as "nil-rated" rather than "not stated". */
    if (s.rate === null || s.rate === undefined) delete d[RATE_KEY];
    else d[RATE_KEY] = s.rate;
    /* TAX-02 F4: the slab's cess rides beside the rate (the resolve fallbacks read cess_rate); a slab with none removes the old slab's cess, never keeps it */
    if (s.cess) d.cess_rate = s.cess;
    else delete d.cess_rate;
    /* the kind rides with the rate it explains: written when the slab names one, removed when it does not (so a re-attached plain slab never keeps the old slab's kind) */
    if (kindWord_(s.tax_kind)) d[KIND_KEY] = kindWord_(s.tax_kind);
    else delete d[KIND_KEY];
    return d;
  }

  /**
   * ⭐ applyToLine(line, resolved) → the same line with the rate tax.js reads.
   *
   * ⚠️ IT DOES NOT OVERWRITE A RATE THE LINE ALREADY CARRIES. A stamped chit line holds the rate that was frozen
   * onto it; re-resolving at read time is exactly how a stamped document starts changing after the fact. Resolution
   * fills a GAP — it never corrects history.
   *
   * ⚠️ AND IT WRITES NOTHING WHEN THE ANSWER IS 'none'. An absent rate is what makes tax.js's ItemList show 0 tax
   * AND lets a caller see that nobody declared one; writing 0 would make the two indistinguishable.
   */
  function applyToLine(line, resolved) {
    const l = line && typeof line === 'object' ? line : {};
    const r = resolved || {};
    /* TAX-02 F6: a blank rate (null · '' · whitespace) is no rate, the same reading tax.js has (givenRate_); a slab not yet in force (pending) is not stamped either: the line stays unrated and the bill is held */
    if (num(l.rate) !== null || num(l.gst_rate) !== null) return l;
    if (r.rate === null || r.rate === undefined || r.pending) return l;
    l.gst_rate = r.rate;
    if (r.cess) l.cess_rate = r.cess;
    if (r.slab_id) l.tax_slab = r.slab_id;
    if (r.name) l.tax_slab_name = r.name;
    /* v1.72.0: the slab's reason for 0% rides on the line (tax.determine carries it as ItemList _nil_kind; the returns read it per line) */
    if (nilKindOf(r.nil_kind)) l.nil_kind = r.nil_kind;
    /* SUPPLY KIND: the slab's `tax_kind` rides on the line unchanged (tax.determine reads it, `_cb.kinds` says why); never invented here */
    if (kindWord_(r.tax_kind)) l.tax_kind = kindWord_(r.tax_kind);
    /* Where the answer came from, on the line itself — the same reason a picked storefront line carries
     `ref.how: 'picked'`. A dispute can then tell an explicit rate apart from an inherited one. */
    l.tax_source = r.source;
    return l;
  }

  /**
   * The sentence a screen shows. ⚠️ One phrasing, so View, the product pane and a chit read alike.
   * `describe(r, { short: true, country? })` (v1.72.0, F5 E1, critic 3) is the SHOPKEEPER form of the same answer, a chip not a paragraph:
   * "GST 5%" · "GST 0% (exempt)" · "No GST rate yet". The scheme word is the slab's, else the shop's pack (`country`), else the home pack —
   * never "GST" typed here, so an AE shop reads "VAT". The long form is unchanged; there is no third phrasing.
   */
  function describe(resolved, opts) {
    const r = resolved || {};
    if (opts && opts.short) return describeShort_(r, opts);
    return WORDS_.describeLong(r);
  }

  /* the short form: the scheme word, the rate, and the nil word in brackets when the slab gave one; 'none' says there is no rate yet */
  function describeShort_(resolved, opts) {
    const packs = taxPacks_();
    const shopPack = opts.country ? packs.packFor(opts.country) : null;
    const scheme = resolved.scheme || (shopPack && shopPack.scheme) || homeScheme_();
    if (!resolved.source || resolved.source === 'none' || resolved.rate === null || resolved.rate === undefined) return 'No ' + scheme + ' rate yet';
    const nilWord = { exempt: ' (exempt)', non_gst: ' (outside ' + scheme + ')', nil: ' (nil-rated)' }[resolved.nil_kind] || '';
    /* a slab that names its `tax_kind` (the shop pack's own table) says the pack's short word: "VAT 0% (Zero-rated)"; the legacy nil word, when the slab has one, wins */
    const kindRow = !nilWord && shopPack && shopPack.supplyKinds && resolved.tax_kind ? shopPack.supplyKinds[resolved.tax_kind] : null;
    return scheme + ' ' + resolved.rate + '%' + (nilWord || (kindRow && kindRow.short && Number(resolved.rate) === 0 ? ' (' + kindRow.short + ')' : ''));
  }

  const EXPORTS = {
    get GST_SLAB_RATES() {
      return taxPacks_().packFor('IN').rates;
    },
    SLAB_KEY,
    SLAB_NAME_KEY,
    RATE_KEY,
    KIND_KEY,
    NIL_KINDS,
    slabOf,
    indexSlabs,
    categoryIdsOf,
    inputOf,
    resolve,
    setOn,
    applyToLine,
    describe
  };

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBTaxSlab. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBTaxSlab = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.99.0 · tax-export · sha256 7883098c12bfcb9587df4130d4a92b676f36ab3f72943d0fdb030ed5f56b68ee — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · tax-export. Edited ONLY in chitbridge-engines/src/tax-export.js; every platform adopts a released version of it. */
/*
 * src/tax-export.js — R6-01, when a sale to a buyer abroad is zero-rated as an export
 *
 * OWNER     cb-country
 * RISK      money
 * OWNS      R6-01, the export rule of a border pack (AU, AE): a sale to a buyer in another country is zero-rated only when the sale STATES it is an export; the answer's `_cb.export` code.
 * CALLED BY tax.js determine (the VAT-type branch), through the one function exportRule_. Moved out of tax.js unchanged (v1.98.0 file-size ceiling; a tax RULE awaiting Athi's yes, CTRY-144/145).
 * FLOW      input (isExport) + pack (export.must_state) + the two countries ──▶ decide ──▶ 'cross' | 'domestic' (the note says why) ; stateOf ──▶ 'stated' | 'denied' | 'asked' | null
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note The export rule moved out of tax.js with no change of behaviour. Pure — no I/O, no rate table.
  /**
   * ⭐ R6-01 (Fable country review, 14 Nov): THE BUYER'S COUNTRY ALONE NEVER REMOVES THE TAX. Zero-rating is the law's answer for an EXPORT (AU GST Act s.38-185 · AE VAT DL Art. 45
   * with ER Arts. 30-41: the pack's own cites, text unread), not for a buyer with a foreign address (a tourist, an expatriate, an overseas company collecting locally). So a border pack
   * reads the sale as cross-border only when the caller STATES the export (`saleInput.isExport === true`, an explicit answer, never defaulted); otherwise the supply is domestic, at the pack's
   * rate, and the note says why. `stateOf` is the CODE the caller branches on (never the sentence): 'stated' · 'denied' (isExport === false) · 'asked' (not answered: ask at issue).
   */
  /** a pack opts in with `export.must_state` (AU, AE: R6-01); every other border pack keeps reading the buyer's country as before until its own review */
  function mustState_(pack) {
    return !!(pack && pack.export && pack.export.must_state === true);
  }
  /** the code for a border pack and a buyer abroad; null for a pack that has not opted in (its answer carries no `export`) */
  function stateOf(saleInput, pack) {
    if (!mustState_(pack)) return null;
    return saleInput.isExport === true ? 'stated' : saleInput.isExport === false ? 'denied' : 'asked';
  }
  /** the answer for a buyer abroad: 'cross' (zero-rated, an export) or 'domestic' (taxed), with the note saying why pushed on `notes` */
  function decide(saleInput, pack, scheme, sellerCountry, buyerCountry, notes) {
    const proof = mustState_(pack) ? pack.export : null;
    if (!proof) {
      notes.push(
        'Cross-border supply: no ' + scheme + ' is charged. The buyer accounts for it in their own country (reverse charge / import). The rate is stated for the record.'
      );
      return 'cross';
    }
    if (saleInput.isExport === true) {
      notes.push(
        'Cross-border supply stated as an export: no ' + scheme + ' is charged' + (proof && proof.cite ? ' (' + proof.cite + ')' : '') + '. The buyer accounts for it in their own country (reverse charge / import). The rate is stated for the record.' +
          (proof && proof.evidence ? ' Keep the evidence: ' + proof.evidence : '')
      );
      return 'cross';
    }
    notes.push(
      'The buyer is in ' + buyerCountry + ', the seller in ' + sellerCountry + ', but this sale is not stated to be an export, so ' + scheme + ' is charged as on a domestic supply. ' +
        (saleInput.isExport === false ? 'The seller said it is not an export.' : 'Say whether the goods or services leave the country (an export, with its evidence) to change this.')
    );
    return 'domestic';
  }

  var EXPORTS = { decide: decide, stateOf: stateOf };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBTaxExport. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBTaxExport = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ADOPTED from chitbridge-engines v1.111.4 · tax · sha256 98542ba9d5e13213a3061ee409ef1b42f090af5b2cd53521a26e3b7592463daa — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · tax. Edited ONLY in chitbridge-engines/src/tax.js; every platform adopts a released version of it.
 * OWNS      what a rate becomes between two addresses — the INV-01 invoice (determine), its read-out in the header's names (moneyOf), and the money bridge.
 * CALLED BY the counter (billMoney), the api (lib/tax-lines, lib/tax-copy), invoice.js (moneyOf), the web cart — via the adopted tag.
 * FLOW      address + lines (+ offers) ──▶ pack rates ──▶ per-line heads ──▶ ItemList · ValDtls · _cb.bridge ──▶ moneyOf ──▶ summary_json.money
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note GST determination: two addresses in, INV-01 vocabulary out. Pure — no I/O, no rate tables, no DB.
  /**
   * tax.js — the determination, not the rates.
   *
   * Athi, 2026-09-02: *"how the tax computation happens and how do we borrow the existing well proven modules"*,
   * and then: *"build tax.js with the two-address context and INV-01 field names."*
   *
   * ── ⭐⭐ WHAT WAS BORROWED, AND WHAT WAS DELIBERATELY NOT ───────────────────────────────────────────────────────
   *
   * BORROWED — **the provider seam**. Every serious platform does the same thing and it is the right thing: define
   * an interface, ship a naive default, delegate real determination outward. Medusa's `ITaxProvider` is two methods
   * (`getIdentifier()`, `getTaxLines(itemLines, shippingLines, context)`) returning
   * `{rate, code, name, provider_id, line_item_id}`, with a built-in `system` provider as the placeholder and
   * Avalara/TaxJar behind the same seam. That shape is proven and costs nothing to adopt.
   *
   * ⚠️ NOT BORROWED — **their context**. Medusa's `TaxCalculationContext` carries ONE address: the destination.
   * Indian GST needs TWO, because the comparison between the supplier's state and the PLACE OF SUPPLY is the entire
   * decision between CGST+SGST and IGST. Copying that interface as written would have built the defect in on day
   * one. So the seam is theirs and the context is ours.
   *
   * BORROWED — **the vocabulary of the GSTN e-invoice schema (INV-01)**, because the field names are the standard
   * an Indian buyer's system already speaks. `SellerDtls` · `BuyerDtls` · `ItemList` · `ValDtls` · `TranDtls`,
   * and inside them `Gstin` · `LglNm` · `Pos` · `HsnCd` · `AssAmt` · `GstRt` · `CgstAmt` · `SgstAmt` · `IgstAmt` ·
   * `TotItemVal` · `RndOffAmt` · `TotInvVal`. If our output already speaks that, "e-invoice ready" and "Tally
   * compatible" stop being claims and become a mapping.
   *
   * ⚠️ THE NAMES WERE VERIFIED, NOT REMEMBERED — and one of them was wrong. Seller and buyer carry **`State`**, not
   * `Stcd`; `Stcd` exists only in `DispDtls`/`ShipDtls`. That is exactly the kind of detail that passes review, ships,
   * and is rejected by the IRP months later.
   *
   * ⚠️⚠️ NOT BORROWED, AND NEVER TO BE — **rate tables**. This file ships no rates. A stale rate in our repository
   * is a compliance liability wearing the costume of a feature: it is wrong silently, it is wrong for everyone, and
   * nobody discovers it until a return is filed. A rate arrives per line — from the entity's own HSN declarations,
   * or from a provider whose business is keeping them current.
   *
   * ── ZERO DEPENDENCIES · TIER A ─────────────────────────────────────────────────────────────────────────────────
   */

  /* the three nil words (home: tax-slab.NIL_KINDS; tax.js cannot require tax-slab on the server, so the shape is checked here) */
  const NIL_KIND_ = /^(nil|exempt|non_gst)$/;

  /* ── money ─────────────────────────────────────────────────────────────────────────────────────────────────── */

  /** 2dp, half-up, on a value already in the invoice currency. Never a place to be clever. */
  /* ⭐ money.round — THE one rounder (C:devSPEC-money-one-reader.md), found wherever this copy runs: CBMoney in
   a page, lib/money.js on the server. Looked up PER CALL, because an engine can load before money.js does.
   ⚠️ The fallback is the SAME rule, only for when money.js is absent — tests/money-round holds it equal. */
  var MONEY_ = null;
  function roundMoney_(n) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.round ? CBMoney : MONEY_;
    if (M === null && typeof require === 'function') {
      try {
        M = MONEY_ = require('./money');
      } catch (_) {
        M = MONEY_ = false;
      }
    }
    if (M && M.round) return M.round(n);
    var x = Number(n);
    if (!isFinite(x)) return x;
    var c = Math.round(Number((Math.abs(x) * 100).toPrecision(15))) / 100;
    return x < 0 && c !== 0 ? -c : c;
  }
  /* EL-TAX F10: a whole-unit round-off is money.roundWhole (half away from zero, DEC-028); no currency literal here */
  function roundWhole_(n) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.roundWhole ? CBMoney : MONEY_;
    if (M === null && typeof require === 'function') {
      try {
        M = MONEY_ = require('./money');
      } catch (_) {
        M = MONEY_ = false;
      }
    }
    if (M && M.roundWhole) return M.roundWhole(n);
    var x = Number(n);
    if (!isFinite(x)) return x;
    var c = Math.round(Number(Math.abs(x).toPrecision(15)));
    return x < 0 && c !== 0 ? -c : c;
  }
  /* ⭐ THE COUNTRY IS DATA (tax-packs, 2026-09-28): found wherever this runs — window.CBTaxPacks on a page (the bundle
   loads it first), lib/tax-packs.js on the server. ⚠️ It FAILS LOUDLY when absent: there is no second copy of a country's
   rules in here to fall back to, and a quiet default would be exactly the second copy the packs exist to remove. */
  var PACKS_ = null;
  /* the regulation engine, only to say "no country" in its one set of words (CTRY-94); tax-packs already needs it, so it is always there */
  function regulation_() {
    if (typeof CBRegulation !== 'undefined' && CBRegulation && CBRegulation.noCountry) return CBRegulation;
    return require('./regulation');
  }
  /* CTRY-94: no scheme AND no seller country = the standard "country not given" refusal; a country we have no pack for keeps the older sentence */
  function sellerCountry_(seller) {
    return String(seller.Country || seller.country || '').trim();
  }
  /** TAX-02 F16: a refusal is the engines' one shape — refused, 422, a code — so a caller keyed on e.refused never turns it into a 500 */
  function refused_(why, code) {
    var e = new Error(why);
    e.refused = true;
    e.status = 422;
    e.code = code;
    return e;
  }
  function noScheme_(seller) {
    if (!sellerCountry_(seller)) return regulation_().noCountry();
    return refused_('no tax scheme: the lines cite none, the caller gave none, and no pack covers the seller', 'TAX_NO_SCHEME');
  }
  function taxPacks_() {
    var P =
      typeof CBTaxPacks !== 'undefined' && CBTaxPacks.packFor
        ? CBTaxPacks
        : root.window && root.window.CBTaxPacks && root.window.CBTaxPacks.packFor
          ? root.window.CBTaxPacks
          : PACKS_;
    if (P === null && typeof require === 'function') {
      try {
        P = PACKS_ = require('./tax-packs');
      } catch (_) {
        P = PACKS_ = false;
      }
    }
    if (!P || !P.packFor)
      throw new Error("the tax-packs engine is not loaded — load it before this one (a country's tax rules are data, and without them nothing can be decided)");
    return P;
  }

  /* ⭐ A3 (v1.63.0): THE INVOICE'S OWN CURRENCY DECIDES HOW MANY DECIMALS A LINE KEEPS — 0 for JPY, 2 for INR · AUD · AED …, 3 for OMR · KWD · BHD
   (money.decimals, from ISO 4217 through Intl). determine() names the currency of the seller's pack for the length of its own call (LINE_DP_);
   outside a determine() — every other caller — the rule is 2 decimals, exactly as before. A 2-decimal currency takes the SAME path as before:
   no India / Australia / UAE answer moves (golden). Found by the A0 year: ¥999 × 8% was 79.92 on the line. */
  var LINE_DP_ = 2;
  function r2(n) {
    if (LINE_DP_ === 2) return roundMoney_(Number(n) || 0);
    var x = Number(n) || 0,
      f = Math.pow(10, LINE_DP_),
      c = Math.round(Number((Math.abs(x) * f).toPrecision(15))) / f;
    return x < 0 && c !== 0 ? -c : c;
  }
  /** the currency a pack names (the regulation pack's own), or null — the ONE place the seller's currency is read (decimals and the bridge's heads both ask here) */
  function packCurrency_(pack) {
    /* v1.64.1: nothing here throws — packFor answers null; no catch to stay silent */
    var R = typeof CBRegulation !== 'undefined' && CBRegulation.packFor ? CBRegulation : typeof require === 'function' ? require('./regulation') : null;
    var reg = R && pack && pack.country ? R.packFor(pack.country) : null;
    return reg && reg.currency ? String(reg.currency) : null;
  }
  /** an ISO 4217 code (three capitals) or null — a malformed code never reaches Intl (which throws on one) */
  function isoOf_(code) {
    return typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? code : null;
  }
  /** the decimals of a pack's currency (the regulation pack names it; money.decimals reads ISO 4217) — 2 when either is not loaded */
  function decimalsOfPack_(pack) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.decimals ? CBMoney : typeof require === 'function' ? require('./money') : null;
    var code = isoOf_(packCurrency_(pack));
    return code && M && M.decimals ? M.decimals(code) : 2;
  }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  /* ── the one decision GST turns on ─────────────────────────────────────────────────────────────────────────── */

  /**
   * supplyType(sellerState, placeOfSupply) → 'intra' | 'inter' | 'unknown'
   *
   * ⚠️⚠️ THIS IS THE WHOLE REASON THE CONTEXT NEEDS TWO ADDRESSES. Same goods, same price, same buyer: if the place
   * of supply is the seller's own state the tax is CGST+SGST, and if it is another state it is IGST. Get it
   * backwards and the invoice is not merely displaying a wrong number — the wrong tax has been charged, under the
   * wrong heads, and the buyer cannot claim the credit.
   *
   * ⚠️ AND 'unknown' IS A REAL ANSWER. A missing place of supply must not silently default to intra-state — that is
   * the guess that produces a confidently wrong invoice. The caller is told, and decides.
   */
  function supplyType(sellerState, nestedPlaceOfSupply) {
    const text = String(sellerState == null ? '' : sellerState).trim();
    const b = String(nestedPlaceOfSupply == null ? '' : nestedPlaceOfSupply).trim();
    if (!text || !b) return 'unknown';
    /* State codes are two-digit strings ("29"); a leading zero must not be lost by a numeric comparison. */
    return text.replace(/^0+/, '') === b.replace(/^0+/, '') ? 'intra' : 'inter';
  }

  /* ── one line ──────────────────────────────────────────────────────────────────────────────────────────────── */

  /**
   * itemLine(line, ctx, i) → an ItemList entry.
   *
   * ⚠️⚠️ ORDER OF OPERATIONS: DISCOUNT FIRST, THEN TAX ON WHAT REMAINS. `AssAmt = TotAmt − Discount`, and the rate
   * applies to `AssAmt`. Taxing before the discount overcharges; discounting after tax under-remits. Either way it
   * is a compliance error rather than a display bug, and it is the single most common way a hand-built invoice is
   * wrong.
   *
   * ⚠️ INCLUSIVE PRICING IS DECLARED, NEVER INFERRED. If a catalogue's prices already contain tax, the assessable
   * value is `gross × 100 / (100 + rate)`. Guessing this is how a price becomes wrong by exactly the tax rate — an
   * error large enough to lose money on every line and subtle enough to look like a rounding problem.
   */
  /**
   * ⭐⭐⭐ ONE LINE'S TAX SPLIT — THE ONLY PLACE THIS ARITHMETIC IS ALLOWED TO EXIST. `assessable × rate ÷ 100` is
   * what an INV-01 line justifies itself by (AssAmt, GstRt → CgstAmt/SgstAmt/IgstAmt), so it is the number the
   * server's invoice will carry. A caller that instead took the shortcut `net − assessable` gets the same figure
   * MOST of the time, but not always — two roundings (assessable, then net−assessable) can land a paisa away from
   * one rounding (assessable×rate/100), and that paisa is the difference between what a customer was shown at the
   * counter and what the GST invoice later declares. So a preview (a till, a cart) calls this, not its own formula.
   * → { assessable, tax, base } — `assessable` is the line's taxable value; `tax` is the heads' sum before the split;
   *   `base` is the value the rate was applied to (= assessable on an exclusive line).
   *
   * ⭐⭐ v1.43.0 (ENG-R1) — A TAX-INCLUSIVE LINE TOTALS EXACTLY ITS PRICE. The shopper paid `net`, so the invoice line says `net`.
   * Before, the taxable value and the tax were each rounded and then re-added: 2 × 65.00 @ 5% intra printed 130.01 (123.81 + 3.10
   * + 3.10), 3 × 40.00 @ 18% intra 119.99. Now the TAX is computed as it always was (the rate on the worked-back base, each head
   * rounded once, half-up) and the TAXABLE VALUE is the remainder: assessable = net − tax. The cent lands in the taxable value,
   * never in the tax. ⚠️ ONE RULE FOR EVERY PACK, because every pack rounds the TAX per line, half-up, and none fixes the taxable
   * value's last cent: IN — INV-01 carries each item's tax (the IRP allows ±Rs 1 against AssAmt × rate); AU — the ATO lets a
   * supplier round per line or per invoice, and determine() has always rounded per line; AE — ER Art. 61, tax rounded to the fils
   * per supply, half-up (reg-ae `line_tax_rounding`).
   * `supply` / `split` (optional — determine() passes them): the tax taken out is the SUM OF THE HEADS lineHeads gives, so an
   * intra-state line's CGST + SGST (each at half the rate) is exactly what leaves the price. Without them, the whole rate, as before.
   * A line on which no head is levied (zero-rated, a cross-border or undecided supply) keeps its WHOLE price as the value (v1.72.2, ACC-191;
   * until then it kept a worked-back base with no tax, a figure that was neither the agreed price nor a taxed one).
   *
   * ⭐⭐ v1.49.0 (ENG-FIX2, the Claude review C2 · H1 · H7) — ONE EXACT BASE, ONE ROUNDING PER HEAD, THE CESS INSIDE THE PRICE.
   *   H1: v1.43.0 rounded the worked-back base and then rounded each head again — a cent HIGH, always upward, on 9% of AU prices and 5% of
   *       AE ones (AU $9.95 billed GST 0.91 for 0.90); a shop over-reported on every BAS 1A. Every head is now its rate on the EXACT base,
   *       rounded once, half-up: tax = round(price × rate ÷ (100 + rate)), taxable = price − tax.
   *   C2: an MRP already contains the compensation cess, so the base is worked back by (100 + rate + cess rate) — MRP 140 @ 28% + 12% is
   *       taxable 100 · GST 28 · cess 12 · total 140 (v1.43.0 billed 153.13, more than the printed MRP). `cessRate` is the new, optional input.
   *   H7: the cess follows zero-rating as the GST heads always did (a composition seller charged 0 GST and 12 cess).
   * Told the supply, the heads it took out ride on the answer (`heads`); given a cess rate, so does the cess (`cess`) — PRESENT ONLY THEN, so
   * every caller that did not ask keeps the three-key shape { assessable, tax, base }. itemLine paints these heads; it never re-derives them.
   */
  /**
   * ⭐ v1.67.0 (move-in W1.9 · DECISIONS 2026-10-18:65) — `currency` (optional): the split follows the ROUNDING RULE. Inputs and the worked-back base are kept
   * to 6 decimals; each money point (base · tax · each head · cess · taxable) is rounded ONCE to that currency's minor unit (money.decimals, ISO 4217:
   * JPY 0 · AUD/INR 2 · KWD 3), half away from zero — the same LINE_DP_ switch determine() uses (A3), for this call only. Without `currency` nothing moves.
   */
  const SIX_ = 1e6;
  /** a working value kept to 6 decimals (DECIMAL, not binary: toPrecision(15) as money.round) */
  function six_(x) {
    const v = Number(x) || 0,
      c = Math.round(Number((Math.abs(v) * SIX_).toPrecision(15))) / SIX_;
    return v < 0 && c !== 0 ? -c : c;
  }
  function splitLineTax(input) {
    if (!input || !input.currency) return splitLineTax_(input || {}, false);
    const M = typeof CBMoney !== 'undefined' && CBMoney.decimals ? CBMoney : typeof require === 'function' ? require('./money') : null;
    const outer = LINE_DP_;
    try {
      if (M && M.decimals) LINE_DP_ = M.decimals(input.currency);
      return splitLineTax_(input, true);
    } finally {
      LINE_DP_ = outer;
    }
  }
  function splitLineTax_({ net, rate, cessRate, priceIncludesTax, zeroRate, supply, split }, kept) {
    const keep = kept ? six_ : (x) => x;
    const n = Math.max(0, keep(num(net))),
      rt = keep(num(rate));
    const told = supply !== undefined,
      splits = split === undefined ? true : !!split;
    const levied = !zeroRate && (!told || (splits ? supply === 'intra' || supply === 'inter' : supply === 'domestic'));
    /* ⭐ ACC-220: the cess waits as the GST heads do. A zero-rated line, a decided export and an UNDECIDED supply ('unknown') levy nothing, cess included */
    const cessRt = levied ? keep(num(cessRate)) : 0;
    /* ⭐ ACC-191 (SIT 2026-10-25): a price "including tax" holds tax ONLY WHEN A HEAD IS LEVIED on the line. The tax-inclusive formula
       (CGST Rule 35; AU GST Act s.9-75; AE VAT Art. 38) works the tax out AT THE RATE THAT APPLIES — a line on which nothing applies has
       nothing inside it, and the whole price is its value: composition (s.10(4) may not collect; s.31(3)(c) bill of supply), an
       unregistered seller (s.32(1); AU s.9-5(d); AE Art. 13), an SEZ buyer or a zero-rated / GST-free line (IGST s.16; AU Div 38; AE
       Art. 45), a decided export (IGST s.16(1)(a); AU s.38-185; AE Art. 45) and a supply that cannot be decided ('unknown': "nothing was
       assumed", so no tax is assumed inside the price either; `_cb.supply` carries the word and the books hold the posting until the state
       is known). Tally, Zoho Books and Xero keep the full amount on a 0% line of a tax-inclusive document the same way. Backing 18% out of
       an undecided 5 × 9000 turned it into 38,135.59 with tax 0 — a figure wrong under every resolution of the supply. */
    const holdsTax = priceIncludesTax && levied;
    const exact = keep(holdsTax ? (n * 100) / (100 + rt + cessRt) : n);
    const base = r2(exact);
    const heads = told ? lineHeads({ supply, split: splits, assessable: exact, rate: zeroRate ? 0 : rt }) : null;
    let tax = zeroRate ? 0 : r2((exact * rt) / 100);
    if (heads && levied) tax = r2(heads.cgst + heads.sgst + heads.igst + heads.vat);
    const cess = r2((exact * cessRt) / 100);
    const assessable = priceIncludesTax && levied ? Math.max(0, r2(n - tax - cess)) : base;
    const out = { assessable, tax, base };
    if (cessRate !== undefined) out.cess = cess;
    if (heads) out.heads = heads;
    return out;
  }
  /**
   * ⭐⭐⭐ ONE LINE'S TAX HEADS — the only place the CGST/SGST/IGST split of a line's tax exists (v1.2.1). Intra-state:
   * CGST takes the rounded half, SGST the remainder, so the two always sum to the line's tax. Inter-state: all IGST.
   * A VAT-type scheme (no split): one head, `vat`. The counter's printed summary SUMS these per line — it must never
   * halve a rate's total on its own, or the slip and the invoice disagree by a paisa (seen 2026-10-01: a bill said
   * 10.45 / 10.45 where its invoice and ledger said 10.46 / 10.44).
   * → { cgst, sgst, igst, vat }
   */
  /**
   * ⭐⭐⭐ v1.12.0 — EACH HEAD AT ITS OWN RATE, SO CGST AND SGST ARE EXACT AND EQUAL (Athi, 2026-10-02: "it cannot be
   * different. it has to be the exact … as a layman, i will question the credibility of the engine"). CGST and SGST are two
   * taxes, each levied at its own rate (half the slab) on the same taxable value — so each is computed as
   * taxable × (rate/2) / 100, rounded once, and they are equal on every line, and therefore in every total. The line's tax
   * is their SUM. (v1.9.0 halved the line's total instead — CGST the rounded half, SGST the remainder — and the odd
   * half-paisa always went to CGST: bill C2/26-27/0010 printed CGST 41.89 against SGST 41.84 over thirteen 12% lines.)
   * IGST is the whole rate on the same value. Pass `assessable` and `rate`; given only `tax` (a caller from before
   * v1.12.0), the old halving is kept so nothing that already printed changes meaning.
   */
  function lineHeads({ tax, supply, split, assessable, rate }) {
    const out = { cgst: 0, sgst: 0, igst: 0, vat: 0 };
    const splits = split === undefined ? true : !!split;
    const exact = assessable !== undefined && rate !== undefined;
    const base = num(assessable),
      rt = num(rate),
      t = r2(num(tax));
    if (!splits) {
      if (supply === 'domestic') out.vat = exact ? r2((base * rt) / 100) : t;
      return out;
    }
    if (supply === 'inter') {
      out.igst = exact ? r2((base * rt) / 100) : t;
      return out;
    }
    if (supply === 'intra') {
      if (exact) {
        out.cgst = r2((base * (rt / 2)) / 100);
        out.sgst = out.cgst;
      } else {
        out.cgst = r2(t / 2);
        out.sgst = r2(t - out.cgst);
      }
    }
    return out;
  }
  /**
   * ⭐ v1.75.0 (ACC-206, Athi 2026-11-02: "the ENGINE carries the list price") — a line's UNIT PRICE, GROSS and DISCOUNT as the invoice shows them.
   * A line that names its `list_price` above the price it was sold at (a client-side discount, the price typed lower than the list) and states no
   * `discount` of its own is invoiced at the LIST price with the difference as its Discount: UnitPrice = list · TotAmt = qty × list · Discount =
   * TotAmt − qty × price. The price the customer owes (qty × price) is unchanged to the paisa, so no tax moves; only the savings are now said.
   * A stated discount wins (the line already priced at its list, the offer beside it — the storefront path); a list price at or below the price,
   * or none, leaves the line exactly as before v1.75.0.
   */
  function listedSale_(sale, quantity) {
    const price = num(sale.unit_price !== undefined ? sale.unit_price : sale.price);
    /* v1.75.1: an ABSENT list price is no list price (num() reads it as 0, and 0 is above a negative price — v1.75.0 turned a negative line into a
       discount and hid it from the bridge's `gross` refusal); a negative price is never re-read as a sale below list */
    const given = sale.list_price !== undefined && sale.list_price !== null && String(sale.list_price).trim() !== '';
    const list = given ? num(sale.list_price) : null;
    const stated = r2(num(sale.discount));
    if (stated || list === null || price < 0 || !(list > price)) return { unitPrice: price, gross: r2(quantity * price), discount: stated };
    const gross = r2(quantity * list);
    return { unitPrice: list, gross, discount: r2(gross - r2(quantity * price)) };
  }
  /**
   * ⭐ CTRY-139 — THE PRICE BAND ON A LINE (the pack's dated `price_bands`, read by tax-packs.bandFor / rateInBand). Nothing here names a country: the band, its code list, its limit and
   * its words are the pack's data. The value tested is the TRANSACTION (taxable) value of ONE piece, after discount (CBIC GST Rates FAQ 33: "the sale value ... refers to the transaction
   * value and not the retail sale price"); a tax-inclusive price is compared on the taxable value it holds at the band's lower rate (rateInBand).
   * ⭐ BOUNDARY (Athi, 11 Nov 2026): a rate the LAW sets by price band is APPLIED AUTOMATICALLY and shown on the bill line ("18% · price above Rs 2,500 per piece"); nobody can type a rate
   * below it, whatever rate or nil kind the line carried. The 24 Oct 2026 rule "a rate is never auto-applied" (DECISIONS, F5) holds for SUGGESTED rates only (tax-packs.suggestFor,
   * tax-slab.resolve): a suggestion is offered, a statutory band is law. Only the law itself takes a line out: reverse charge actually in force and a supply kind the pack names (both
   * decided by the caller, determine_); a zero-rated or unregistered supply still charges nothing afterwards, as before.
   * ⭐ No bill day (missing, or not exactly YYYY-MM-DD) = the band is NOT read and the line says so (`_band` "not checked: no bill date"); an old chit rebuilt without its day never meets today's row.
   */
  const BAND_NOT_CHECKED_ = 'not checked: no bill date';
  /** TAX-02 F2: THE one reader of 'the rate a line gave' — `rate`, else `gst_rate`; null · '' · whitespace are NOT a rate (a null `rate` beside a filled `gst_rate` reads the gst_rate, never 0). undefined when neither says one. */
  function givenRate_(line) {
    const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || !Number.isFinite(Number(v)); /* a word that is no number is no rate: held as unrated, never read as 0 */
    return !blank(line.rate) ? line.rate : !blank(line.gst_rate) ? line.gst_rate : undefined;
  }
  /** the rate a line states, or null when it states none */
  function statedRateOf_(line) {
    const given = givenRate_(line);
    return given === undefined || given === null || given === '' ? null : num(given);
  }
  /** the band row that names this line on the bill day (no day: the row still open), or null */
  function bandRowOf_(packs, pack, line, billDay) {
    if (!pack || !pack.price_bands || typeof packs.bandFor !== 'function') return null;
    return packs.bandFor(pack, line.hsn || line.hsn_code || line.HsnCd, packs.isBillDay(billDay) ? billDay : undefined);
  }
  /** the band's answer for one line, { rate, side }: the value of ONE piece after discount (a tax-inclusive price on its taxable value) against the limit; null when it cannot be read */
  function bandReadOf_(packs, band, line, priceIncludesTax) {
    const pieces = num(line.qty !== undefined ? line.qty : line.quantity) || 0;
    const sale = listedSale_(line, pieces);
    return packs.rateInBand(band, minor_(Math.max(0, r2(sale.gross - sale.discount))), pieces, priceIncludesTax);
  }
  /** the line, re-rated by the band: its words ride on the line for the item to carry, and a nil kind it carried is dropped (it is no longer nil) */
  function reRated_(line, read, words) {
    return Object.assign({}, line, { rate: read.rate, _band_words: words, nil_kind: undefined });
  }
  /**
   * bandedLine_(packs, pack, line, { index, asOf, priceIncludesTax, named, said, notes }) → the line, re-rated when a band names it. `said` gets { line, band, from, side, rate, was, status, words }
   * and `notes` the sentence for the person. A line with no code, no quantity or no band row is returned as it came; a line under a named supply kind keeps the kind's rate.
   */
  function bandedLine_(packs, pack, line, into) {
    /* `named` also covers a document that carries the rate of the ORIGINAL bill (determine input `rateFromOriginal`: a credit or debit note, CGST s.34): no band is read and no mark is printed */
    const band = into.named ? null : bandRowOf_(packs, pack, line, into.asOf);
    if (!band) return line;
    if (!packs.isBillDay(into.asOf)) {
      into.notes.push('Line ' + (into.index + 1) + ': ' + BAND_NOT_CHECKED_ + ' (the price band was not applied; the bill needs its date).');
      return Object.assign({}, line, { _band_words: BAND_NOT_CHECKED_ });
    }
    const read = bandReadOf_(packs, band, line, into.priceIncludesTax);
    if (!read) return line;
    return reRated_(line, read, bandSaid_(band, read, statedRateOf_(line), into));
  }
  /** records what a band did to a line (into.said, into.notes) and returns the words the bill line shows: "18% · price above Rs 2,500 per piece" from the row's own `limit_words` */
  function bandSaid_(band, read, statedRate, into) {
    const words = read.rate + '% · price ' + (read.side === 'up_to' ? 'up to ' : 'above ') + (band.limit_words || '');
    const wasWords = statedRate !== null && statedRate !== read.rate ? '; the line said ' + statedRate + '%' : '';
    into.said.push({ line: into.index, band: band.id, from: band.from, side: read.side, rate: read.rate, was: statedRate, status: band.status || null, words });
    into.notes.push('Line ' + (into.index + 1) + ': ' + words + (into.priceIncludesTax ? ' (price as stated, tax inside)' : '') + wasWords + '.');
    return words;
  }
  /** the item of a line after its band: re-rated by bandedLine_, then built and marked unrated as every line is */
  function bandedItem_(packs, pack, line, ctx, into) {
    const banded = bandedLine_(packs, pack, line, Object.assign({ priceIncludesTax: ctx.priceIncludesTax }, into));
    return markUnrated_(itemLine(banded, ctx, into.index), banded);
  }
  /**
   * bandedKindItem_(…, into, kindsOf, kindWhy) → the item after its band. A statutory price band is LAW (CTRY-139): where a pack carries bands a line KIND cannot take a line out of one (India: nil / exempt /
   * non_gst on an apparel line above the limit is re-rated); a re-rated line no longer says "no tax is charged on this line", so its kind (kindsOf) and its note (kindWhy) are taken off.
   */
  function bandedKindItem_(packs, pack, line, ctx, into, kindsOf, kindWhy) {
    const banded = bandedItem_(packs, pack, line, ctx, into);
    if (kindsOf[into.index] && num(banded.GstRt) !== num(kindsOf[into.index].rate)) {
      kindsOf[into.index] = undefined;
      if (into.notes.indexOf(kindWhy[into.index]) >= 0) into.notes.splice(into.notes.indexOf(kindWhy[into.index]), 1);
    }
    return banded;
  }
  /** is this line under reverse charge for real: the pack has a category for it, the recipient is registered, and the category is always-RCM or the supplier is unregistered */
  function reverseChargeApplies_(category, recipientRegistered, supplierRegistered, supplierAbroad) {
    /* a pack that says WHERE the supplier must be (reg-ae `abroad`: an import vs a Registrant in the State) is held to it; India's rows say nothing, so nothing changes there */
    if (category && typeof category.abroad === 'boolean' && category.abroad !== supplierAbroad) return false;
    return !!category && recipientRegistered && (category.always || !supplierRegistered);
  }
  /**
   * AERC (batch 1129): the RECIPIENT's pack, when a purchase is assessed under reverse charge (`rcm: true`) from a supplier in ANOTHER country and the recipient's country
   * has a pack that carries reverse-charge categories and does not split by state (reg-ae: an import of services or goods). The recipient's law decides what the recipient
   * must self-assess — the supplier's country's pack never applies to it — so the supplier's country is not needed to have a pack. null for every other bill (India's
   * state-split reverse charge, a domestic purchase, no countries): those read as before.
   */
  function rcmImportPack_(P, seller, buyer) {
    const [sc, bc] = countryPair_(seller, buyer);
    if (!sc || !bc || sc === bc) return null;
    const pack = P.packFor(bc);
    return pack && pack.supply !== 'state' && pack.rcm && Array.isArray(pack.rcm.categories) && pack.rcm.categories.length ? pack : null;
  }
    /** the reverse-charge member of money (rows a purchase_bill event takes as `rcm`; lines name each line's category); undefined when no line is under it. AERC: a VAT-type pack's one head rides as `vat` beside India's three. */
  function rcmMoney_(cb, items) {
    let rcm;
    const list = Array.isArray(cb.rcm) ? cb.rcm : [];
    if (list.length) {
      const rows = {},
        ls = [];
      let rt = 0,
        rc = 0,
        rsg = 0,
        ri = 0,
        rvt = 0;
      list.forEach((x) => {
        const it = items[x.line] || {},
          c = r2(num(it.RcmCgstAmt)),
          sg = r2(num(it.RcmSgstAmt)),
          ig = r2(num(it.RcmIgstAmt)),
          vt = r2(num(it.RcmTaxAmt)) /* AERC: the one head of a VAT-type pack; 0 (and not shown) on India's rows */,
          tx = r2(num(it.AssAmt));
        const k = x.rate + '|' + (x.itc ? 1 : 0),
          row = rows[k] || (rows[k] = { rate: x.rate, itc: !!x.itc, taxable: 0, cgst: 0, sgst: 0, igst: 0, vat: 0 });
        row.taxable += tx;
        row.cgst += c;
        row.sgst += sg;
        row.igst += ig;
        row.vat += vt;
        rvt += vt;
        rt += tx;
        rc += c;
        rsg += sg;
        ri += ig;
        ls.push({
          line: x.line,
          category: x.category,
          section: x.section,
          notification: x.notification,
          rate: x.rate,
          itc: !!x.itc,
          taxable: tx,
          cgst: c,
          sgst: sg,
          igst: ig,
          ...(vt ? { vat: vt } : {}),
          tax: r2(c + sg + ig + vt)
        });
      });
      const rr = Object.keys(rows)
        .sort()
        .map((item) => {
          const w = rows[item];
          return Object.assign({ rate: w.rate, itc: w.itc, taxable: r2(w.taxable), cgst: r2(w.cgst), sgst: r2(w.sgst), igst: r2(w.igst) }, w.vat ? { vat: r2(w.vat) } : {});
        });
      rcm = Object.assign({ taxable: r2(rt), cgst: r2(rc), sgst: r2(rsg), igst: r2(ri), tax: r2(rc + rsg + ri + rvt), rows: rr, lines: ls }, rvt ? { vat: r2(rvt) } : {});
    }
    return rcm;
  }
    /** the note that says which lines are under reverse charge and who pays: India's buyer pays in cash; a VAT-type pack's buyer accounts on the return (AERC) */
  function rcmNote_(rcmLines, split) {
    return (
      'Reverse charge on line' +
      (rcmLines.length > 1 ? 's ' : ' ') +
      rcmLines.map((x) => x.line + 1).join(', ') +
      ' (' +
      Array.from(new Set(rcmLines.map((x) => x.category + ', ' + x.notification))).join('; ') +
      (split ? "): the buyer pays the tax in cash; the supplier's bill carries none." : "): the buyer accounts for the tax on the return and, where the pack allows it, takes it back as input tax; the supplier's bill carries none.")
    );
  }
  /** AERC: the supplier is in another country than the recipient (both known) */
  function supplierAbroad_(seller, buyer) {
    const [sc, bc] = countryPair_(seller, buyer);
    return !!sc && !!bc && sc !== bc;
  }
  /** AERC: an import line under no category of the recipient's pack: says so, hands the line back unchanged */
  function unassessedImportLine_(notes, index, item) {
    notes.push('Line ' + (index + 1) + ': no reverse-charge category of the pack applies, so no tax is assessed on it. Name the category (rcm_category) or check the bill.');
    return item;
  }
  /** the `_cb` member for the lines a band re-rated: { bands } or nothing */
  /**
   * ACC-125 (v1.90.0): does tax apply to this document at all? Read from what determine() ALREADY decided (no second rule): a composition seller, an unregistered seller, a buyer in a
   * special economic zone, or a supply the caller marked zero-rated charge none. `reason` is a CODE (composition · unregistered · sez · zero_rated), null when tax applies; the words are in `notes`.
   * A line of a kind with rate 0 (GST-free, input-taxed) is `_cb.kinds`' business, per line (ACC-127 is this field per line).
   */
  function applicabilityOf_(f) {
    const reason = f.sellerComposition ? 'composition' : f.sellerUnregistered ? 'unregistered' : f.buyerSez ? 'sez' : f.zeroRated ? 'zero_rated' : null;
    return { applicability: reason ? 'not_applicable' : 'applies', reason };
  }
  const exportRule_ = () => (typeof CBTaxExport !== 'undefined' && CBTaxExport.decide ? CBTaxExport : require('./tax-export')); /* R6-01: the export rule, tax-export.js */
  const exportStateOf_ = (supply, sellerCountry, buyerCountry, saleInput, pack) => (supply !== 'unknown' && sellerCountry !== buyerCountry ? exportRule_().stateOf(saleInput, pack) : null); /* R6-01: the `_cb.export` code, or null */
  const exportAnswer_ = (exportState) => (exportState ? { export: exportState } : {}); /* R6-01: the `export` key, present only when there is a code */
  function bandsAnswer_(said) {
    return said.length ? { bands: said } : {};
  }
  /** ours (CTRY-139): why the rate is what it is, for the bill line to print — the band's words, or "not checked: no bill date" */
  function bandMarked_(item, line) {
    if (line._band_words) item._band = line._band_words;
    return item;
  }
  function itemLine(line, ctx, i) {
    const l = line || {};
    const qty = num(l.qty !== undefined ? l.qty : l.quantity) || 0;
    const { unitPrice, gross, discount } = listedSale_(l, qty);
    const rate = num(givenRate_(l));

    const net = Math.max(0, r2(gross - discount));
    /* v1.43.0: on an inclusive line `assessable` is net − the heads − the cess, so TotItemVal = net exactly; v1.49.0: the heads and the
     cess are the split's own (one exact base, one rounding each) — this paints them, it never works them out again */
    const split = splitLineTax({
      net,
      rate,
      cessRate: num(l.cess_rate),
      priceIncludesTax: ctx.priceIncludesTax,
      zeroRate: ctx.zeroRate,
      supply: ctx.supply,
      split: ctx.split
    });
    const assessable = split.assessable,
      base = split.base,
      CesAmt = split.cess;

    /**
     * ⭐ THE SPLIT IS ARITHMETIC, THE DECISION WAS MADE ABOVE. Intra-state halves the rate into CGST and SGST;
     * inter-state puts the whole rate on IGST. Halving an odd rate (5% → 2.5% + 2.5%) is exact in the rate and can
     * be a half-paisa in the amount, so CGST takes the rounded half and SGST takes the remainder — the two always
     * sum to the total, which is what a counterparty's system reconciles against.
     */
    /* ⭐ ONE HEAD FOR A VAT-TYPE SCHEME (b202: DE-VAT-19, FR-VAT-20 …). VAT does not split by state; it is charged in
     full on a domestic supply and, between businesses across a border, not charged at all (export zero-rated /
     reverse charge in the buyer's country). The GST heads stay 0 so an Indian reader of the block is not misled. */
    /* each head at its own rate on the taxable value (v1.12.0) — a zero-rated line carries no rate into the heads; told the supply (determine
     always is) the split handed them over, the fallback is for a caller that built a ctx without one */
    const heads = split.heads || lineHeads({ tax: split.tax, supply: ctx.supply, split: ctx.split, assessable: base, rate: ctx.zeroRate ? 0 : rate });
    const CgstAmt = heads.cgst,
      SgstAmt = heads.sgst,
      IgstAmt = heads.igst,
      TaxAmt = heads.vat;

    const item = {
      SlNo: String(i + 1),
      PrdDesc: String(l.name || l.description || l.PrdDesc || ''),
      IsServc: l.is_service ? 'Y' : 'N',
      HsnCd: String(l.hsn || l.hsn_code || l.HsnCd || ''),
      Qty: qty,
      Unit: String(l.unit || ''),
      UnitPrice: r2(unitPrice),
      TotAmt: gross,
      Discount: discount,
      AssAmt: assessable,
      GstRt: rate,
      IgstAmt,
      CgstAmt,
      SgstAmt,
      /* Not INV-01 — the single head of a non-GST scheme (VAT · TVA · IVA · consumption tax). 0 under GST. */
      TaxAmt,
      CesRt: num(l.cess_rate),
      /* the split's cess: its rate on the exact base, inside an MRP (v1.49.0 C2), 0 when the invoice is zero-rated (H7) */
      CesAmt,
      TotItemVal: r2(assessable + IgstAmt + CgstAmt + SgstAmt + TaxAmt + CesAmt),
      /* Not INV-01 — ours, so a caller can join a computed line back to the chit line it came from. */
      _line_id: l.id !== undefined ? l.id : null
    };
    /* Not INV-01 — ours (v1.72.0, F5 E1): WHY a rate-0 line is 0 — 'nil' | 'exempt' | 'non_gst', the returns' own word (gst-returns table 8 /
     3.1(c) and (e)). Carried only when the line's slab declared it (tax-slab.applyToLine), so every other invoice keeps its shape. */
    if (NIL_KIND_.test(l.nil_kind)) item._nil_kind = l.nil_kind;
    return bandMarked_(item, l);
  }

  /**
   * v1.73.0 (the invoice reader, INVOICE-ENGINE-CRITIC §3.1): a line that GAVE no rate (null · undefined · '') and names no reverse-charge category is
   * marked `_unrated: true` — ours, not INV-01. The FIGURE is unchanged (no rate reads as 0, as it always did); the DOCUMENT may no longer head
   * itself "tax invoice" over it (invoice.build → kind 'held', reason 'unrated'). Absent on every rated line, so every other invoice keeps its shape.
   */
  function markUnrated_(item, line) {
    const given = givenRate_(line);
    if ((given === undefined || given === null || given === '') && !line.rcm_category) item._unrated = true;
    return item;
  }

  /* ── the money bridge (v1.74.0 · ACC-206 F · DECISIONS 2026-10-30 "The money must add up, or the sale stops") ──── */

  /**
   * ⭐⭐⭐ THE ENGINE CHECKS ITS OWN ANSWER BEFORE IT ANSWERS. Athi, 2026-10-30: "it cannot compute, the compute engine does it,
   * afterwards, everything is data … if you compute anything anywhere, it is wrong." determine() walks the money from the most a
   * customer could pay down to the total it asks for — gross → each applied offer → net → taxable → tax → round-off → total — over
   * its OWN line figures, in the currency's minor units (integers: a float never decides), and names the FIRST step that does not
   * add up with the exact amount. The answer is `_cb.bridge` (moneyOf copies it as `money.bridge`): a CODE the till and the server
   * branch on — `ok`, else `step` · `unexplained_minor` · `line?` · `words` — never a regex over prose. On `ok: false` the sale STOPS
   * (the owner may let it through with a recorded override; that is the caller's); nothing after the engine adds or subtracts.
   *   steps: gross · offer × N (or ONE `discount` row) · net · taxable · tax · round_off · total — { name, amount, amount_minor }
   *   lines: [{ line, gross_minor, net_minor, taxable_minor, tax_minor, total_minor }] — what each line ties on
   * `offers` (determine input, optional) is the offers engine's `evaluate().adjustments` handed in AS IT GAVE THEM (amount negative =
   * money off; a `shipping` or `note` row is not a price), so step 2 has its own source and a list that does not match the lines'
   * discounts is refused at `offers`. Without the list the lines' discounts are one declared row — every caller before v1.74.0.
   * ⚠️ A line's rounding is NOT a step: since v1.43.0 an inclusive line's taxable value is price − tax, so every line ties exactly
   * (SPLIT-01: ₹10 @ 18% is 8.47 + 1.53 = 10.00, proven over every golden case); the invoice's `RndOffAmt` (the pack's unit — 0.01 for
   * IN · AU · AE, a whole yen for JP) is the ONE declared rounding. A negative line is refused at `gross`: a credit note is positive
   * lines under its own purpose, never a minus sign the engine would otherwise clamp to 0 in silence.
   */
  const NOT_A_PRICE_ = /^(shipping|note)$/;
  /** minor units of a figure already rounded to LINE_DP_ — an integer, so the bridge compares integers and never a float */
  function minor_(x) {
    return Math.round(Number((num(x) * Math.pow(10, LINE_DP_)).toPrecision(15)));
  }
  /** the tax a line COLLECTS on the invoice: its GST / VAT heads and the cess — never the RCM heads, which the supplier does not bill */
  function lineTaxMinor_(item) {
    return minor_(item.CgstAmt) + minor_(item.SgstAmt) + minor_(item.IgstAmt) + minor_(item.TaxAmt) + minor_(item.CesAmt);
  }
  /** one bridge row: the figure in the invoice's units beside its minor-unit integer */
  function stepRow_(name, amountMinor, more) {
    return Object.assign({ name, amount: amountMinor / Math.pow(10, LINE_DP_), amount_minor: amountMinor }, more || {});
  }
  /** step 2's rows: each applied offer's OWN amount (scope line | cart), or ONE `discount` row from the lines when no list was handed in */
  function offerRows_(offers, discountMinor) {
    if (!Array.isArray(offers)) return { rows: [stepRow_('discount', discountMinor)], stated: null };
    const rows = offers
      .filter((offer) => offer && !NOT_A_PRICE_.test(String(offer.scope || '')))
      .map((offer) => stepRow_('offer', minor_(-num(offer.amount)), { offer_id: offer.offer_id == null ? null : offer.offer_id, label: String(offer.label || ''), scope: offer.scope || null }));
    return { rows, stated: rows.reduce((sum, row) => sum + row.amount_minor, 0) };
  }
  /** a line as the bridge reads it: its price, what the customer owes for it (price − its discount), its taxable value, its collected tax, its total */
  function bridgeLine_(item, index) {
    const gross = minor_(item.TotAmt);
    return { line: index, gross_minor: gross, net_minor: gross - minor_(item.Discount), taxable_minor: minor_(item.AssAmt), tax_minor: lineTaxMinor_(item), total_minor: minor_(item.TotItemVal) };
  }
  /**
   * the first line that does not tie, or null: a negative line (`gross`) · a discount above the price (`offers`) · taxable + tax ≠ total,
   * or a total that is neither the price (tax inside it) nor the price plus its tax (`line`)
   */
  function lineBreak_(lines) {
    for (const l of lines) {
      if (l.gross_minor < 0) return { step: 'gross', line: l.line, unexplained_minor: -l.gross_minor };
      if (l.net_minor < 0) return { step: 'offers', line: l.line, unexplained_minor: -l.net_minor };
      if (l.taxable_minor + l.tax_minor !== l.total_minor) return { step: 'line', line: l.line, unexplained_minor: l.total_minor - l.taxable_minor - l.tax_minor };
      if (l.total_minor !== l.net_minor && l.taxable_minor !== l.net_minor) return { step: 'line', line: l.line, unexplained_minor: l.total_minor - l.net_minor };
    }
    return null;
  }
  /** the invoice-level ties, in the order the money walks: offers → taxable → tax → total; → null or { step, unexplained_minor } */
  function totalBreak_(ties) {
    if (ties.stated !== null && ties.stated !== ties.discount) return { step: 'offers', unexplained_minor: ties.discount - ties.stated };
    if (ties.sumTaxable !== ties.taxable) return { step: 'taxable', unexplained_minor: ties.taxable - ties.sumTaxable };
    if (ties.sumTax !== ties.tax) return { step: 'tax', unexplained_minor: ties.tax - ties.sumTax };
    if (ties.taxable + ties.tax + ties.round_off !== ties.total) return { step: 'total', unexplained_minor: ties.total - ties.taxable - ties.tax - ties.round_off };
    return null;
  }
  /** the shopkeeper's sentence for a refusal — the step and the amount in the invoice's units; the CODE (`step`, `unexplained_minor`) is what a client branches on */
  function bridgeWords_(fail) {
    const where = fail.line === undefined ? fail.step : fail.step + ' (line ' + (fail.line + 1) + ')';
    return 'Does not add up at ' + where + ': ' + (fail.unexplained_minor / Math.pow(10, LINE_DP_)).toFixed(LINE_DP_) + ' unexplained.';
  }
  const HEAD_MEMBERS_ = [
    ['CgstVal', 'CgstAmt'],
    ['SgstVal', 'SgstAmt'],
    ['IgstVal', 'IgstAmt'],
    ['CesVal', 'CesAmt'],
    ['TaxVal', 'TaxAmt']
  ];
  /**
   * ⭐ v1.84.0 (CTR-214): the engine's OTHER copy of every tax head, for the api's mismatch check — NOT a second calculation: integer minor sums of the
   * ItemList lines' own head amounts, a different path from bySlab → r2 → ValDtls / _cb.slabs. One `total` row and one `slab` row per rate (rate-ascending),
   * ALL FIVE members on every row, zeros included, so the api walks the engine's own keys and holds no head map; each row names its currency (CUR-1).
   * → undefined (no heads, the bridge is otherwise whole) when the currency is unknown or malformed, or two rows would stand for one rate
   * (a rate written two ways, "5" and "5.0"): the api reads an absent `heads` as a bill from an engine before v1.84.0 and refuses it where it must. Never throws.
   */
  function headsOf_(ItemList, currency) {
    if (!isoOf_(currency)) return undefined;
    const members = () => HEAD_MEMBERS_.reduce((o, pair) => Object.assign(o, { [pair[0]]: 0 }), {});
    const totalRow = { level: 'total', currency, minor: members() };
    const bySlab = {};
    for (const item of ItemList) {
      const rate = Number(item.GstRt);
      if (!Number.isFinite(rate)) return undefined;
      const row = bySlab[String(item.GstRt)] || (bySlab[String(item.GstRt)] = { level: 'slab', rate, base_minor: 0, currency, minor: members() });
      row.base_minor += minor_(item.AssAmt);
      HEAD_MEMBERS_.forEach((pair) => {
        const m = minor_(item[pair[1]]);
        row.minor[pair[0]] += m;
        totalRow.minor[pair[0]] += m;
      });
    }
    const rows = Object.keys(bySlab).map((k) => bySlab[k]);
    if (new Set(rows.map((r) => r.rate)).size !== rows.length) return undefined;
    return [totalRow].concat(rows.sort((a, b) => a.rate - b.rate));
  }
  /** the bridge over an invoice's own ItemList and ValDtls (see the block above) → { ok, decimals, steps, lines, heads?, step?, line?, unexplained_minor?, words? } */
  function bridgeOf_(ItemList, figures, offers, currency) {
    const lines = ItemList.map(bridgeLine_);
    const sum = (key) => lines.reduce((total, row) => total + row[key], 0);
    const gross = sum('gross_minor'),
      discount = gross - sum('net_minor');
    const offerStep = offerRows_(offers, discount);
    const ties = {
      stated: offerStep.stated,
      discount,
      sumTaxable: sum('taxable_minor'),
      sumTax: sum('tax_minor'),
      taxable: minor_(figures.AssVal),
      tax: minor_(figures.CgstVal) + minor_(figures.SgstVal) + minor_(figures.IgstVal) + minor_(figures.TaxVal) + minor_(figures.CesVal),
      round_off: minor_(figures.RndOffAmt),
      total: minor_(figures.TotInvVal)
    };
    const steps = [stepRow_('gross', gross)].concat(offerStep.rows, [
      stepRow_('net', gross - discount),
      stepRow_('taxable', ties.taxable),
      stepRow_('tax', ties.tax),
      stepRow_('round_off', ties.round_off),
      stepRow_('total', ties.total)
    ]);
    const fail = lineBreak_(lines) || totalBreak_(ties);
    const heads = headsOf_(ItemList, currency);
    const out = Object.assign({ ok: !fail, decimals: LINE_DP_, steps, lines }, heads ? { heads } : {});
    return fail ? Object.assign(out, fail, { words: bridgeWords_(fail) }) : out;
  }

  /* ── the invoice ───────────────────────────────────────────────────────────────────────────────────────────── */

  /**
   * determine({ seller, buyer, lines, priceIncludesTax, reverseCharge, supplyKind, offers? }) → the INV-01 shape + notes, and `_cb.bridge`:
   * the engine's own check that gross → offers → net → taxable → tax → round-off → total add up (v1.74.0, ACC-206 F; the block above).
   * `offers` is the offers engine's `evaluate().adjustments`, handed in as given, so each applied offer is its own named step.
   *
   * `seller` { Gstin, LglNm, State, … }   ·   `buyer` { Gstin, LglNm, Pos, State, … }
   *
   * ⚠️ `Pos` (place of supply) IS NOT THE BUYER'S ADDRESS. It is usually the delivery state, and for services it
   * can be neither party's registered state. It is therefore taken as its own field and falls back to the buyer's
   * `State` only when absent — with a note saying so, because a silent fallback is how the wrong tax gets charged
   * without anyone being able to see why afterwards.
   */
  function determine(input) {
    var outer = LINE_DP_;
    try {
      return determine_(input);
    } finally {
      LINE_DP_ = outer;
    } /* A3: the currency's decimals hold for this call only */
  }
  /** the seller's and the buyer's country codes, trimmed and upper case ('' when none is on record) */
  function countryPair_(seller, buyer) {
    return [seller, buyer].map((party) => String(party.Country || party.country || '').trim().toUpperCase());
  }
  /** EL-TAX F11 (CTRY-94): a seller WITH a home pack bills under that pack's scheme only; a foreign scheme from a line or the caller is refused, never resolved to another country's pack */
  function homeSchemeOnly_(homePack, scheme, pack, seller) {
    /* TAX-02 F3 (CTRY-94, never another country's rules, not even through a scheme two packs share): a seller whose country has NO pack, handed a STATE-SPLIT pack (India's CGST/SGST rule, decimals and round-off) by the scheme name alone, is refused. A scheme no pack carries, or a border pack's, keeps the border rule the golden locks (a decision for the coordinator: refuse that too). */
    if (!homePack && pack && pack.supply === 'state') throw refused_("no tax pack for the seller's country (" + sellerCountry_(seller).toUpperCase().slice(0, 3) + "): the scheme " + scheme + " belongs to another country's pack and is not used for it", 'TAX_NO_PACK');
    if (homePack && homePack.scheme && String(homePack.scheme).toUpperCase() !== scheme) {
      throw refused_('tax scheme ' + scheme + " is not the scheme of the seller's country (" + String(homePack.scheme).toUpperCase() + '): refused, no other country rules are used', 'TAX_FOREIGN_SCHEME');
    }
  }
  /* AS-F-01: reverse charge from an UNREGISTERED supplier with no state on record — the place of supply of the recipient's own purchase is the recipient's state, so the supply is intra-state (central and state tax) and the recipient self-assesses; the supplier's silence on state no longer drops the liability. Only when the recipient says `rcm` and has a state; a registered supplier's state is never guessed. (Statute section: not cited in CITE-1129.) */
  function supplyOfRcm_(inp, seller, sellerState, pos, notes) {
    const noSupplierState = inp.rcm === true && !sellerState && !!pos && (!String(seller.Gstin || seller.gstin || '').trim() || String(seller.RegType || seller.reg_type || seller.gst_registration || '').trim().toLowerCase() === 'unregistered');
    if (!noSupplierState) return supplyType(sellerState, pos);
    notes.push("The supplier has no state on record: for reverse charge the place of supply is the recipient's own state, so the same-state split (central and state tax) was applied.");
    return 'intra';
  }
  function determine_(input) {
    const inp = input || {};
    const seller = inp.seller || {};
    const buyer = inp.buyer || {};
    const notes = [];

    let pos = String(buyer.Pos || buyer.place_of_supply || '').trim();
    if (!pos && (buyer.State || buyer.state)) {
      pos = String(buyer.State || buyer.state).trim();
      notes.push(
        "Place of supply was not given, so the buyer's state was used. For a delivery elsewhere, or for " +
          'a service, state the place of supply — it, not the address, decides the tax.'
      );
    }
    const sellerState = String(seller.State || seller.state || '').trim();
    /* The scheme comes from the LINES (the slab each cites carries it) or the caller; GST unless someone says otherwise.
     Mixed schemes on one invoice are not a thing — one seller, one jurisdiction — so the first rated line decides. */
    const linesIn = Array.isArray(inp.lines) ? inp.lines : [];
    const firstScheme = (linesIn.find((item) => item && item.tax_scheme) || {}).tax_scheme;
    /* ⭐ …or the seller's COUNTRY's pack, or — for a party with no country, which is every invoice written before packs —
     the default country's (tax-packs DEFAULT_COUNTRY: India, as it always was, now named). */
    const P = taxPacks_();
    const rcmImportPack = inp.rcm ? rcmImportPack_(P, seller, buyer) : null; /* AERC: an import under reverse charge is the RECIPIENT's pack's (null for every other bill) */
    const homePack = rcmImportPack || P.packFor(seller.Country || seller.country); /* CTRY-94: a seller with no country has no home pack and is refused below — never India, not even through a scheme two packs share */
    const scheme = String(inp.scheme || firstScheme || (homePack && homePack.scheme) || '')
      .trim()
      .toUpperCase();
    if (!scheme || !sellerCountry_(seller)) throw noScheme_(seller);
    /* ⭐ HOW THE SUPPLY IS CLASSIFIED IS THE PACK'S: 'state' splits by place of supply (India); anything else — including a
     scheme no pack describes yet — is decided at the border, as it always was. */
    /* ⭐ v1.34.0 (AU1): the seller's OWN country's pack decides when it carries this scheme — two countries both call their tax 'GST' (India splits by
     state, Australia does not), so the scheme alone cannot pick the pack. A seller with no country, or a scheme its pack does not carry, reads as before. */
    const pack = homePack && String(homePack.scheme || '').toUpperCase() === scheme ? homePack : P.packForScheme(scheme);
    homeSchemeOnly_(homePack, scheme, pack, seller);
    LINE_DP_ = decimalsOfPack_(pack); /* A3: every line of this invoice rounds to its currency's decimals */
    const split = !!(pack && pack.supply === 'state');
    let supply, exportState = null; /* R6-01: for a border pack and a buyer in another country: 'stated' | 'denied' | 'asked' (tax-export.stateOf) */
    let indiaExport = false; /* G-F-F6 (VERIFY-GF-TAX F6): a state-split pack (India) zero-rates a sale only when it STATES an export to a buyer abroad (IGST Act s.16(1)(a)) */
    if (split) {
      const [scI, bcI] = countryPair_(seller, buyer);
      indiaExport = inp.isExport === true && !!scI && !!bcI && scI !== bcI;
      if (indiaExport) exportState = 'stated';
      supply = supplyOfRcm_(inp, seller, sellerState, pos, notes);
    } else {
      /* A VAT-type scheme turns on the BORDER, not the state: same country → domestic (full rate); another country
       → cross-border (nothing charged) ONLY when the sale is STATED to be an export (inp.isExport === true, R6-01); not stated → taxed as
       domestic and the answer carries `_cb.export: 'asked'`; unknown when either country is missing. */
      const [sc, bc] = countryPair_(seller, buyer);
      /* AERC: the purchase is received in the recipient's country, so it is assessed there ('domestic' to the recipient's pack); it is not an export of the supplier's */
      supply = rcmImportPack ? 'domestic' : !sc || !bc ? 'unknown' : sc === bc ? 'domestic' : exportRule_().decide(inp, pack, scheme, sc, bc, notes);
      exportState = rcmImportPack ? null : exportStateOf_(supply, sc, bc, inp, pack);
      if (supply === 'unknown')
        notes.push('The ' + (sc ? 'buyer' : 'seller') + ' has no country on record, so domestic vs cross-border cannot be decided. Nothing was assumed.');
    }
    if (supply === 'unknown' && split && !indiaExport) {
      notes.push(
        sellerState
          ? 'No place of supply, so CGST/SGST vs IGST cannot be decided. Nothing was assumed.'
          : 'The seller has no state on record, so CGST/SGST vs IGST cannot be decided. Nothing was assumed.'
      );
    }

    const priceIncludesTax = !!inp.priceIncludesTax;
    const reverseCharge = !!inp.reverseCharge;
    /**
     * ⭐ REGISTRATION TYPE DECIDES WHAT MAY BE CHARGED, BEFORE ANY RATE DOES (Tally's M1/M2; STUDY §6 G2).
     *   seller composition → the invoice carries NO tax: the dealer pays a flat % on turnover and may not collect
     *                        GST from the buyer. The slab rate is still recorded per line (for the trader's own
     *                        books) but every head is zero and the total is the assessable value.
     *   buyer sez          → zero-rated supply (with LUT): rate 0 on the invoice, SupTyp SEZWOP, credit retained.
     *   buyer unregistered → B2C, by definition (also what a missing GSTIN already implied).
     *   seller unregistered → NO tax may be collected (v1.49.0, ENG-FIX2 C1): a seller not registered for the scheme cannot charge it, in
     *                        every pack — India below the threshold, an AU business under $75k, a UAE trader under the mandatory limit.
     *                        The counter always said so through `zeroRated`; the server's invoice path reads the party and did not.
     *                        ⚠️ Reverse charge is NOT silenced by it: an unregistered SUPPLIER is the commonest RCM case — the recipient
     *                        self-assesses that line's heads (see the RCM branch below), the supplier's own heads stay 0.
     * `RegType` on either party: 'regular' | 'composition' | 'unregistered' | 'sez'. Absent = regular.
     */
    const regOf = (p) =>
      String(p.RegType || p.reg_type || p.gst_registration || 'regular')
        .trim()
        .toLowerCase();
    const sellerComposition = regOf(seller) === 'composition';
    const sellerUnregistered = regOf(seller) === 'unregistered';
    const buyerSez = regOf(buyer) === 'sez';
    const buyerUnregistered = regOf(buyer) === 'unregistered';
    const zeroRatedSupply = sellerComposition || buyerSez || indiaExport || !!inp.zeroRated;
    const zeroRate = zeroRatedSupply || sellerUnregistered;
    if (sellerComposition) notes.push('Composition scheme: no GST is charged on this invoice. The tax is paid on turnover, and the buyer cannot claim credit.');
    if (sellerUnregistered && !rcmImportPack)
      notes.push(
        'The seller is not registered for ' +
          scheme +
          ', so no ' +
          scheme +
          ' is charged on this invoice. The rate is stated for the record; the buyer gets no credit.'
      );
    if (indiaExport && !buyerSez && pack && pack.zero_rated && pack.zero_rated.export_stated_note) notes.push(pack.zero_rated.export_stated_note); /* TAX-02 (b): the sentence and its citation are the PACK's */
    if (buyerSez) notes.push('Supply to an SEZ unit: zero-rated (under LUT). The rate is stated for the record; no tax is charged.');
    const ctx = { supply, priceIncludesTax, zeroRate, scheme, split };
    /**
     * ⭐ REVERSE CHARGE FROM THE PACK (v1.20.0; CGST Act s.9(3) / 9(4) — the categories are tax-packs' DATA, none is named here).
     * Opt-in: `rcm: true` says "assess this as the RECIPIENT's purchase" — the buyer is the shop, the seller its supplier — so no
     * invoice computed before v1.20.0 changes. A line is under reverse charge when the pack has a category for it (the line's
     * `rcm_category`, else its SAC / HSN) AND the recipient is registered AND (the category is always-RCM, or the supplier is
     * unregistered). Such a line carries its tax in the RCM heads (`RcmCgstAmt` · `RcmSgstAmt` · `RcmIgstAmt`, `RcmCd`, `RcmItc`) and
     * NOTHING in CgstAmt / SgstAmt / IgstAmt: the supplier charged none, so the invoice total is the supplier's bill. ITC follows the
     * rate option the line carries (GTA at 5% allows none; at 18% it does). A line with no rate takes the category's first option.
     */
    const rcmPack = inp.rcm && !zeroRatedSupply && pack && pack.rcm ? pack : null; /* AERC: a VAT-type pack with a reverse-charge table (reg-ae) is assessed too, in its one head; AU's rcm is null */
    const supplierAbroad = !!rcmImportPack || supplierAbroad_(seller, buyer);
    const supplierRegistered = !!String(seller.Gstin || seller.gstin || '').trim() && regOf(seller) !== 'unregistered';
    const recipientRegistered = !!String(buyer.Gstin || buyer.gstin || '').trim() && regOf(buyer) !== 'unregistered';
    const rcmOf = [], kindsOf = [], bandsOf = [], kindWhy = [];
    /**
     * ⭐ v1.34.0 (AU1) — A LINE'S SUPPLY KIND FROM THE PACK (GST Act Div 38 GST-free · Div 40 input taxed; the table is the pack's `supplyKinds`, none is
     * named here). A line that names a kind (`supply_kind`) takes that kind's rate — 0 for a GST-free or input-taxed line — and the invoice SAYS WHY, in
     * the notes and in `_cb.kinds` (present only when a line named one, so every other invoice keeps its shape). A pack with no table reads as before.
     */
    const kinds = pack && pack.supplyKinds && typeof pack.supplyKinds === 'object' ? pack.supplyKinds : null;
    const ItemList = linesIn.map((item, index) => {
      let line = item || {};
      const named = kinds && (line.supply_kind || line.tax_kind);
      if (named) {
        const key = String(named).trim().toLowerCase().replace(/-/g, '_');
        const kind = Object.prototype.hasOwnProperty.call(kinds, key) ? kinds[key] : null;
        if (!kind)
          notes.push(
            'Line ' +
              (index + 1) +
              ': "' +
              String(named).slice(0, 20) +
              '" is not a supply kind this pack knows (' +
              Object.keys(kinds).join(', ') +
              "); the line's own rate was used."
          );
        else {
          const nestedGiven = givenRate_(line);
          const nestedRate = kind.rate === 0 ? 0 : nestedGiven !== undefined && nestedGiven !== null && nestedGiven !== '' ? num(nestedGiven) : num(kind.rate);
          line = Object.assign({}, line, { rate: nestedRate });
          if (kind.rate === 0) notes.push((kindWhy[index] = 'Line ' + (index + 1) + ': ' + kind.why));
          kindsOf[index] = { line: index, kind: kind.id || key, rate: nestedRate, credit: kind.credit, bas: kind.bas || null, why: kind.why || null };
          /* v1.37.0 (AE1): a pack whose return is not a BAS names the kind's return BOX (reg-ae: VAT201 Box 1 · 4 · 5) — present only when the pack's row has one, so every AU row keeps its shape */
          if (kind.box != null) kindsOf[index].box = String(kind.box);
        }
      }
      const cat = rcmPack ? P.rcmCategoryFor(rcmPack, { id: line.rcm_category, code: line.hsn || line.hsn_code || line.HsnCd }) : null;
      if (!reverseChargeApplies_(cat, recipientRegistered, supplierRegistered, supplierAbroad)) {
        if (rcmImportPack) return unassessedImportLine_(notes, index, markUnrated_(itemLine(line, Object.assign({}, ctx, { zeroRate: true }), index), line)); /* AERC: a foreign supplier charges no VAT and no category applies: nothing assessed, said, never guessed */
        return bandedKindItem_(P, pack, line, ctx, { index, asOf: inp.asOf, named: (pack && pack.price_bands ? null : named) || inp.rateFromOriginal, said: bandsOf, notes }, kindsOf, kindWhy); /* CTRY-139: the band re-rates every line the law has not taken out; where a pack carries bands a line KIND cannot (bandedKindItem_) */ /* CTRY-139: the price band re-rates every line the law has not taken out */
      }
      const given = givenRate_(line);
      const hasRate = given !== undefined && given !== null && given !== '';
      const opt = (hasRate ? cat.rates.find((entry) => entry.rate === num(given)) : null) || cat.rates[0];
      const rate = hasRate ? num(given) : num(opt.rate);
      if (hasRate && opt.rate !== null && opt.rate !== num(given))
        notes.push(
          'Line ' +
            (index + 1) +
            ': ' +
            rate +
            '% is not a rate the notification gives for ' +
            cat.name +
            ' (' +
            cat.rates.map((entry) => entry.rate).join(' or ') +
            '%); credit was read as for the first option.'
        );
      /* the recipient self-assesses this line: its heads are computed even when the (unregistered) supplier may charge none */
      const it = itemLine(Object.assign({}, line, { rate }), Object.assign({}, ctx, { priceIncludesTax: false, zeroRate: false }), index);
      const heads = { cgst: it.CgstAmt, sgst: it.SgstAmt, igst: it.IgstAmt };
      it.RcmCd = cat.id;
      it.RcmCgstAmt = heads.cgst;
      it.RcmSgstAmt = heads.sgst;
      it.RcmIgstAmt = heads.igst;
      if (!split) Object.assign(it, { RcmTaxAmt: it.TaxAmt, TaxAmt: 0 }); /* AERC: the ONE head of a VAT-type pack, in the same place India's three heads go */
      it.RcmItc = !!opt.itc;
      it.CgstAmt = 0;
      it.SgstAmt = 0;
      it.IgstAmt = 0;
      it.TotItemVal = r2(it.AssAmt + it.CesAmt);
      rcmOf[index] = { line: index, category: cat.id, section: cat.section, notification: cat.notification || cat.cite, serial: cat.serial, rate, itc: !!opt.itc };
      return it;
    });
    const rcmLines = rcmOf.filter(Boolean);
    if (rcmLines.length) notes.push(rcmNote_(rcmLines, split));

    /**
     * ⚠️⚠️ SUMMED PER SLAB, ROUNDED ONCE — not rounded per line and added up. Every line is already 2dp, but the
     * INVOICE total is what a counterparty reconciles, and the round-off is a declared field (`RndOffAmt`) rather
     * than a silent adjustment. A paise mismatch here is not cosmetic: it is the single most common reason a
     * counterparty's system rejects an otherwise correct invoice.
     */
    const bySlab = {};
    let AssVal = 0,
      CgstVal = 0,
      SgstVal = 0,
      IgstVal = 0,
      CesVal = 0,
      Discount = 0,
      TaxVal = 0;
    const rcmVal = { c: 0, s: 0, i: 0, t: 0 };
    for (const it of ItemList) {
      if (it.RcmCd) {
        rcmVal.c += it.RcmCgstAmt;
        rcmVal.s += it.RcmSgstAmt;
        rcmVal.i += it.RcmIgstAmt;
        if (it.RcmTaxAmt != null) rcmVal.t += it.RcmTaxAmt; /* AERC: only a VAT-type row carries the one head; India rows carry three and no RcmTaxAmt (absent is not 0, it is not there) */
      }
      AssVal += it.AssAmt;
      CgstVal += it.CgstAmt;
      SgstVal += it.SgstAmt;
      TaxVal += it.TaxAmt || 0;
      IgstVal += it.IgstAmt;
      CesVal += it.CesAmt;
      Discount += it.Discount;
      const k = String(it.GstRt);
      const s = bySlab[k] || (bySlab[k] = { GstRt: it.GstRt, AssVal: 0, CgstVal: 0, SgstVal: 0, IgstVal: 0, CesVal: 0 });
      s.AssVal += it.AssAmt;
      s.CgstVal += it.CgstAmt;
      s.SgstVal += it.SgstAmt;
      s.IgstVal += it.IgstAmt;
      s.CesVal += it.CesAmt;
      if (it.TaxAmt)
        s.TaxVal =
          (s.TaxVal || 0) +
          it.TaxAmt; /* v1.34.0: the ONE head of a scheme that does not split (AU GST, a VAT) — absent when nil, so every India slab keeps its shape */
    }
    AssVal = r2(AssVal);
    CgstVal = r2(CgstVal);
    SgstVal = r2(SgstVal);
    IgstVal = r2(IgstVal);
    CesVal = r2(CesVal);
    Discount = r2(Discount);
    TaxVal = r2(TaxVal);
    for (const k of Object.keys(bySlab)) {
      const s = bySlab[k];
      s.AssVal = r2(s.AssVal);
      s.CgstVal = r2(s.CgstVal);
      s.SgstVal = r2(s.SgstVal);
      s.IgstVal = r2(s.IgstVal);
      s.CesVal = r2(s.CesVal);
      if (s.TaxVal !== undefined) s.TaxVal = r2(s.TaxVal);
    }
    const kindLines = kindsOf.filter(Boolean);
    const beforeRound = r2(AssVal + CgstVal + SgstVal + IgstVal + CesVal + TaxVal);
    /* ⭐ the unit the total rounds to is the pack's (India: a whole rupee). A scheme with no pack keeps the whole unit it
     always had — ⚠️ wrong for most VAT countries, and the reason a country needs its pack before it bills. */
    const unit = (pack && pack.invoice_round_to) || 1;
    const roundTo = (v) => (unit === 1 ? roundWhole_(v) : r2(roundWhole_(v / unit) * unit));
    const TotInvVal = roundTo(beforeRound);
    const RndOffAmt = r2(TotInvVal - beforeRound);

    /**
     * ⚠️ REVERSE CHARGE IS SHOWN, NOT COLLECTED. When the buyer accounts for the tax, the invoice still states the
     * rate and the amount — the buyer needs both to self-assess — but the seller does not collect it, so the
     * payable is the assessable value alone. Printing the tax-inclusive total as the amount due would ask the
     * customer to pay tax twice, once here and once to the government.
     */
    const AmountPayable = reverseCharge ? roundTo(r2(AssVal + Discount * 0)) : TotInvVal;
    if (reverseCharge) {
      notes.push('Reverse charge: the buyer accounts for the tax. The tax is stated for their records; ' + 'only the taxable value is payable to you.');
    }
    if (priceIncludesTax) {
      notes.push('Your prices include tax, so the taxable value was worked back out of each price.');
    }
    return {
      TranDtls: {
        TaxSch: scheme,
        SupTyp: String(inp.supplyKind || (buyerSez ? 'SEZWOP' : indiaExport ? 'EXPWOP' : buyer.Gstin && !buyerUnregistered ? 'B2B' : 'B2C')),
        RegRev: reverseCharge || rcmLines.length ? 'Y' : 'N',
        IgstOnIntra: 'N'
      },
      SellerDtls: pick(seller, ['Gstin', 'LglNm', 'TrdNm', 'Addr1', 'Addr2', 'Loc', 'Pin', 'State', 'Ph', 'Em']),
      BuyerDtls: Object.assign(pick(buyer, ['Gstin', 'LglNm', 'TrdNm', 'Addr1', 'Addr2', 'Loc', 'Pin', 'State', 'Ph', 'Em']), { Pos: pos }),
      ItemList,
      ValDtls: Object.assign(
        { AssVal, CgstVal, SgstVal, IgstVal, CesVal, StCesVal: 0, Discount, RndOffAmt, TotInvVal, TaxVal },
        /* v1.20.0 — the RCM heads, present ONLY on an invoice with a reverse-charge line (every other invoice keeps its shape) */
        rcmLines.length ? Object.assign({ RcmCgstVal: r2(rcmVal.c), RcmSgstVal: r2(rcmVal.s), RcmIgstVal: r2(rcmVal.i) }, split ? {} : { RcmTaxVal: r2(rcmVal.t) }) : {}
      ),
      /* Ours, beside the standard shape rather than inside it — a caller needs these and INV-01 has nowhere for them. */
      _cb: {
        scheme,
        supply,
        place_of_supply: pos,
        seller_state: sellerState,
        slabs: Object.values(bySlab),
        amount_payable: AmountPayable,
        reverse_charge: reverseCharge,
        ...applicabilityOf_({ sellerComposition, sellerUnregistered, buyerSez, zeroRated: !!inp.zeroRated }) /* ACC-125: applicability + reason */,
        price_includes_tax: priceIncludesTax,
        bridge: bridgeOf_(ItemList, { AssVal, CgstVal, SgstVal, IgstVal, CesVal, TaxVal, RndOffAmt, TotInvVal }, inp.offers, packCurrency_(pack)) /* v1.74.0: ok, or the first step that does not add up and by how much — the sale stops on ok: false */,
        ...(rcmLines.length ? { rcm: rcmLines } : {}),
        ...bandsAnswer_(bandsOf) /* CTRY-139: `bands`, each line a price band re-rated: { line, band, from, side, rate, was } — present only then, so every other invoice keeps its shape */,
        ...exportAnswer_(exportState) /* R6-01: present only for a border pack and a foreign buyer: 'stated' (zero-rated) · 'denied' (taxed, the shop said not an export) · 'asked' (taxed, the door must ask) */,
        ...(kindLines.length ? { kinds: kindLines } : {}) /* v1.34.0: the supply kind each line named (GST-free · input-taxed · taxable), with why */,
        notes
      }
    };
  }

  function pick(o, keys) {
    const src = o || {};
    const out = {};
    for (const text of keys) {
      const v = src[text] !== undefined ? src[text] : src[text.toLowerCase()];
      if (v !== undefined && v !== null && String(v) !== '') out[text] = v;
    }
    return out;
  }

  /* ── the provider seam ─────────────────────────────────────────────────────────────────────────────────────── */

  /**
   * ⭐ THE SEAM, BORROWED FROM MEDUSA'S ITaxProvider AND WIDENED. Same two methods, same "return tax lines" idea —
   * so a future Avalara/ClearTax provider is a drop-in — but the context carries BOTH parties, because a provider
   * that cannot see the place of supply cannot answer an Indian question.
   *
   * ⚠️ THE DEFAULT PROVIDER DETERMINES NOTHING IT WAS NOT TOLD. It applies the rate on the line and splits it by
   * the supply type. It has no rate table, so it can never be stale — and it can never answer "what rate is this?"
   * either. That question belongs to the entity's HSN declarations or to a real provider, and pretending otherwise
   * is how a compliance liability gets shipped as a convenience.
   */
  const systemProvider = {
    getIdentifier() {
      return 'cb_system';
    },
    getTaxLines(lines, context) {
      const out = determine(Object.assign({}, context, { lines }));
      return out.ItemList.map((item) => ({
        line_item_id: item._line_id,
        rate: item.GstRt,
        code: item.HsnCd,
        name: out._cb.supply === 'inter' ? 'IGST' : out._cb.supply === 'intra' ? 'CGST+SGST' : String(out._cb.scheme || '') /* TAX-02 F7: a one-head scheme (domestic · cross · unknown) is named by its scheme, never by a state split it does not have */,
        provider_id: 'cb_system',
        CgstAmt: item.CgstAmt,
        SgstAmt: item.SgstAmt,
        IgstAmt: item.IgstAmt,
        AssAmt: item.AssAmt,
        ...(out._cb.supply !== 'inter' && out._cb.supply !== 'intra' ? { TaxAmt: item.TaxAmt, CesAmt: item.CesAmt } : {}) /* TAX-02 F7: the one head of a non-splitting scheme (the split heads above stay zero) */
      }));
    }
  };

  /* ── reading an issued invoice ─────────────────────────────────────────────────────────────────────────────── */

  /**
   * ⭐⭐⭐ PLACE OF SUPPLY — ONE RULE, FOR EVERY HOST (Athi, 2026-10-02; IGST Act s.10(1)(a)). Goods are supplied where their
   * movement terminates for delivery. A counter bill is handed over at the counter, so it is the SHOP's state — CGST + SGST,
   * even for a registered buyer from another state. Only a bill that RECORDS a delivery to a state (`delivery.state_code`)
   * is supplied there. Lived as two hand-kept copies (the counter page and the server) for one afternoon; here it is one.
   */
  function placeOfSupply(rec, shopState) {
    const shop = String(shopState == null ? '' : shopState).trim();
    const d = rec && typeof rec === 'object' && rec.delivery && typeof rec.delivery === 'object' ? rec.delivery : null;
    let to = d ? String(d.state_code == null ? '' : d.state_code).trim() : '';
    if (/^\d$/.test(to)) to = '0' + to;
    const recipient = serviceRecipientState_(rec);
    if (recipient) return recipient; /* IGST Act s.12(2)(a): a service to a REGISTERED recipient is supplied at the recipient's location, counter or not */
    return /^\d{2}$/.test(to) ? to : shop;
  }
  /**
   * ⭐ IN-F-01: SERVICES (IGST Act s.12). A bill whose every line is a service (is_service, or a SAC, the 99… heading) to a REGISTERED recipient
   * (buyer.registered, or a GSTIN in buyer.tax_id) is supplied at the recipient's location: their state_code, else the first two digits of the GSTIN.
   * An UNREGISTERED recipient falls to the delivery / address on the bill, else the supplier's location (s.12(2)(b)): placeOfSupply's old answer.
   * GOODS keep s.10(1)(a): over the counter = the shop's state; only a recorded delivery moves it. '' = this rule does not apply.
   */
  function serviceRecipientState_(rec) {
    const lines = rec && Array.isArray(rec.lines) ? rec.lines.filter((x) => x && !x.removed) : [];
    if (!lines.length || !lines.every((x) => x.is_service === true || /^99/.test(String(x.hsn || x.hsn_code || '')))) return '';
    const b = rec.buyer && typeof rec.buyer === 'object' ? rec.buyer : null;
    const id = b ? String(b.tax_id || b.Gstin || '').trim().toUpperCase() : '';
    if (!b || !(b.registered || id)) return '';
    let code = String(b.state_code == null ? '' : b.state_code).trim();
    if (/^\d$/.test(code)) code = '0' + code;
    if (/^\d{2}$/.test(code)) return code;
    return /^\d{2}/.test(id) ? id.slice(0, 2) : '';
  }

  /**
   * ⭐⭐⭐ moneyOf(invoice, currency?) — WHAT AN ISSUED INVOICE SAYS, IN THE HEADER'S OWN NAMES. A MAPPING, NOT A CALCULATION
   * (Athi, 2026-10-02: "the final computed values stored and the same has to be seen in every other place, no further
   * computation as the chit is frozen once it become chit"). determine() computed the invoice once; this only reads it out
   * — adding up heads the invoice already holds, nothing re-derived from prices. The counter's screen and slip, the
   * server's summary_json.money, the ledgers' readers and the buyer's popup all take their figures from here, so they can
   * never disagree about one frozen chit.
   *   { gross, savings, net, taxable, tax, total, round_off,          ← summary_json.money's names
   *     cgst, sgst, igst, cess, vat, supply, pos_state, currency_code,
   *     by_rate: { "<rate>": { taxable, cgst, sgst, igst, tax, cess? } },     ← every slab the invoice carries
   *     heads:   [ { name, rate, base, amount } ],                      ← the printed tax lines, rate > 0
   *     lines:   [ { gross, discount, taxable, cgst, sgst, igst, cess, tax, total } ],  ← ItemList, in order
   *     offers:  [ { offer_id, label, scope, amount } ],  bridge: { ok, steps, … } }  ← v1.74.0: COPIED from _cb.bridge, present only when the
   *                                                                                      invoice carries one (an invoice frozen before keeps its shape)
   * `net` is gross − savings (the price after offers, as the header has always meant it); `total` is the invoice's total.
   */
  function moneyOf(inv, currency) {
    /* A3: the books take the invoice in ITS currency's decimals — a 3-decimal rial's 0.528 tax must not become 0.53 here (the entry would not balance) */
    var outer = LINE_DP_;
    try {
      if (currency) {
        var M = typeof CBMoney !== 'undefined' && CBMoney.decimals ? CBMoney : typeof require === 'function' ? require('./money') : null;
        if (M && M.decimals) LINE_DP_ = M.decimals(currency);
      }
      return moneyOf_(inv, currency);
    } finally {
      LINE_DP_ = outer;
    }
  }
  /** ACC-191: a line is undecided when it has a rate above 0 but no head figure on it (supply 'unknown') — the same test the books use (books-hooks saleUndecided) */
  function undecidedLine_(item) {
    return num(item.GstRt) > 0 && !num(item.CgstAmt) && !num(item.SgstAmt) && !num(item.IgstAmt) && !num(item.TaxAmt) && !num(item.CesAmt);
  }
  /** ACC-191: the whole bill is undecided when its supply is unknown and any line is silent */
  function undecidedBill_(supply, items) {
    return supply === 'unknown' && items.some(undecidedLine_);
  }
  /** ACC-191: a figure that is "not decided" reads null, never the held 0 */
  const nullIf = (figure, silent) => (silent ? null : figure);
  /** one ItemList row as moneyOf's line; an undecided line (supply unknown, rate above 0, no head figure) reads its tax and heads as null */
  function moneyLine_(item, supply) {
    const silent = supply === 'unknown' && undecidedLine_(item);
    return {
      gross: r2(num(item.TotAmt)),
      discount: r2(num(item.Discount)),
      taxable: r2(num(item.AssAmt)),
      cgst: nullIf(r2(num(item.CgstAmt)), silent),
      sgst: nullIf(r2(num(item.SgstAmt)), silent),
      igst: nullIf(r2(num(item.IgstAmt)), silent),
      cess: nullIf(r2(num(item.CesAmt)), silent),
      tax: nullIf(r2(num(item.CgstAmt) + num(item.SgstAmt) + num(item.IgstAmt) + num(item.CesAmt) + num(item.TaxAmt)), silent),
      total: r2(num(item.TotItemVal))
    };
  }
  /** one slab as a by_rate row; an undecided slab (supply unknown, rate above 0, no head figure) reads its heads and tax as null */
  function rateRow_(slab, rate, schemeTax, supply) {
    const silent = supply === 'unknown' && rate > 0 && !num(slab.CgstVal) && !num(slab.SgstVal) && !num(slab.IgstVal) && !schemeTax && !num(slab.CesVal);
    return {
      taxable: r2(num(slab.AssVal)),
      cgst: nullIf(r2(num(slab.CgstVal)), silent),
      sgst: nullIf(r2(num(slab.SgstVal)), silent),
      igst: nullIf(r2(num(slab.IgstVal)), silent),
      tax: nullIf(r2(num(slab.CgstVal) + num(slab.SgstVal) + num(slab.IgstVal) + num(slab.CesVal) + schemeTax), silent)
    };
  }
  function moneyOf_(inv, currency) {
    const v = (inv && inv.ValDtls) || {},
      cb = (inv && inv._cb) || {},
      items = inv && Array.isArray(inv.ItemList) ? inv.ItemList : [];
    const supply = cb.supply || 'unknown', asked = cb.applicability === 'not_applicable' ? 'decided' : supply; /* TAX-02 F8: a bill the law makes not-applicable (composition · unregistered seller · SEZ · zero-rated) has a DECIDED zero, reason in _cb.reason */
    /* ACC-191: an undecided supply reads its tax as null ("not decided"), never 0; the total stays the price. supply:'unknown' is the marker (no new key). */
    const undecided = undecidedBill_(asked, items);
    const gross = r2(items.reduce((total, item) => total + num(item.TotAmt), 0));
    const savings = r2(num(v.Discount));
    const cgst = r2(num(v.CgstVal)),
      sgst = r2(num(v.SgstVal)),
      igst = r2(num(v.IgstVal)),
      cess = r2(num(v.CesVal)),
      vat = r2(num(v.TaxVal));
    const by_rate = {},
      heads = [];
    /* v1.34.0 (AU1): the ONE head of a scheme that does not split is named by its scheme, lower case — `gst` for Australia, `vat` for a VAT country — the same
     name the country's pack gives the head (reg-au taxHeads: ['gst']), so the books post by_rate[rate].gst as they post India's cgst. Absent on every India slab. */
    const single = String(cb.scheme || 'tax').toLowerCase();
    for (const s of cb.slabs || []) {
      const rt = num(s.GstRt),
        one = num(s.TaxVal);
      by_rate[String(rt)] = rateRow_(s, rt, one, supply);
      if (num(s.CesVal))
        by_rate[String(rt)].cess = r2(
          num(s.CesVal)
        ); /* v1.16.0: the slab's cess, so the books post it; absent when nil (the shape is unchanged for every other invoice) */
      if (one) by_rate[String(rt)][single] = r2(one);
      if (!rt) continue;
      if (one && supply === 'domestic') heads.push({ name: String(cb.scheme || 'TAX').toUpperCase(), rate: rt, base: r2(num(s.AssVal)), amount: r2(one) });
      if (supply === 'inter') heads.push({ name: 'IGST', rate: rt, base: r2(num(s.AssVal)), amount: r2(num(s.IgstVal)) });
      else if (supply === 'intra') {
        heads.push({ name: 'CGST', rate: rt / 2, base: r2(num(s.AssVal)), amount: r2(num(s.CgstVal)) });
        heads.push({ name: 'SGST', rate: rt / 2, base: r2(num(s.AssVal)), amount: r2(num(s.SgstVal)) });
      }
    }
    heads.sort((first, second) => first.rate - second.rate || (first.name < second.name ? -1 : 1));
    /* v1.20.0 — reverse charge, read from the lines that carry it (absent when none does, so every other invoice keeps its shape):
     rcm.rows is what a purchase_bill event takes as `rcm`; rcm.lines names each line's category and notification. */
    const rcm = rcmMoney_(cb, items);
    /* ⭐ A5 (v1.64.0): BY SUPPLY KIND — present only when a line named one (_cb.kinds), so every other invoice keeps its shape. Two kinds at the same
     rate (Australia's GST-free and input-taxed are both 0%) are two rows here; by_rate cannot tell them apart. A sale event that takes by_kind as
     its rows posts each kind on its own sales ledger (posting: sales_<kind> when the chart has one) — BAS G3, VAT201 boxes 4 and 5 read them. */
    let by_kind;
    const kl = Array.isArray(cb.kinds) ? cb.kinds : [];
    if (kl.length) {
      const kindOfLine = {};
      kl.forEach((x) => {
        kindOfLine[x.line] = x.kind;
      });
      const rows = {};
      items.forEach((item, index) => {
        const kind = kindOfLine[index] || 'standard',
          rt = num(item.GstRt),
          key = rt + '|' + kind;
        const row = rows[key] || (rows[key] = { rate: rt, kind, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, one: 0 });
        row.taxable += num(item.AssAmt);
        row.cgst += num(item.CgstAmt);
        row.sgst += num(item.SgstAmt);
        row.igst += num(item.IgstAmt);
        row.one += num(item.TaxAmt);
        row.tax += num(item.CgstAmt) + num(item.SgstAmt) + num(item.IgstAmt) + num(item.CesAmt) + num(item.TaxAmt);
      });
      by_kind = Object.keys(rows)
        .sort()
        .map((key) => {
          const w = rows[key],
            out = { rate: w.rate, kind: w.kind, taxable: r2(w.taxable), cgst: r2(w.cgst), sgst: r2(w.sgst), igst: r2(w.igst), tax: r2(w.tax) };
          if (w.one) out[single] = r2(w.one);
          return out;
        });
    }
    return Object.assign(
      {
        gross,
        savings,
        net: r2(gross - savings),
        taxable: r2(num(v.AssVal)),
        tax: nullIf(r2(cgst + sgst + igst + cess + vat), undecided),
        total: r2(num(v.TotInvVal)),
        round_off: r2(num(v.RndOffAmt)),
        cgst: nullIf(cgst, undecided),
        sgst: nullIf(sgst, undecided),
        igst: nullIf(igst, undecided),
        cess: nullIf(cess, undecided),
        vat: nullIf(vat, undecided),
        supply,
        pos_state: cb.place_of_supply || null,
        currency_code: currency || null,
        by_rate,
        heads,
        lines: items.map((item) => moneyLine_(item, asked))
      },
      rcm ? { rcm } : {},
      by_kind ? { by_kind } : {}, bridgeOfMoney_(cb.bridge)
    );
  }
  /** v1.74.0: the bridge the invoice carries, read out as data — each applied offer's own amount, and the verdict; {} when the invoice has none */
  function bridgeOfMoney_(bridge) {
    if (!bridge || !Array.isArray(bridge.steps)) return {};
    const offers = bridge.steps.filter((row) => row.name === 'offer').map((row) => ({ offer_id: row.offer_id, label: row.label, scope: row.scope, amount: row.amount }));
    return { offers, bridge };
  }

  const EXPORTS = { determine, supplyType, systemProvider, r2, splitLineTax, lineHeads, placeOfSupply, moneyOf };

  /**
   * ⭐ CBTax.slab — the counter has always asked ONE global for both halves (CBTax.slab.resolve). It is the tax-slab engine
   * itself, found where the page put it, never a copy. Not enumerable, so the export list is exactly the server's.
   * ⚠️ Load tax-slab BEFORE tax on a page (engines.json "needs"); the counter's bundle does. On the server require
   * tax-slab directly — nothing there reads .slab.
   */
  Object.defineProperty(EXPORTS, 'slab', {
    enumerable: false,
    get: function () {
      return root.CBTaxSlab || (root.window && root.window.CBTaxSlab) || undefined;
    }
  });

  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBTax. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBTax = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
