// lib/books-dep-parts.js — the depreciation pieces split out of books-period.js (the method a person chose, the plan's small steps, a run's ref)
// OWNER     cb-accounting
// OWNS      setAssetMethod · methodAsked · methodsToChoose · chosenAtCreate · newAssetAnswer · heldAssets · askEngine · planRowOf · methodWords · runTurn · supplementRef · runReport · duplicateOf · nothingDueWords
// FLOW      books-period hands each function the readers it needs (deps) ──▶ the engine works every figure; nothing here adds or rounds money ──▶ the plan, the run's answer, the method kept by Assets.setMethod
// CARD      14-accounting/month-and-year-end
// RISK      money
// CALLED BY lib/books-period.js (delegates under the same names) → routes/books.js, lib/books.js (year close)
'use strict';
const engines = require('./books-engines');
const Assets = require('./books-assets');
const store = require('./books-store');
const books = require('./books');
const moneyOps = require('./books-money-ops');

/** the register's assets the plan covers: in use by `through`, and not sold before the year (a pack that counts DAYS held — its entity base says prorata: 'days' — stops at the sale day: the balancing entry of the sale is the disposal's, backlog P1) */
function heldAssets(register, pack, basisCode, when) {
  const { range, through } = when,
    byDays = ((pack.entity_bases || {})[basisCode] || {}).prorata === 'days';
  return register.filter((item) => item.put_to_use <= through && (!item.disposed_on || (byDays ? item.disposed_on > through : item.disposed_on >= range.start)));
}
/** the engine's year to `through` for the held assets, each with the method a person chose for it; RECOMMEND ONLY (REQ rule 10): `partial` charges the assets with a method and names the others in needs_method with their comparison — nothing is posted for them */
function askEngine(when, basisCode, pack, held, chosenBy, engineAsset) {
  const { fiscalYear, range, through } = when;
  return engines.posting().depreciationFor({
    entity: basisCode,
    partial: true,
    fiscal_year: fiscalYear,
    date: through,
    through: through === range.end ? undefined : through,
    ref: 'DEP-' + fiscalYear + (through === range.end ? '' : '-' + through),
    assets: held.map((item) => engineAsset(item, range, fiscalYear, chosenBy && chosenBy.get(item.asset_id))),
    pack
  });
}
/** one asset's line of the plan: what the engine says it has depreciated to the day, what the register already holds, what is due, and its method words */
function planRowOf(item, worked) {
  const { rateOf, ytdOf, needs, optionsOf, fiscalYear, chargedIn } = worked,
    yearToDate = ytdOf.get(String(item.asset_id)) || 0,
    posted = chargedIn(item, fiscalYear),
    dueNow = Math.max(0, yearToDate - posted);
  return {
    asset_id: item.asset_id,
    name: item.name,
    asset_class: item.asset_class,
    put_to_use: item.put_to_use,
    cost_minor: item.cost_minor,
    rate_pct: rateOf.has(item.asset_class) ? rateOf.get(item.asset_class) : null,
    ytd_minor: yearToDate,
    posted_minor: posted,
    ...methodWords(item.asset_id, needs, optionsOf),
    due_minor: dueNow,
    wdv_after_minor: moneyOps.diffMinor(moneyOps.diffMinor(item.cost_minor, item.accumulated_minor, worked.currency), dueNow, worked.currency)
  };
}
/** one asset's method, whether a person still has to choose it, and the engine's side-by-side when so (relayed from the engine's recommendation; nothing here picks one) */
function methodWords(assetId, needs, optionsOf) {
  const options = optionsOf.get(String(assetId)) || null,
    waits = needs.has(String(assetId));
  return { method: (options && options.chosen) || null, needs_method: waits, compare: waits ? options : null };
}
/** the method a person asked for, exactly a code the shop's pack lists for its entity basis; a plain question otherwise (a basis with one way to depreciate has nothing to choose) */
function methodAsked(shop, body, deps) {
  const pack = books.packOf(shop),
    method = body && typeof body.method === 'string' ? body.method : '',
    listed = ((pack.entity_bases || {})[deps.basisFor(shop, pack).basis] || {}).methods || [];
  if (!listed.length) throw deps.refuse('Your country has one way to depreciate, so there is no method to choose.', 'BOOKS_REFUSED');
  if (!listed.includes(method)) throw deps.askRefusal('Which method? One of ' + deps.modeList(listed) + '.');
  return method;
}
/**
 * POST /assets/:id/method { method } — a person chooses (or changes) the depreciation method of ONE asset (REQ-DEPRECIATION-METHOD rules 4, 13): a code the shop's pack lists for its entity basis, exactly.
 * ⭐ Refused once anything is posted for the asset (Athi 2 Dec (c)): the one writer, Assets.setMethod, decides atomically. A reversal that removes the asset's depreciation lines opens the choice again.
 */
