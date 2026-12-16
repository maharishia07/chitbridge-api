/* ADOPTED from chitbridge-engines v1.153.0 · reg-au-v1012 · sha256 07c8260840f56645b04933d1a89b3e52c861f2b777ba891e2effd3c3eeaad219 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1012.js — Australia's pack 1.0.12 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.12 adds to 1.0.11 (16 Dec 2026, MOVEIN-GBOX-1): returns.movedin_purchases (a dated row: from which period the BAS reads the purchases a practice MOVED IN, by the GST line each carries) and the two row roles it names, `purchases_other` (G11) and `ppe_other` (G10), read by bas()
 * CALLED BY reg-au.js (overlay → the 1.0.11 pack); the api reads the row through tax-packs.rowAsOf and tags the moved-in rows with the roles the row names (never a country name in the api)
 * FLOW      reg-au.js builds the 1.0.11 pack exactly as written ──▶ overlay(PACK_1_0_11) ──▶ returns.movedin_purchases · returns.bas reads the two new roles beside its own; 1.0.0 to 1.0.11 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.12 (16 Dec 2026; Athi's yes in PM/ATHI-DECISIONS.md 16 Dec, item 1). A read of ledgers an imported book left without a role; bas() arithmetic is 1.0.11's, unchanged.
  /** the two row roles: G11 non-capital purchases on an imported expense ledger · G10 capital purchases on an imported fixed-asset ledger (no cost role of its own) */
  var PURCHASES_OTHER = 'purchases_other',
    PPE_OTHER = 'ppe_other';
  /** the role bas() 1.0.11 already counts for each: the new role is read exactly as that one (the sums and the box lists stay one definition) */
  var READ_AS = Object.freeze({ purchases_other: 'purchases', ppe_other: 'ppe_plant' });
  var SOURCE = 'MOVEIN-GBOX-1 (PM/MOVEIN-GBOX-1.md), Athi 16 Dec 2026 (PM/ATHI-DECISIONS.md, item 1): an imported ledger carries no role, so G10 / G11 read none of it; read by the GST input line of the same entry. Whether G11 counts GST-free and input-taxed purchases is ACC-351, unchanged. ATO label wording not re-fetched (ato.gov.au answered HTTP 403). The start date 2025-07-01 is a product choice (the first full year of the first moved-in books), not statute: a period before it reads G10 / G11 as before.';
  /**
   * returns.movedin_purchases: DATED ROWS read by tax-packs.rowAsOf on a period's first day. value 'gst_line' = a moved-in expense line counts at G11 (an asset line in the group `capital_group` at G10) only in an
   * entry that also carries a line on the GST input role. Wages, super, depreciation, interest and bank fees carry none. A period before `from`, or a pack without the row, is read as before.
   */
  var MOVEDIN_ROWS = Object.freeze([
    Object.freeze({
      key: 'returns.movedin_purchases',
      from: '2025-07-01',
      to: null,
      value: 'gst_line',
      level: 'read',
      roles: Object.freeze({ expense: PURCHASES_OTHER, capital: PPE_OTHER }),
      capital_group: 'non_current_assets',
      status: 'unconfirmed',
      source: SOURCE,
      verified_on: null
    })
  ]);
  /** bas(), with the two new row roles read as the roles it counts, and named in the label's `roles` list (the drill-down opens the rows by that list) */
  function withMovedInRoles(bas) {
    return function (options, rows) {
      var mapped = (rows || []).map(function (row) { return row && Object.prototype.hasOwnProperty.call(READ_AS, row.role) ? Object.assign({}, row, { role: READ_AS[row.role] }) : row; });
      var out = bas(options, mapped);
      if (out.labels.G11) out.labels.G11.roles = out.labels.G11.roles.concat([PURCHASES_OTHER]);
      if (out.labels.G10) out.labels.G10.roles = out.labels.G10.roles.concat([PPE_OTHER]);
      return out;
    };
  }
  /** overlay(pack1011) → { returns }: returns.movedin_purchases added and returns.bas reading the two new roles; nothing else changes */
  function overlay(pack1011) {
    return { returns: Object.freeze(Object.assign({}, pack1011.returns, { movedin_purchases: MOVEDIN_ROWS, bas: withMovedInRoles(pack1011.returns.bas) })) };
  }
  var EXPORTS = { overlay: overlay, PURCHASES_OTHER: PURCHASES_OTHER, PPE_OTHER: PPE_OTHER, MOVEDIN_ROWS: MOVEDIN_ROWS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1012 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1012 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
