// lib/books-missed-years.js — "Post missed years": the years an asset was never depreciated for, charged by ONE explicit action (REQ-DEPRECIATION-METHOD rule 16, Athi 3 Dec 2026)
// OWNER     cb-accounting
// OWNS      preview · post: the missed years of ONE asset, oldest first, each its own entry with its own ref, dated in the first open period, diminishing value chained year by year
// FLOW      asset + its chosen method ──▶ the years after its last posted year up to last year ──▶ the ENGINE works each year from the opening value the year before left (preview, posts nothing) ──▶ the person presses post with that list ──▶ one entry per year (depreciation:<fy>:missed:<asset>) ──▶ the register's accumulated and log
// CARD      14-accounting/month-and-year-end
// RISK      money
// CALLED BY lib/books-period.js (previewMissedYears · postMissedYears) → routes/books.js (GET and POST /assets/:id/missed-years)
'use strict';
const engines = require('./books-engines');
const books = require('./books');
const Assets = require('./books-assets');
const store = require('./books-store');
const moneyOps = require('./books-money-ops'); /* the api's one minor-unit arithmetic: no figure is added here by hand */

const notFound = () => Object.assign(new Error('No such asset.'), { code: 'BOOKS_NOT_FOUND' });

/** the fiscal years from the asset's first one up to (not including) the shop's current one: [{ fy, range, posted_minor }] oldest first */
function yearsUntilNow(asset, log, shop, pack, deps) {
  const packs = engines.packs(),
    nowYear = packs.fiscalYearOf(deps.today(shop), pack),
    postedBy = new Map();
  log.forEach((line) => postedBy.set(line.fy, (postedBy.get(line.fy) || 0) + Number(line.minor)));
  const years = [];
  for (let fy = packs.fiscalYearOf(asset.put_to_use, pack); fy && fy < nowYear; ) {
    const range = packs.fyRange(fy, pack);
    years.push({ fy, range, posted_minor: postedBy.get(fy) || 0 });
    fy = packs.fiscalYearOf(engines.addDays(engines.ymd(range.end), 1), pack);
  }
  return years;
}
/** the years nobody depreciated this asset for: those AFTER its last posted year. A gap BETWEEN two posted years is refused (the later year was worked without it), said in words */
function gapYears(years, deps) {
  const lastPosted = years.map((year) => year.posted_minor > 0).lastIndexOf(true);
  if (years.slice(0, Math.max(lastPosted, 0)).some((year) => year.posted_minor === 0)) throw deps.refuse('A year between two years that were depreciated has none, so the later year was worked without it. Ask your accountant before anything is posted.', 'BOOKS_REFUSED');
  return years.slice(lastPosted + 1);
}
/** one missed year worked by the engine from the opening value the year before left; → the year's line, the running total of what the asset has depreciated */
function worked(asset, year, method, basis, accumulated, ctx) {
  const row = { id: asset.asset_id, class: asset.asset_class, cost: ctx.toRupees(asset.cost_minor), put_to_use: asset.put_to_use, method };
  const opening = moneyOps.diffMinor(asset.cost_minor, accumulated, asset.currency);
  if (asset.put_to_use < year.range.start) row.opening_wdv = ctx.toRupees(opening);
  const engine = engines.posting().depreciationFor({ pack: ctx.pack, entity: basis.basis, fiscal_year: year.fy, date: engines.ymd(year.range.end), ref: 'MISSED-' + year.fy, assets: [row] });
  if (!engine.ok) throw ctx.refuse(engine.why);
  const charge = engine.by_asset[0] ? ctx.toMinor(engine.by_asset[0].amount) : 0;
  return { fy: year.fy, opening_wdv_minor: opening, charge_minor: charge, closing_wdv_minor: moneyOps.diffMinor(opening, charge, asset.currency), basis_rule: engine.basis };
}
/** → { asset_id, name, class, method, currency, years: [{ fy, opening_wdv_minor, charge_minor, closing_wdv_minor }], total_minor, dated }: what posting would do, nothing posted */
async function plan(handle, entity, shop, assetId, deps) {
  const pack = books.packOf(shop),
    asset = await Assets.get(handle, entity, assetId);
  if (!asset) throw notFound();
  if (asset.disposed_on) throw deps.refuse('This asset was sold, so its missed years are for your accountant.', 'BOOKS_REFUSED');
  const chosen = await Assets.methods(handle, entity);
  if (chosen === null) throw Assets.methodsWaiting();
  const method = chosen.get(assetId);
  if (!method) throw deps.refuse('Choose how this asset is depreciated first: a missed year is charged by the method you choose.', 'BOOKS_REFUSED');
  const log = await Assets.depLog(handle, entity, assetId),
    basis = deps.basisFor(shop, pack),
    missed = gapYears(yearsUntilNow(asset, log, shop, pack, deps), deps),
    ctx = { pack, toRupees: deps.toRupees, toMinor: deps.toMinor, refuse: deps.refuse };
  /* what the asset had depreciated BEFORE the first missed year: its register total less the lines of the current year and later (an asset added with depreciation so far keeps that opening too) */
  const nowYear = engines.packs().fiscalYearOf(deps.today(shop), pack);
  let accumulated = moneyOps.diffMinor(asset.accumulated_minor, moneyOps.sumMinor(log.filter((line) => line.fy >= nowYear), asset.currency, (line) => line.minor), asset.currency);
  const years = missed.map((year) => {
    const line = worked(asset, year, method, basis, accumulated, ctx);
    accumulated = moneyOps.addMinor(accumulated, line.charge_minor, asset.currency);
    return line;
  });
  const where = await books.postingDateFor(handle, entity, deps.today(shop), pack, false, false, shop); /* the first open period: today's, or the first open month after a locked one */
  return { asset_id: assetId, name: asset.name, asset_class: asset.asset_class, method, currency: books.curOf(shop), years, total_minor: moneyOps.sumMinor(years, asset.currency, (line) => line.charge_minor), dated: where.date, basis_rule: (years[0] || {}).basis_rule || null };
}
const preview = (entity, shop, assetId, deps) => deps.withEntity(entity, async (handle) => {
  await Assets.need(handle, entity);
  return Object.assign({ ok: true }, await plan(handle, entity, shop, assetId, deps));
});
/** one entry for one missed year (its own ref), then the register: accumulated and the log, never the current year's count */
async function postYear(handle, entity, shop, offer, line, by, deps) {
  const ref = 'depreciation:' + line.fy + ':missed:' + offer.asset_id,
    earlier = (await store.entriesBySourceBase(handle, entity, ref)).find((entry) => !entry.reversed);
  if (earlier || line.charge_minor <= 0) return { fy: line.fy, skipped: earlier ? 'already posted' : 'nothing to charge' };
  const event = { type: 'depreciation', ref: 'DEP-' + line.fy + '-missed', date: offer.dated, currency: offer.currency, basis: line.basis_rule, by_class: [{ class: offer.asset_class, amount: deps.toRupees(line.charge_minor) }],
    narration: 'Depreciation ' + line.fy + ' caught up for ' + offer.name + ' (a missed year, ' + offer.method + ')', source_ref: ref };
  const posted = await deps.postOwn(handle, entity, event, by, true, true);
  if (!posted.ok || posted.duplicate) return { fy: line.fy, skipped: 'already posted' };
  await Assets.addMissedDepreciation(handle, entity, offer.asset_id, line.charge_minor, line.fy, ref);
  return { fy: line.fy, charge_minor: line.charge_minor, entry_no: posted.entry_no };
}
/** POST: the person sends back the years the preview showed (`years`, oldest first); a list that is not exactly what is missed now posts nothing */
const post = (entity, shop, assetId, body, by, deps) => deps.withEntity(entity, async (handle) => {
  await Assets.need(handle, entity);
  const offer = await plan(handle, entity, shop, assetId, deps),
    asked = Array.isArray(body && body.years) ? body.years.map(String) : [];
  if (!offer.years.length) return { ok: true, nothing_to_post: true, why: 'No year is missing for this asset.', years: [] };
  if (asked.join() !== offer.years.map((line) => line.fy).join()) throw deps.refuse('The missed years are ' + offer.years.map((line) => line.fy).join(', ') + '. Look at them and post again with exactly those years.', 'BOOKS_REFUSED');
  const done = [];
  for (const line of offer.years) done.push(await postYear(handle, entity, shop, offer, line, by, deps));
  return { ok: true, asset_id: assetId, method: offer.method, dated: offer.dated, years: done };
});
module.exports = { preview, post };
