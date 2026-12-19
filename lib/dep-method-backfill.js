// @stage tested
// lib/dep-method-backfill.js — which depreciation method posted figures prove (REQ-DEPRECIATION-METHOD rule 13, amended 3 Dec 2026)
// OWNER     cb-accounting
// OWNS      methodsReproducing · backfillPlan: the method of an asset that already has depreciation posted, READ FROM ITS FIGURES (dep_log carries no method)
// FLOW      an asset row with its dep_log lines + the shop's pack and entity basis ──▶ each pack method worked by the ENGINE from the asset's own opening ──▶ the ONE method that reproduces every posted year to the cent, else null and the asset is listed
// CARD      14-accounting/month-and-year-end
// RISK      money
// CALLED BY scripts/dep-method-backfill.cjs (writes the SQL file the owner runs); tests/dep-method-backfill.test.cjs. Never run against production by code: production SQL is the owner's.
'use strict';
/**
 * ⭐ NEVER A GUESS. A method is set only where exactly ONE of the methods the pack lists for the basis reproduces what was posted, year by year, to the cent. Where none does, or more than one does
 * (a tie: nothing left to write off, a one-year log whose methods agree), the answer is null with the reason and the asset is LISTED: it stays "not chosen" and a person chooses.
 * It never reads shop.depreciation_method and never the pack's old fallback (prime_cost, slm): both would invent a method for a lodged return (Div 40 stays UNVERIFIED).
 * The engine is the only calculator (posting.depreciationFor); this module hands it each year's own opening value and compares the figures it gives with the posted ones.
 */
const engines = require('./books-engines');

/** the days a posted line belongs to: ref depreciation:<fy> is the year end, depreciation:<fy>:<day> a month end; a supplement (:addN) or a redo (:rN) keeps its base's day */
function throughOf(ref, fy, range) {
  const parts = String(ref || '').split(':');
  return /^\d{4}-\d{2}-\d{2}$/.test(parts[2] || '') ? parts[2] : range.end;
}
/** the posted lines of an asset by fiscal year: [{ fy, minor, through }] oldest first (the log's lines of one year added; the latest day they reach) */
function yearsOf(log, pack) {
  const byYear = new Map();
  (log || []).forEach((line) => {
    const range = engines.packs().fyRange(line.fy, pack),
      through = range ? throughOf(line.ref, line.fy, range) : null,
      kept = byYear.get(line.fy) || { fy: line.fy, minor: 0, through: null, range };
    kept.minor += Number(line.minor);
    kept.through = kept.through && kept.through > through ? kept.through : through;
    byYear.set(line.fy, kept);
  });
  return Array.from(byYear.values()).sort((left, right) => (left.fy < right.fy ? -1 : 1));
}
/** does this method's figure, worked by the engine from the asset's own opening of each year, equal what was posted in EVERY year to the cent */
function reproducesEveryYear(asset, ctx, years, method) {
  const { packOn, entity, currency } = ctx,
    toRupees = (minor) => require('./books-cashflow').fromMinor(minor, currency);
  let before = 0;
  return years.every((year) => {
    const row = { id: asset.asset_id, class: asset.asset_class, cost: toRupees(asset.cost_minor), put_to_use: asset.put_to_use, method };
    if (asset.put_to_use < year.range.start) row.opening_wdv = toRupees(asset.cost_minor - before);
    const worked = engines.posting().depreciationFor({ pack: packOn(year.range.end), entity, fiscal_year: year.fy, date: year.through, through: year.through === year.range.end ? undefined : year.through, ref: 'BACKFILL', assets: [row] });
    const figure = worked.ok && worked.by_asset && worked.by_asset[0] ? require('./books-cashflow').toMinor(worked.by_asset[0].amount, currency) : null;
    before += year.minor;
    return figure === year.minor;
  });
}
/** the reasons an asset cannot be read at all (fail closed: a log nobody can read is never guessed) → the answer, or null when the figures can be tried */
function unanswerable(years, listed) {
  if (!years.length) return { method: null, why: 'nothing posted for it', matches: [] };
  if (years.some((year) => !year.range)) return { method: null, why: 'a posted line names a year the pack does not know', matches: [] };
  if (!listed.length) return { method: null, why: 'its country has no method to choose', matches: [] };
  return null;
}
/**
 * → { method: code | null, why, matches: [codes] } for one asset.
 * `asset` = { asset_id, asset_class, cost_minor, put_to_use, currency, dep_log: [{ ref, fy, minor }] }; `ctx` = { pack, entity (the entity basis code), currency, packOn? (day → the pack in force that day) }
 */
function methodsReproducing(asset, ctx) {
  const { pack, entity } = ctx,
    packOn = ctx.packOn || (() => pack), /* the pack version in force on a day (a shop pinned to an older pack is read under it) */
    currency = ctx.currency || asset.currency,
    listed = (((pack.entity_bases || {})[entity] || {}).methods) || [],
    years = yearsOf(asset.dep_log, pack);
  const early = unanswerable(years, listed);
  if (early) return early;
  const matches = listed.filter((method) => reproducesEveryYear(asset, { pack, packOn, entity, currency }, years, method));
  const read = Array.from(new Set(years.map((year) => packOn(year.range.end).version))).join(' · '); /* the pack version(s) each posted year was read under */
  if (matches.length === 1) return { method: matches[0], why: 'only ' + matches[0] + ' reproduces every posted year to the cent (pack ' + read + ')', matches };
  return { method: null, why: matches.length ? 'more than one method gives the posted figures (' + matches.join(', ') + ')' : 'no listed method reproduces the posted figures', matches };
}
/** the rows of the log: every asset with posted lines and no method → { set: [{ asset_id, from, to, source }], listed: [{ asset_id, why }] } */
function backfillPlan(assets, ctx) {
  const plan = { set: [], listed: [] };
  assets.filter((asset) => !asset.dep_method && (asset.dep_log || []).length).forEach((asset) => {
    const found = methodsReproducing(asset, ctx);
    if (found.method) plan.set.push({ asset_id: asset.asset_id, from: null, to: found.method, source: 'dep_log figures: ' + found.why });
    else plan.listed.push({ asset_id: asset.asset_id, why: found.why });
  });
  return plan;
}
module.exports = { methodsReproducing, backfillPlan };
