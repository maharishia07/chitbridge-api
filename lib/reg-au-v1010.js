/* ADOPTED from chitbridge-engines v1.150.0-au1215test · reg-au-v1010 · sha256 d6a261087626f0d8632748dfa9fbd666bd9ea59793f708f8876a8c4e9a9db0b2 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1010.js — Australia's pack 1.0.10 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.10 adds to 1.0.9 (the 15 Dec 2026 release), each a list of DATED ROWS: returns.overpay (what a payment above the amount owed does: refuse | credit | allow) and returns.closeInOrder (the tax close takes earlier open periods first, each with its own figure)
 * CALLED BY reg-au.js (overlay → the 1.0.9 pack); the api reads both through its one reader of the pack's returns (never a country name). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds the 1.0.9 pack exactly as written ──▶ overlay(PACK_1_0_9) ──▶ returns.overpay 'refuse' · returns.closeInOrder true; 1.0.0 to 1.0.9 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.10 (15 Dec 2026; Athi's yes in PM/ATHI-DECISIONS.md 15 Dec). Flags only: no figure here moves. 'credit' is a legal value of returns.overpay that no pack uses yet (it waits for a home for the credit with the tax office).
  /** the legal values of returns.overpay: refuse (a payment above what the period owes is refused in words) · credit (kept as a credit with the tax office; no pack uses it yet) · allow (only a payment above everything the ledger holds is refused: a slip of the finger). A host reads the key itself; a pack that says nothing reads allow. */
  var OVERPAY = Object.freeze(['refuse', 'credit', 'allow']);
  /**
   * the two members as DATED ROWS (Athi 14 Dec 2026: a new limit or level is a row with from/to, a value, a level and its source, read through ONE reader in the host). from/to null = the whole time (an open start and end);
   * level: overpay 'refuse' = the payment is refused; closeInOrder 'override' = the person confirms the list, then the periods close. Product policy, no statute: the source says so.
   */
  var SOURCE = 'product policy, Athi 15 Dec 2026 (PM/ATHI-DECISIONS.md); no statute behind it';
  var OVERPAY_ROWS = Object.freeze([Object.freeze({ key: 'returns.overpay', from: null, to: null, value: 'refuse', level: 'refuse', source: SOURCE, verified_on: null })]);
  var CLOSE_ROWS = Object.freeze([Object.freeze({ key: 'returns.closeInOrder', from: null, to: null, value: true, level: 'override', source: SOURCE, verified_on: null })]);
  /**
   * the cash reader that keeps the ledger code (BAS-G1-LINES-1), as NEW members beside the frozen 1.0.6 ones (a released version never changes): the same read/merge, with the credit documents' posted lines taken
   * back WITH their ledger code, and an optional only_code that keeps one ledger's rows (the return's split by account asks for one ledger at a time).
   */
  function withCodeBasis(basis) {
    var plain = function (doc) { return Object.assign({}, doc, { posted: [] }); };
    var taken = function (documents) {
      var rows = [];
      (documents || []).forEach(function (doc) { (doc.posted || []).forEach(function (line) { var row = { role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }; if (line.code != null) row.code = String(line.code); rows.push(row); }); });
      return rows;
    };
    var only = function (rows, code) { return code == null ? rows : rows.filter(function (row) { return String(row.code) === String(code); }); };
    return Object.assign({}, basis, {
      merge: function (movements, documents, result, onlyCode) {
        var rows = basis.merge(movements, (documents || []).map(plain), result);
        return only(result && result.mode === 'cash' ? rows.concat(taken(documents)) : rows, onlyCode);
      },
      read: function (movements, given) {
        if (!given || !Array.isArray(given.documents)) return basis.read(movements, given);
        var out = basis.read(movements, Object.assign({}, given, { documents: given.documents.map(plain) }));
        if (out.ok) out.rows = only(out.answer.tax_basis === 'cash' ? out.rows.concat(taken(given.documents)) : out.rows, given.only_code);
        return out;
      }
    });
  }
  /** overlay(pack109) → { returns }: returns.overpay and returns.closeInOrder added as dated rows, and returns.basis reading the ledger code; nothing else changes */
  function overlay(pack109) {
    return { returns: Object.freeze(Object.assign({}, pack109.returns, { overpay: OVERPAY_ROWS, closeInOrder: CLOSE_ROWS, basis: withCodeBasis(pack109.returns.basis) })) };
  }
  var EXPORTS = { overlay: overlay, OVERPAY: OVERPAY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1010 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1010 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
