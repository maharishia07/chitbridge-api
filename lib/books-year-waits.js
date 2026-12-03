// lib/books-year-waits.js — what a year close still waits on: the year not ended, the depreciation not run, the assets with no method chosen (split out of books.js yearState)
// OWNER     cb-accounting
// OWNS      yearWaits: the named refusals about the year's assets and the shop's day, in the order yearState shows them
// FLOW      handle + shop + year ──▶ depreciationOwed (books-assets) · methodsToChoose (books-period) · the shop's day ──▶ { front: refusals put before the rest, back: refusals put after }
// CARD      14-accounting/month-and-year-end
// RISK      money
// CALLED BY lib/books.js (yearState). Nothing is posted or computed here: each refusal names what the other modules already found.
'use strict';

const namesOf = (list) => list.slice(0, 3).map((item) => item.name).join(', ') + (list.length > 3 ? ', …' : '');
/**
 * the refusals about the year's assets and day → { front, back, shopDay }. `front` (newest first, as yearState unshifts them): the year still running, then the depreciation not run.
 * `back`: the assets with no method chosen (REQ-DEPRECIATION-METHOD: named, never a guess; nothing is posted for an asset without a method).
 */
async function yearWaits(handle, entity, setting, fiscalYear, range, deps) {
  const front = [],
    back = [],
    owed = await require('./books-assets').depreciationOwed(handle, entity, fiscalYear, range, deps.entryBySource, deps.markedRows); /* F3: the year's depreciation is run before the year closes */
  if (owed.length) front.push({ name: 'depreciation_not_run', why: 'Run depreciation for ' + fiscalYear + ' first — ' + owed.length + (owed.length === 1 ? ' asset has' : ' assets have') + ' not been depreciated for the year (' + namesOf(owed) + ').' });
  const unchosen = await require('./books-period').methodsToChoose(handle, entity, setting, fiscalYear, range);
  if (unchosen.length) back.push({ name: 'depreciation_method_not_chosen', why: 'Choose how to depreciate ' + namesOf(unchosen).replace(/, …$/, ' and more') + ': nothing is posted for an asset without a method.' });
  /* a year still running is not closed: the shop's day (the same reader the writer uses) must be past its last day */
  const shopDay = require('./books-hooks').dayOf(deps.now, setting),
    end = deps.isoDay(range.end);
  if (shopDay && shopDay <= end) front.unshift({ name: 'year_not_ended', why: fiscalYear + ' ends on ' + end + ' — close it once it has ended.' });
  return { front, back, shopDay };
}
module.exports = { yearWaits };
