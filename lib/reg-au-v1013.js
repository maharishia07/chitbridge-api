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
