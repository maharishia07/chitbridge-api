/* ADOPTED from chitbridge-engines v1.136.0 · reg-nz-movein · sha256 1e41fc8b3a6934edf79bfb79ac647ba09fac7a9da05a939e7ba9b05298c79600 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-nz-movein. Edited ONLY in chitbridge-engines/src/reg-nz-movein.js; every platform adopts a released version of it. */
/*
 * reg-nz-movein.js — New Zealand's Xero move-in map for the regulation pack: account types, system accounts and three GST tax codes
 * OWNER     cb-country
 * RISK      money
 * OWNS      where a Xero account type lands in the chart (a group key), which Xero system account is one of our role ledgers, and which Xero tax code is which GST supply kind. DATA and small readers (groupFor, roleFor, supplyKindFor, recognises); guesses nothing.
 * CALLED BY reg-nz.js (pack.moveIn from pack 1.0.2: read by country.moveInFor, country.fingerprint and the api's move-in gate).
 * FLOW      reg-nz.js requires this file ──▶ moveIn(supplyKinds) ──▶ pack.moveIn
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 * COUNTRY   NZ
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note New Zealand's Xero move-in map (W-57); same readers as reg-au-movein.js (tests/reg-nz-movein.test.js proves it over AU's whole table).
  /**
   * Sources (read 2026-12-05): Xero Developer "Accounting API Types and Codes", New Zealand tax types: INPUT2 15.00 "GST on Expenses" · OUTPUT2 15.00 "GST on Income" ·
   * ZERORATED 0.00 "Zero Rated" · NONE 0.00 "No GST" (system) · GSTONIMPORTS 0.00 "GST on Imports" (system); the Xero Accounting OpenAPI Account.Type and SystemAccount enums
   * (github.com/XeroAPI/Xero-OpenAPI); IRD "Zero-rated supplies" (ird.govt.nz/gst/charging-gst/zero-rated-supplies: GST charged at 0% where certain requirements are met).
   * MAPPED: the three whose meaning the table and IRD state. NOT MAPPED, UNVERIFIED meaning: NONE "No GST" (exempt or out of scope: the page does not say; a null would drop the row from the return)
   * and GSTONIMPORTS (a null would drop NZ's claim on imports). GSTONIMPORTS is `recognised`: ours, unmapped, so the file is HELD and never called another country's. No QBO or MYOB table was found: none built.
   * ⚠️ The NAMES "GST on Income" / "GST on Expenses" are also Australia's: a name alone cannot tell the country; the CODES (OUTPUT2 / INPUT2) can, and the shop's stated source country is the gate.
   *   groupFor(source, type)       → the group key, or null (a type with no home here: the row is SKIPPED and said)
   *   roleFor(source, systemName)  → the role ledger their system account IS, or null
   *   supplyKindFor(source, code)  → the supply-kind row, or undefined when the code is not one this table maps (the person picks)
   *   recognises(source, code)     → true for a code this country's own table names but does not map
   */
  const XERO_NZ = {
    accountTypes: {
      BANK: 'bank_accounts', CURRENT: 'current_assets', CURRLIAB: 'current_liabilities', DEPRECIATN: 'non_current_assets', DIRECTCOSTS: 'cost_of_sales',
      EQUITY: 'equity', EXPENSE: 'operating_expenses', FIXED: 'non_current_assets', INVENTORY: 'inventory', LIABILITY: 'current_liabilities',
      NONCURRENT: 'non_current_assets', OTHERINCOME: 'other_income', OVERHEADS: 'operating_expenses', PREPAYMENT: 'advances', REVENUE: 'sales',
      SALES: 'sales', TERMLIAB: 'non_current_liabilities'
    },
    /* Xero SystemAccount → the role ledger it IS; Xero keeps ONE net GST account, its balance lands on Output GST and the importer says so */
    systemAccounts: { DEBTORS: 'debtors', CREDITORS: 'creditors', GST: 'output_gst', RETAINEDEARNINGS: 'retained', ROUNDING: 'round_off', WAGEPAYABLES: 'wages_payable' },
    taxCodes: { INPUT2: 'taxable', OUTPUT2: 'taxable', 'GST ON EXPENSES': 'taxable', 'GST ON INCOME': 'taxable', ZERORATED: 'zero_rated', 'ZERO RATED': 'zero_rated' },
    recognised: ['GSTONIMPORTS', 'GST ON IMPORTS'],
    cite: 'developer.xero.com › Accounting API Types and Codes (New Zealand tax types; read 2026-12-05) · Xero OpenAPI Account.Type / SystemAccount enums · ird.govt.nz › Zero-rated supplies'
  };
  const MOVE_IN_SOURCES = { xero: XERO_NZ };
  const has_ = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
  /** "Accounts receivable (A/R)" · "ACCPAY" → letters and digits only, upper case, the bracketed part dropped */
  function typeKey_(text) {
    return String(text == null ? '' : text).replace(/\([^)]*\)/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  }
  /** the type's row in a table; the plural ("Other Current Assets") reads as the singular */
  function lookup_(table, key) {
    if (has_(table, key)) return table[key];
    const singular = key.replace(/IES$/, 'Y').replace(/S$/, '');
    return singular !== key && has_(table, singular) ? table[singular] : null;
  }
  function codeKey_(text) {
    return String(text == null ? '' : text).toUpperCase().replace(/\s+/g, ' ').trim();
  }
  function sourceOf_(source) {
    const key = String(source == null ? '' : source).trim().toLowerCase();
    return has_(MOVE_IN_SOURCES, key) ? MOVE_IN_SOURCES[key] : null;
  }
  function groupFor(source, type) {
    const table = sourceOf_(source);
    return table ? lookup_(table.accountTypes, typeKey_(type)) : null;
  }
  function roleFor(source, systemName) {
    const table = sourceOf_(source);
    return table ? lookup_(table.systemAccounts, typeKey_(systemName)) : null;
  }
  /** the code as the table spells it: exact, or with "-" read as a space; undefined when the table lacks it */
  function codeIn_(table, code) {
    const text = codeKey_(code), spaced = text.replace(/-/g, ' ');
    return has_(table, text) ? text : has_(table, spaced) ? spaced : undefined;
  }
  function supplyKindFor(source, code, supplyKinds) {
    const table = sourceOf_(source), found = table ? codeIn_(table.taxCodes, code) : undefined;
    return found === undefined ? undefined : supplyKinds[table.taxCodes[found]];
  }
  function recognises(source, code) {
    const table = sourceOf_(source);
    return !!table && table.recognised.indexOf(codeKey_(code)) >= 0;
  }
  /** the move-in map as the pack carries it (`moveIn`): the tables and readers, with the GST supply kinds (the pack's tax.supplyKinds) the tax codes resolve to */
  function moveIn(supplyKinds) {
    return {
      sources: Object.keys(MOVE_IN_SOURCES),
      xero: XERO_NZ,
      groupFor: groupFor,
      roleFor: roleFor,
      supplyKindFor: function (source, code) {
        return supplyKindFor(source, code, supplyKinds);
      },
      recognises: recognises,
      cite: XERO_NZ.cite
    };
  }

  var EXPORTS = { moveIn: moveIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegNZMoveIn (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegNZMoveIn = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
