/* ADOPTED from chitbridge-engines v1.111.4 · posting-depreciation · sha256 1b749ad178d11a55d79d8171faaaed51589a469176eab0d3c986475008c8c19b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · posting-depreciation. Edited ONLY in chitbridge-engines/src/posting-depreciation.js; every platform adopts a released version of it. */
/*
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      depreciationFor: the year's depreciation per asset class and per asset, from the pack's depreciation law (asset classes, entity bases, compute); the checks on what is handed in, the grouping by class, the drift
 * CALLED BY posting.js (depreciationFor; it hands in the pack engines, its refusal, the minor-unit helpers and the asset-class lookup through use()). Moved out of posting.js byte for byte (v1.112.0) so the method rules can grow here without growing posting.js.
 * FLOW      { entity, method?, fiscal_year, date, assets, pack? } ──▶ basis ──▶ year ──▶ rows ──▶ classFigures_ ──▶ { ok, basis, by_class, by_asset, event }, or { ok: false, why }
 * CARD      14-accounting/README
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note pure; no clock, no storage. The law is the pack's.
  var host_ = null;
  /** posting.js hands in what this file borrows: { packsEngine, regulationEngine, refuse, toMinor, fromMinor, assetClass } */
  function use(host) {
    host_ = host;
  }
  function packsEngine_() {
    return host_.packsEngine();
  }
  function regulationEngine_() {
    return host_.regulationEngine();
  }
  function refuse_(reason) {
    return host_.refuse(reason);
  }
  function toMinor(amount, currency, what) {
    return host_.toMinor(amount, currency, what);
  }
  function fromMinor(minor, currency) {
    return host_.fromMinor(minor, currency);
  }
  function assetClass_(ctx, className) {
    return host_.assetClass(ctx, className);
  }

  /**
   * ⭐ depreciationFor({ entity, method?, fiscal_year, date, ref?, assets, pack? }) → { ok, basis, by_class, by_asset, event } — v1.14.0 (R2).
   *   assets: [{ id, class, cost?, put_to_use?, opening_wdv?, sold?: { proceeds } }] — an asset bought this year has cost and put_to_use;
   *   one brought forward has opening_wdv (and cost, for a straight-line entity).
   *   The LAW — which basis an entity follows, the rates and useful lives, the residual value, the half rate for a short year — is the pack's
   *   (`pack.depreciation`: assetClasses, entityBases, compute); this function keeps what is not law: the checks on what was handed in, the grouping by
   *   class, and the drift (any rounding or block adjustment sits on the class's first asset). The class `amount` is what posts. by_asset is each asset's own figure.
   *   `through` (optional, a day inside the year) = the YEAR-TO-DATE charge: the full-year figure (the pack's own rule, its half-rate for a late addition
   *   included) × the days run to `through` ÷ the days held this year (the pack rounds the year's figure, this rounds the share; a part-year figure may differ from the exact by a minor unit and the year-end run posts the rest). One calculation: preview, monthly accrual and the year end all come here.
   *   Refuses an unknown entity (never a default rate), an entity that needs a method and has none, an asset without class / cost or opening_wdv, a
   *   put_to_use outside the year (and after `date`).
   */
  function depreciationFor(options) {
    var x = options || {},
      packs = packsEngine_(),
      regulation = regulationEngine_(),
      pack = x.pack || (regulation ? regulation.resolve(x) : null);
    try {
      if (!packs || !pack) throw refuse_('Depreciation needs the accounts-packs engine.');
      var basis = depreciationBasis_(x, pack),
        depreciation = basis.depreciation,
        base = basis.base;
      var year = depreciationYear_(x, packs, pack, base),
        currency = pack.currency,
        majorOf = function (minor) {
          return fromMinor(minor, currency);
        };
      var rows = x.assets.map(function (item, index) {
        return depreciationRow_(item, index, { x: x, packs: packs, pack: pack, currency: currency, year: year });
      });
      var figures = classFigures_(groupByClass_(rows), depreciation, base, x.method, year.days, majorOf),
        clsOut = figures.clsOut;
      return {
        ok: true,
        basis: base.basis,
        by_class: clsOut.map(function (item) {
          return { class: item.class, rate: item.rate, amount: item.amount };
        }),
        by_asset: figures.assetOut,
        event: depreciationEvent_(x, base, currency, clsOut)
      };
    } catch (err) {
      if (err && err.refused) return { ok: false, why: err.message };
      throw err;
    }
  }
  /** the depreciation event the classes with an amount post (null when none has one) */
  function depreciationEvent_(x, base, currency, clsOut) {
    var posting = clsOut
      .filter(function (item) {
        return item.minor > 0;
      })
      .map(function (item) {
        return { class: item.class, amount: item.amount };
      });
    return posting.length ? { type: 'depreciation', ref: x.ref || null, date: x.date, currency: currency, basis: base.basis, by_class: posting } : null;
  }
  /** the pack's depreciation rules and the basis its entity type follows: { depreciation, base }, or a refusal naming what the pack lacks */
  function depreciationBasis_(x, pack) {
    var depreciation = pack.depreciation;
    if (!depreciation || typeof depreciation.compute !== 'function') throw refuse_('The regulation pack has no depreciation rules.');
    var bases = depreciation.entityBases || {},
      base = Object.prototype.hasOwnProperty.call(bases, x.entity) ? bases[x.entity] : null;
    if (!base)
      throw refuse_(
        'Depreciation needs the entity type the pack knows — ' +
          Object.keys(bases).join(', ') +
          ' — got "' +
          String(x.entity).slice(0, 40) +
          '"; never a default rate.'
      );
    return { depreciation: depreciation, base: base };
  }
  /** the fiscal year being depreciated, as day numbers { start, end, days }; the date, the method and the asset list are checked on the way */
  function depreciationYear_(x, packs, pack, base) {
    var yearRange = packs.fyRange(x.fiscal_year, pack);
    if (!yearRange) throw refuse_('Depreciation needs the fiscal year (e.g. 2026-27).');
    if (packs.dayOf(x.date) === null) throw refuse_('Depreciation needs its date as YYYY-MM-DD.');
    if (base.methods && base.methods.indexOf(x.method) < 0)
      throw refuse_('A ' + x.entity + "'s depreciation needs its method — " + base.methods.join(' or ') + '.');
    if (!Array.isArray(x.assets) || !x.assets.length) throw refuse_('Depreciation needs the assets.');
    var yearStart = packs.dayOf(yearRange.start),
      yearEnd = packs.dayOf(yearRange.end);
    return { start: yearStart, end: yearEnd, days: yearEnd - yearStart + 1 };
  }
  /** an optional amount in minor units: null when it was not handed in */
  function optionalMinor_(value, currency) {
    return value != null && value !== '' ? toMinor(value, currency) : null;
  }
  /** one asset as a row for the pack's compute(): its class, cost or opening written-down value, the days it is in use this year, what it sold for */
  function depreciationRow_(item, index, setup) {
    var currency = setup.currency;
    var assetLabel = 'asset ' + (item && item.id != null ? item.id : index + 1),
      assetClass = assetClass_({ pack: setup.pack }, item && item.class);
    var cost = optionalMinor_(item.cost, currency),
      writtenDown = optionalMinor_(item.opening_wdv, currency);
    if (cost === null && writtenDown === null) throw refuse_(assetLabel + ' needs its cost or its opening_wdv.');
    var days = daysInUse_(item, assetLabel, writtenDown, setup);
    var added = writtenDown === null; /* bought this year: cost counts, pro rata or at a part rate (the pack says) */
    return {
      id: item.id != null ? item.id : index + 1,
      c: assetClass,
      cost: cost,
      wdv: writtenDown,
      days: days,
      elapsed: daysElapsed_(item, days, setup),
      added: added,
      proceeds: item.sold ? toMinor(item.sold.proceeds, currency) : 0
    };
  }
  /** the days an asset is in use in the year: the whole year, or from the day it was put to use (refused when that is not a day inside the year or after the date) */
  function daysInUse_(item, assetLabel, writtenDown, setup) {
    var packs = setup.packs,
      year = setup.year,
      putToUse = null,
      days = year.days;
    if (item.put_to_use != null && item.put_to_use !== '') {
      putToUse = packs.dayOf(item.put_to_use);
      if (putToUse === null) throw refuse_(assetLabel + ': put_to_use is not a YYYY-MM-DD day.');
      if (putToUse > packs.dayOf(setup.x.date)) throw refuse_(assetLabel + ' is put to use after the depreciation date.');
      if (putToUse > year.end) throw refuse_(assetLabel + ' is put to use after the year ends.');
      if (putToUse < year.start && writtenDown === null) throw refuse_(assetLabel + ' was put to use before the year — give its opening_wdv.');
      if (putToUse >= year.start) days = year.end - putToUse + 1;
    } else if (writtenDown === null) throw refuse_(assetLabel + ' needs its put_to_use.');
    return days;
  }
  /** `through` (a day inside the year): the days of the asset's year-share that have run by then, 0..days; with no `through` the whole `days` (the year end) */
  function daysElapsed_(item, days, setup) {
    var through = setup.x.through;
    if (through == null || through === '') return days;
    var last = setup.packs.dayOf(through);
    if (last === null) throw refuse_('through must be a YYYY-MM-DD day.');
    if (last < setup.year.start || last > setup.year.end) throw refuse_('through must fall inside the fiscal year ' + setup.x.fiscal_year + '.');
    var from = setup.year.end - days + 1; /* the first day counted: the year start, or the day put to use */
    return Math.max(0, Math.min(days, last - from + 1));
  }
  /** the rows grouped by asset class: { order: the class names as first met, byClass: name → rows } */
  function groupByClass_(rows) {
    var order = [],
      byClass = {};
    rows.forEach(function (item) {
      if (!byClass[item.c.class]) {
        byClass[item.c.class] = [];
        order.push(item.c.class);
      }
      byClass[item.c.class].push(item);
    });
    return { order: order, byClass: byClass };
  }
  /** the pack's depreciation per class and per asset; any rounding or block adjustment (the drift) sits on the class's first asset: { clsOut, assetOut } */
  function classFigures_(grouped, depreciation, base, method, daysInYear, majorOf) {
    var clsOut = [],
      assetOut = [];
    grouped.order.forEach(function (name) {
      var list = grouped.byClass[name],
        res = depreciation.compute(list, base, { method: method, diy: daysInYear }),
        total = res.total,
        rate = res.rate,
        perAsset = res.per;
      var drift =
        total -
        perAsset.reduce(function (sum, item) {
          return sum + item;
        }, 0);
      perAsset[0] += drift;
      /* a part-year figure (preview / monthly accrual): the year's amount of each asset, by the days run so far ÷ the days it is held this year — rounded once */
      if (list.some(function (item) { return item.elapsed !== item.days; })) {
        perAsset = perAsset.map(function (amount, index) {
          return Math.round((amount * list[index].elapsed) / list[index].days);
        });
        total = perAsset.reduce(function (sum, item) {
          return sum + item;
        }, 0);
      }
      list.forEach(function (item, index) {
        assetOut.push({ id: item.id, class: name, amount: majorOf(perAsset[index]) });
      });
      clsOut.push({ class: name, rate: rate, amount: majorOf(total), minor: total });
    });
    return { clsOut: clsOut, assetOut: assetOut };
  }

  var EXPORTS = { depreciationFor: depreciationFor, use: use };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBPostingDepreciation (loaded before posting.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBPostingDepreciation = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
