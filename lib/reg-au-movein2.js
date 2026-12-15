/* ADOPTED from chitbridge-engines v1.151.0 · reg-au-movein2 · sha256 11948daafd5a3ef948c024535ea38aff87bc0a8643962db8319e6dac9004945b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-au-movein2. Edited ONLY in chitbridge-engines/src/reg-au-movein2.js; every platform adopts a released version of it. */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      Australia's move-in map as AU pack 1.0.11 carries it: the 1.0.10 map (src/reg-au-movein.js, frozen) plus the DISPLAY type names real Xero and QuickBooks exports write, and Xero DEPRECIATN read as an EXPENSE. DATA and three small readers; guesses nothing.
 * CALLED BY reg-au.js through reg-au-v1011.js (overlay → pack.moveIn: read by the api's move-in importer, lib/move-in); the frozen map is HANDED IN (a country-pack part needs nothing). reg-au-movein.js stays byte for byte what AU 1.0.0 to 1.0.10 were released with (pack-freeze hashes it as source).
 * FLOW      reg-au-v1011.overlay ──▶ moveIn(supplyKinds) ──▶ the old tables + ADDED types ──▶ groupFor / roleFor / supplyKindFor ──▶ pack.moveIn
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU move-in map v2 (15 Dec 2026): MOVEIN-DEPRECIATN-1 (P1) and MOVEIN-TYPE-NAMES-1 (P2) from the first real-book verify. Tax codes and system accounts are the frozen map's, unchanged.
  /**
   * ADDED types, each key written the way typeKey_ writes it (letters and digits, upper case, a "(...)" part dropped); a plural in a file also finds its singular key here.
   * XERO. Sources: the Xero Accounting OpenAPI Account.Type enum (BANK CURRENT CURRLIAB DEPRECIATN DIRECTCOSTS EQUITY EXPENSE FIXED INVENTORY LIABILITY NONCURRENT OTHERINCOME OVERHEADS PREPAYMENT REVENUE SALES TERMLIAB),
   * Account.Class (ASSET EQUITY EXPENSE LIABILITY REVENUE), the SDK-named payroll types WAGESEXPENSE SUPERANNUATIONEXPENSE SUPERANNUATIONLIABILITY PAYGLIABILITY, and the display names a chart export writes
   * (Xero's own words: Fixed Asset, Non-current Asset, Current Liability, Depreciation, Overhead …). developer.xero.com Types and Codes could not be rendered when this was written: the display spellings are confirmed by a real AU export (verify 15 Dec 2026).
   * ⚠️ DEPRECIATN / Depreciation is the depreciation EXPENSE (class EXPENSE); Xero's accumulated depreciation is a Fixed Asset account. The six system types (Bank Revaluations … Tracking) are NOT in a published type list: they follow the Report Code the export itself gives them (EXP.FOR*, LIA.CUR*) — a default the person can change.
   */
  var XERO_ADDED = {
    DEPRECIATN: 'operating_expenses',
    DEPRECIATION: 'operating_expenses',
    CURRENTASSET: 'current_assets',
    FIXEDASSET: 'non_current_assets',
    NONCURRENTASSET: 'non_current_assets',
    CURRENTLIABILITY: 'current_liabilities',
    NONCURRENTLIABILITY: 'non_current_liabilities',
    OVERHEAD: 'operating_expenses',
    WAGESEXPENSE: 'operating_expenses',
    SUPERANNUATIONEXPENSE: 'operating_expenses',
    SUPERANNUATIONLIABILITY: 'current_liabilities',
    PAYGLIABILITY: 'gst_and_statutory',
    BANKREVALUATIONS: 'operating_expenses',
    UNREALISEDCURRENCYGAINS: 'operating_expenses',
    REALISEDCURRENCYGAINS: 'operating_expenses',
    UNPAIDEXPENSECLAIMS: 'current_liabilities',
    HISTORICAL: 'current_liabilities',
    TRACKING: 'current_liabilities'
  };
  /** QUICKBOOKS ONLINE AU: the Account List report's display types as a real AU export writes them (a plural also finds the singular key). 'Assets' and 'Liabilities' alone are NOT mapped: current or not cannot be known. */
  var QBO_ADDED = {
    CASHANDCASHEQUIVALENTS: 'bank_accounts',
    CURRENTASSET: 'current_assets',
    NONCURRENTASSET: 'non_current_assets',
    CURRENTLIABILITY: 'current_liabilities',
    NONCURRENTLIABILITY: 'non_current_liabilities',
    OWNERSEQUITY: 'equity',
    COSTOFSALES: 'cost_of_sales'
  };
  /**
   * CHOICES (Athi 15 Dec 2026: 'make it a switch rather than changing the type completely, and it can be corrected, we never know'): for the types whose class is a DEFAULT and not a fact, the group the map answers
   * with (default; null = held and asked) and the other groups the person may flip it to, each in plain words. The importer shows them on the preview row and takes the person's pick; this table only lists them.
   * Same keys as the tables above (typeKey_). A type with no entry here has one answer.
   */
  var DEPRECIATION_CHOICE = { default: 'operating_expenses', options: [{ group: 'operating_expenses', label: 'expense' }, { group: 'non_current_assets', label: 'reduces fixed assets' }] };
  var ASSETS_CHOICE = { default: null, options: [{ group: 'current_assets', label: 'current asset' }, { group: 'non_current_assets', label: 'non-current asset' }] };
  var LIABILITIES_CHOICE = { default: null, options: [{ group: 'current_liabilities', label: 'current liability' }, { group: 'non_current_liabilities', label: 'non-current liability' }] };
  var CHOICES = {
    xero: {
      DEPRECIATN: DEPRECIATION_CHOICE,
      DEPRECIATION: DEPRECIATION_CHOICE,
      SUPERANNUATIONLIABILITY: { default: 'current_liabilities', options: [{ group: 'current_liabilities', label: 'current liability' }, { group: 'gst_and_statutory', label: 'statutory (tax office)' }] },
      ASSETS: ASSETS_CHOICE,
      LIABILITIES: LIABILITIES_CHOICE
    },
    qbo: { ASSETS: ASSETS_CHOICE, LIABILITIES: LIABILITIES_CHOICE }
  };
  function merged_(base, added) {
    return Object.assign({}, base, { accountTypes: Object.assign({}, base.accountTypes, added) });
  }
  var SOURCES = null; /* built once from the frozen map the pack hands in */
  /** "Non-current Asset" · "Accounts receivable (A/R)" · "Depreciation" → one key: letters and digits only, upper case, the bracketed part dropped (the same rule as reg-au-movein typeKey_) */
  function typeKey_(s) {
    return String(s == null ? '' : s).replace(/\([^)]*\)/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  }
  function lookup_(table, k) {
    if (Object.prototype.hasOwnProperty.call(table, k)) return table[k];
    var one = k.replace(/IES$/, 'Y').replace(/S$/, '');
    return one !== k && Object.prototype.hasOwnProperty.call(table, one) ? table[one] : null;
  }
  /** the plain top-level words 'Assets' and 'Liabilities' (current or not cannot be known): HELD and asked in 1.0.11, whatever the old plural fold would answer (Athi 15 Dec 2026) */
  var HELD = { ASSETS: true, LIABILITIES: true };
  function sourceOf_(source) {
    var k = String(source == null ? '' : source).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(SOURCES, k) ? SOURCES[k] : null;
  }
  /** a type → its group key, or null (no home here: the row is SKIPPED and said) */
  function groupFor(source, type) {
    var s = sourceOf_(source),
      k = typeKey_(type);
    return s && !HELD[k] ? lookup_(s.accountTypes, k) : null;
  }
  /** a type → { default, options: [{ group, label }] } when its class is a default the person may flip, else null */
  function choicesFor(source, type) {
    var key = String(source == null ? '' : source).trim().toLowerCase(),
      k = typeKey_(type);
    return Object.prototype.hasOwnProperty.call(CHOICES, key) && Object.prototype.hasOwnProperty.call(CHOICES[key], k) ? CHOICES[key][k] : null;
  }
  /** moveIn(base, supplyKinds): base = the frozen map (reg-au-movein moveIn(supplyKinds)) handed in by the pack; roleFor and the tax codes are its own, nothing is added to them */
  function moveIn(base, supplyKinds) {
    SOURCES = { xero: merged_(base.xero, XERO_ADDED), qbo: merged_(base.qbo, QBO_ADDED) };
    return {
      sources: base.sources,
      xero: SOURCES.xero,
      qbo: SOURCES.qbo,
      groupFor: groupFor,
      choicesFor: choicesFor,
      roleFor: base.roleFor,
      supplyKindFor: base.supplyKindFor,
      cite: base.cite + ' · v2 (AU 1.0.11): display type names from real exports, Xero DEPRECIATN = expense'
    };
  }
  var EXPORTS = { moveIn: moveIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUMoveIn2 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUMoveIn2 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
