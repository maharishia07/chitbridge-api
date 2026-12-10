// @stage tested
// CALLED BY lib/tax-copy.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note ONE invoice, everywhere: the check that may only NAME a difference from the invoice a counter issued.
// OWNS      the server's one check of an issued invoice: check() only NAMES a difference between two invoices, it never computes one
// FLOW      counter's business_json.invoice + the copy's invoice ──▶ check() ──▶ a named difference or none ──▶ lib/tax-copy.js refuses or posts the frozen invoice
// CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
'use strict';
/**
 * issued-invoice.js — ONE THING, AND NOTHING THAT COMPUTES AN INVOICE (Athi, 2026-10-02: "the computation should happen in
 * only one place like billing, rest all the places the value has to only read, no recomputation … recomputation can be done,
 * but cannot rewrite what has been already wrote").
 *
 * The invoice is computed ONCE, at the counter, by the engine — CBTax.determine() (lib/tax.js) inside till.html billMoney() —
 * and its result travels unchanged as business_json.invoice, the frozen invoice lib/tax-copy entryFor posts both ledgers
 * from. The place-of-supply rule and the reading of an issued invoice are the engine's (lib/tax.js placeOfSupply, moneyOf —
 * window.CBTax on the counter), never a copy here. What is left for the server is:
 *   · check() — the server's recompute, demoted: it compares two INV-01 invoices and NAMES a difference. It never returns a
 *     figure anyone posts.
 */
const { round: moneyRound } = require('./money');
const rounded = (n) => moneyRound(Number(n) || 0);

/** the stored head → the name a difference is reported under */
const HEADS = [
  ['AssVal', 'taxable'],
  ['CgstVal', 'cgst'],
  ['SgstVal', 'sgst'],
  ['IgstVal', 'igst'],
  ['CesVal', 'cess'],
  ['TotInvVal', 'total']
];
/** a slab row's tax: CGST + SGST + IGST */
const slabTax = (row) => rounded((Number(row.CgstVal) || 0) + (Number(row.SgstVal) || 0) + (Number(row.IgstVal) || 0));
/** an invoice's slab rows keyed by GST rate */
function slabsByRate(invoice) {
  const byRate = {};
  for (const row of (invoice && invoice._cb && invoice._cb.slabs) || []) byRate[String(row.GstRt)] = row;
  return byRate;
}
/** the place of supply and the supply, compared; a difference goes through `report` */
function reportPlaceDifferences(issuedCb, serverCb, report) {
  for (const key of ['place_of_supply', 'supply']) {
    if (String(issuedCb[key] || '') !== String(serverCb[key] || '')) report(key, issuedCb[key] || null, serverCb[key] || null);
  }
}
/** the taxable value, each head and the total, compared */
function reportHeadDifferences(issuedVals, serverVals, report) {
  for (const [key, name] of HEADS) {
    if (rounded(issuedVals[key]) !== rounded(serverVals[key])) report(name, rounded(issuedVals[key]), rounded(serverVals[key]));
  }
}
/** the taxable value and the tax of each GST rate, compared rate by rate */
function reportSlabDifferences(issued, server, report) {
  const issuedSlabs = slabsByRate(issued),
    serverSlabs = slabsByRate(server);
  for (const rate of Array.from(new Set(Object.keys(issuedSlabs).concat(Object.keys(serverSlabs)))).sort((first, second) => Number(first) - Number(second))) {
    const issuedRow = issuedSlabs[rate] || {},
      serverRow = serverSlabs[rate] || {};
    if (rounded(issuedRow.AssVal) !== rounded(serverRow.AssVal)) report('taxable at ' + rate + '%', rounded(issuedRow.AssVal), rounded(serverRow.AssVal));
    if (slabTax(issuedRow) !== slabTax(serverRow)) report('tax at ' + rate + '%', slabTax(issuedRow), slabTax(serverRow));
  }
}
/** the issued invoice's own sum: TotInvVal = AssVal + the heads + RndOffAmt */
function reportOwnSumDifference(issuedVals, report) {
  const own = rounded(rounded(issuedVals.AssVal) + rounded(issuedVals.CgstVal) + rounded(issuedVals.SgstVal) + rounded(issuedVals.IgstVal) + rounded(issuedVals.CesVal) + rounded(issuedVals.TaxVal));
  if (rounded(issuedVals.TotInvVal) !== rounded(own + rounded(issuedVals.RndOffAmt))) report("the invoice's own sum", rounded(issuedVals.TotInvVal), rounded(own + rounded(issuedVals.RndOffAmt)));
}

/**
 * check(issued, server) → { ok, differences: [{ what, issued, server }], says } — THE RECOMPUTE, ONLY TO CHECK. `issued` is
 * the stored invoice (determine() at the counter), `server` lib/tax-lines invoiceFor()'s over the same lines and parties.
 * Compared: the place of supply, the supply, the taxable value, each head and the total — in total and rate by rate — and
 * the issued invoice's own sum (TotInvVal = AssVal + the heads + RndOffAmt). Any difference above ₹0.00 is named; `says` is
 * the one line a person (or the health view) reads. Nothing here is ever written over the issued invoice.
 */
function check(issued, server) {
  const out = [];
  const issuedVals = (issued && issued.ValDtls) || {},
    serverVals = (server && server.ValDtls) || {};
  const report = (what, issuedValue, serverValue) => out.push({ what, issued: issuedValue, server: serverValue });
  reportPlaceDifferences((issued && issued._cb) || {}, (server && server._cb) || {}, report);
  reportHeadDifferences(issuedVals, serverVals, report);
  reportSlabDifferences(issued, server, report);
  reportOwnSumDifference(issuedVals, report);
  return { ok: out.length === 0, differences: out, says: out.map((item) => item.what + ': issued ' + item.issued + ', server ' + item.server).join(' · ') };
}

module.exports = { check };
