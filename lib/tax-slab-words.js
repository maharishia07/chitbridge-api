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
