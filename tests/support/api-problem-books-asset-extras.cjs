/**
 * tests/support/api-problem-books-asset-extras.cjs — the own-id answers of the three asset routes of REQ-DEPRECIATION-METHOD for the books problem sweep (split out so the sweep's file does not grow).
 * Each scenario replaces the period function the route calls, so the sweep records the route's own 200 (the output allow-list and the foreign-id check read it).
 * CALLED BY tests/api-problem-books.test.cjs (EXTRAS).
 */
'use strict';
module.exports = (X, PARTY, DAY) => [
  X('asset-method-kept', 'POST /api/books/assets/:id/method', 200, { body: { method: 'prime_cost' }, patch: { period: { setAssetMethod: async () => ({ ok: true, asset_id: PARTY, method: 'prime_cost' }) } } }),
  X('asset-missed-years-previewed', 'GET /api/books/assets/:id/missed-years', 200, { patch: { period: { previewMissedYears: async () => ({ ok: true, asset_id: PARTY, name: 'Press', asset_class: 'plant', method: null, currency: 'INR', years: [], total_minor: 0, dated: DAY, basis_rule: null }) } } }),
  X('asset-missed-years-posted', 'POST /api/books/assets/:id/missed-years', 200, { body: { years: [] }, patch: { period: { postMissedYears: async () => ({ ok: true, nothing_to_post: true, why: 'No year is missing for this asset.', years: [] }) } } })
];
