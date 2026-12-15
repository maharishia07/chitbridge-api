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
