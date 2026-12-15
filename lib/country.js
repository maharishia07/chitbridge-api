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