async function setAssetMethod(entity, shop, id, body, deps) {
  return deps.withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    if (!(await Assets.get(handle, entity, id))) throw Object.assign(new Error('No such asset.'), { code: 'BOOKS_NOT_FOUND' }); /* an asset that is not this shop's answers 404 before anything else is asked */
    const method = methodAsked(shop, body, deps);
    const done = await Assets.setMethod(handle, entity, id, method);
    if (done.missing) throw Object.assign(new Error('No such asset.'), { code: 'BOOKS_NOT_FOUND' });
    if (done.posted) throw deps.refuse('This asset has depreciation posted, so its method cannot be changed. Reverse its depreciation first if the method was wrong, then choose again.', 'DEP_METHOD_POSTED');
    return { ok: true, asset_id: id, method };
  });
}
/** the assets the year still waits on a choice for, named for the year close (nothing is posted for them) → [{ asset_id, name }] */
async function methodsToChoose(handle, entity, shop, fiscalYear, range, deps) {
  if (!(await Assets.exists(handle, entity))) return []; /* no register yet: nothing waits on a method (as depreciationOwed) */
  try {
    const plan = await deps.depreciationPlan(handle, entity, shop, { fiscalYear, range, through: range.end });
    return plan.rows.filter((item) => item.needs_method).map((item) => ({ asset_id: item.asset_id, name: item.name }));
  } catch (err) {
    if (!err.refused) throw err;
    return [];
  }
}
/** the method a person named when adding an asset (a code the pack lists, checked BEFORE anything posts), or null when none was named */
const chosenAtCreate = (shop, body, deps) => (body.method == null ? null : methodAsked(shop, body, deps));
/** the register row a new asset answers with: its written-down value, and the method a person named for it kept by the one writer (Assets.setMethod) */
async function newAssetAnswer(handle, entity, row, method, currency) {
  if (!row) return row;
  if (method) await Assets.setMethod(handle, entity, row.asset_id, method);
  return Object.assign({}, row, { wdv_minor: moneyOps.diffMinor(row.cost_minor, row.accumulated_minor, currency) }, method ? { method } : {});
}
/** why a run posted nothing: every asset is charged to the day, or the register holds none for the year */
const nothingDueWords = (plan, through, fiscalYear) => (plan.rows.length ? 'Nothing more to depreciate to ' + through + '.' : 'There are no assets in the register for ' + fiscalYear + '.');
/** the answer to a run asked again with nothing due: the entry it already made */
const duplicateOf = (seen) => ({ ok: true, duplicate: true, entry_id: seen.entry_id, entry_no: seen.entry_no, posting_date: engines.ymd(seen.posting_date) });
/** the answer keeps the shape the run has always had (class · rate · amount; asset · class · amount, in major units) and adds the day it was worked to, the assets still to choose and the comparison */
function runReport(plan, through, currency, same, toRupees) {
  return Object.assign(
    {
      through,
      needs_method: plan.needs_method,
      recommendation: plan.recommendation,
      basis_rule: plan.basis_rule,
      by_class: plan.by_class.map((item) => ({ class: item.class, rate: item.rate_pct, amount: toRupees(item.due_minor, currency) })),
      by_asset: plan.rows.map((item) => ({ id: item.asset_id, class: item.asset_class, amount: toRupees(item.due_minor, currency) }))
    },
    same
  );
}
/** the ref of a later run of a day or year that already has its entry: base:add1, base:add2 … (not ':r…', which entriesBySourceBase reads as a redo); a REVERSED supplement is redone through redoRef */
async function supplementRef(handle, entity, baseRef, deps) {
  for (let count = 1; ; count += 1) {
    const ref = baseRef + ':add' + count,
      earlier = await store.entriesBySourceBase(handle, entity, ref);
    if (!earlier.find((entry) => !entry.reversed)) return deps.redoRef(ref, earlier);
  }
}
/** where a run stands: nothing due on a day or year that already has its entry → { duplicate: the entry it made }; else the plan to post and the ref to post it under (a redo of a reversed run, or a supplement base:addN; source_ref is unique) */
async function runTurn(handle, entity, shop, when, earlier, deps) {
  const { baseRef, mine, seen, body } = earlier,
    again = seen ? await deps.depreciationPlan(handle, entity, shop, when) : null;
  if (seen && !again.event) return { duplicate: duplicateOf(seen) };
  if (when.through > deps.today(shop)) throw deps.refuse(deps.notYetWords(body, when.fiscalYear, when.range, when.through)); /* a day that has not come: the year end waits for the year end */
  return { again, source_ref: seen ? await supplementRef(handle, entity, baseRef, deps) : deps.redoRef(baseRef, mine) };
}
module.exports = { setAssetMethod, methodAsked, methodsToChoose, chosenAtCreate, newAssetAnswer, heldAssets, askEngine, planRowOf, methodWords, runTurn, supplementRef, runReport, duplicateOf, nothingDueWords };
