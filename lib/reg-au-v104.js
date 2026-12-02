/* ADOPTED from chitbridge-engines v1.115.0 · reg-au-v104 · sha256 53f79c7a3f0e5daf1d980b6432dd0ddb29f3c1222823330d439f41a9ab908826 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v104.js — Australia's pack 1.0.4 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-country
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.4 adds to 1.0.3: bank.suggest (W-18: a plain bank account fee line is SUGGESTED as input-taxed), returns.outside_rows (the periods before the books start are listed as outside the books) and the tax-invoice CORRECTION (more than A$82.50 incl. GST)
 * CALLED BY reg-au.js (overlay → the 1.0.4 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-adjust is.
 * FLOW      reg-au.js builds the 1.0.3 pack exactly as written ──▶ overlay(PACK_1_0_3, taxInvoice) ──▶ the 1.0.4 members; 1.0.0 to 1.0.3 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.4 (2 Dec 2026, decided by the coordinator on Athi's instruction: follow the government rule; cb-country read the Act and the Regulations on legislation.gov.au). Pure; no clock.
  /**
   * bank.suggest: what the bank line asks the owner to confirm. A SUGGESTION only (the screen preselects it and says why; nothing is posted and no kind is defaulted; a taught rule is still the only way a line is taxed by its words).
   * A row names WHOLE phrases of the narration and the words that veto it: merchant, terminal, software, subscription, overdraft, international and card fees are not plainly input-taxed (cb-critic 2 Dec: no bare "fee"). Read by bank-entry.suggestTaxKind.
   */
  var BANK_SUGGEST = Object.freeze([
    Object.freeze({
      id: 'account_fee',
      kind: 'input_taxed',
      phrases: Object.freeze(['account fee', 'account keeping fee', 'monthly account fee', 'account service fee', 'monthly service fee', 'bank account fee', 'periodic account fee']),
      not: Object.freeze(['merchant', 'terminal', 'eftpos', 'software', 'subscription', 'overdraft', 'international', 'foreign', 'card', 'gst']),
      why: 'A fee the bank charges to keep your account is a financial supply: input-taxed. No GST is charged on it and no GST credit is claimed. If this is a merchant, terminal or card fee, choose again: those can carry GST.',
      cite: 'GST Act 1999 s.40-5(1) (a financial supply is input taxed); GST Regulations 2019 reg 40-5.09(3) item 1 (an account made available by an ADI in the course of banking business)',
      status: 'read on legislation.gov.au by cb-country, 2 Dec 2026 (Act C2026C00081, Regs F2025C01015); the ATO page was not readable (403), not read'
    })
  ]);
  /**
   * CORRECTION (LAW-CHANGE LOG): GST Act 1999 s.29-80(1) with GST Regulations 2019 reg 29-80.01: no tax invoice is needed when the taxable supply is worth $75 or less excluding GST, so a tax invoice is needed for MORE THAN A$82.50 including GST (at exactly A$82.50 none).
   * 1.0.0 to 1.0.3 read >= A$82.50 and stay as written (a lodged return keeps its version). The row says `exclusive: true`; taxInvoice() below asks the SAME rule (the 1.0.3 function, one calculation) one minor unit lower when the total sits exactly on an exclusive row.
   * The invoice is held when the GST return is given (s.29-10(3)); nothing is lodged.
   */
  var TAX_INVOICE = Object.freeze({
    rows: Object.freeze([
      Object.freeze({
        from: '2007-07-01',
        to: null,
        from_minor: 8250,
        exclusive: true,
        buyer_identity_from_minor: 100000,
        cite: 'GST Act 1999 s.29-80(1) with GST Regulations 2019 reg 29-80.01: no tax invoice is needed when the value of the taxable supply is $75 or less excluding GST, so a tax invoice is needed for MORE THAN A$82.50 including GST (at exactly A$82.50 none); held when the GST return is given, s.29-10(3); buyer identity or ABN from A$1,000, s.29-70(1)(c)(ii)',
        status: 'confirmed against the legislation text (Act C2026C00081, Regulations F2025C01015, cb-country 2 Dec 2026); the ATO pages were not readable (403) and are not cited'
      })
    ]),
    from_minor: 8250,
    exclusive: true,
    buyer_identity_from_minor: 100000,
    within_days: 28,
    cite: 'GST Act 1999 s.29-70(1) (contents), s.29-80(1) + GST Regulations 2019 reg 29-80.01 ($75 excl. GST: more than A$82.50 incl. GST)'
  });
  /** overlay(pack103, taxInvoice103) → { bank, tax, returns, taxInvoice }: the members new in 1.0.4 over the 1.0.3 pack; the base is handed in, never rebuilt */
  function overlay(pack103, taxInvoice103) {
    function taxInvoice(totalMinor, opt) {
      var row = opt && opt.dated ? opt.row : TAX_INVOICE.rows[TAX_INVOICE.rows.length - 1],
        m = Math.abs(Number(totalMinor) || 0),
        out = taxInvoice103(row && row.exclusive && m === row.from_minor ? m - 1 : m, opt);
      return Object.assign({}, out, { cite: row && row.cite ? row.cite : out.cite });
    }
    return {
      bank: Object.assign({}, pack103.bank, { suggest: BANK_SUGGEST }),
      tax: Object.freeze(Object.assign({}, pack103.tax, { taxInvoice: TAX_INVOICE })),
      returns: Object.assign({}, pack103.returns, { outside_rows: Object.freeze({ listed: true }) }),
      taxInvoice: taxInvoice
    };
  }

  var EXPORTS = { overlay: overlay };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV104 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV104 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
