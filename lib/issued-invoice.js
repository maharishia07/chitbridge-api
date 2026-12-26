// @stage tested
// CALLED BY lib/tax-copy.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note ONE invoice, everywhere: the check that may only NAME a difference from the invoice a counter issued.
// OWNS      the server's one check of an issued invoice: check() only NAMES a difference between two invoices, it never computes one
// FLOW      counter's business_json.invoice + the copy's invoice ──▶ check() ──▶ a named difference or none ──▶ lib/tax-copy.js refuses or posts the frozen invoice
// CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
'use strict';
/**
 * issued-invoice.js — ONE THING, AND NOTHING THAT COMPUTES AN INVOICE (the owner, 2026-10-02: "the computation should happen in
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
const { round: roundMoney } = require('./money');

/** a possibly-missing amount as a rounded number (a missing or non-numeric value reads as 0) */
const roundAmount = (value) => roundMoney(Number(value) || 0);

/** the invoice's heads, as [the key in ValDtls, the word a difference is named by] */
const HEADS = [
  ['AssVal', 'taxable'],
  ['CgstVal', 'cgst'],
  ['SgstVal', 'sgst'],
  ['IgstVal', 'igst'],
  ['CesVal', 'cess'],
  ['TotInvVal', 'total']
];

/** the invoice's value block (ValDtls), an empty one when there is none */
const valuesOf = (invoice) => (invoice && invoice.ValDtls) || {};

/** the invoice's own working block (_cb: place of supply, supply, slabs), an empty one when there is none */
const workingOf = (invoice) => (invoice && invoice._cb) || {};

/** the slabs of one invoice keyed by their GST rate */
function slabsByRate(invoice) {
  const byRate = {};
  for (const slab of workingOf(invoice).slabs || []) byRate[String(slab.GstRt)] = slab;
  return byRate;
}

/** the tax of one slab: CGST + SGST + IGST, rounded */
const slabTax = (slab) => roundAmount((Number(slab.CgstVal) || 0) + (Number(slab.SgstVal) || 0) + (Number(slab.IgstVal) || 0));

/** the differences in place of supply and supply, as a list */
function textDifferences(issuedWork, serverWork, name) {
  const found = [];
  if (String(issuedWork[name] || '') !== String(serverWork[name] || '')) found.push({ what: name, issued: issuedWork[name] || null, server: serverWork[name] || null });
  return found;
}

/** the differences in each head of the value block (taxable, the three taxes, cess, total) */
function headDifferences(issuedValues, serverValues) {
  const found = [];
  for (const [key, word] of HEADS) {
    if (roundAmount(issuedValues[key]) !== roundAmount(serverValues[key])) found.push({ what: word, issued: roundAmount(issuedValues[key]), server: roundAmount(serverValues[key]) });
  }
  return found;
}

/** the differences rate by rate: the taxable value and the tax of each slab */
function slabDifferences(issued, server) {
  const found = [];
  const issuedSlabs = slabsByRate(issued),
    serverSlabs = slabsByRate(server);
  const rates = Array.from(new Set(Object.keys(issuedSlabs).concat(Object.keys(serverSlabs)))).sort((first, second) => Number(first) - Number(second));
  for (const rate of rates) {
    const issuedSlab = issuedSlabs[rate] || {},
      serverSlab = serverSlabs[rate] || {};
    if (roundAmount(issuedSlab.AssVal) !== roundAmount(serverSlab.AssVal)) found.push({ what: 'taxable at ' + rate + '%', issued: roundAmount(issuedSlab.AssVal), server: roundAmount(serverSlab.AssVal) });
    if (slabTax(issuedSlab) !== slabTax(serverSlab)) found.push({ what: 'tax at ' + rate + '%', issued: slabTax(issuedSlab), server: slabTax(serverSlab) });
  }
  return found;
}

/** the difference between the issued invoice's total and the sum of its own heads plus its rounding (none when they agree) */
function ownSumDifferences(issuedValues) {
  const heads = roundAmount(roundAmount(issuedValues.AssVal) + roundAmount(issuedValues.CgstVal) + roundAmount(issuedValues.SgstVal) + roundAmount(issuedValues.IgstVal) + roundAmount(issuedValues.CesVal) + roundAmount(issuedValues.TaxVal));
  const expectedTotal = roundAmount(heads + roundAmount(issuedValues.RndOffAmt));
  if (roundAmount(issuedValues.TotInvVal) !== expectedTotal) return [{ what: "the invoice's own sum", issued: roundAmount(issuedValues.TotInvVal), server: expectedTotal }];
  return [];
}

/**
 * check(issued, server) → { ok, differences: [{ what, issued, server }], says } — THE RECOMPUTE, ONLY TO CHECK. `issued` is
 * the stored invoice (determine() at the counter), `server` lib/tax-lines invoiceFor()'s over the same lines and parties.
 * Compared: the place of supply, the supply, the taxable value, each head and the total — in total and rate by rate — and
 * the issued invoice's own sum (TotInvVal = AssVal + the heads + RndOffAmt). Any difference above ₹0.00 is named; `says` is
 * the one line a person (or the health view) reads. Nothing here is ever written over the issued invoice.
 */
function check(issued, server) {
  const issuedValues = valuesOf(issued),
    serverValues = valuesOf(server);
  const issuedWork = workingOf(issued),
    serverWork = workingOf(server);
  const differences = [].concat(
    textDifferences(issuedWork, serverWork, 'place_of_supply'),
    textDifferences(issuedWork, serverWork, 'supply'),
    headDifferences(issuedValues, serverValues),
    slabDifferences(issued, server),
    ownSumDifferences(issuedValues)
  );
  return { ok: differences.length === 0, differences, says: differences.map((item) => item.what + ': issued ' + item.issued + ', server ' + item.server).join(' · ') };
}

/**
 * amountsAgree({ before_tax, total }, server) → true when the bill's two amounts are the ones the server works out from the bill's own lines and rates (OPS-136).
 * The one check above, asked only for `taxable` and `total`: when both agree, so does the tax between them.
 */
function amountsAgree(stated, server) {
  const found = check({ ValDtls: { AssVal: stated.before_tax, TotInvVal: stated.total } }, server).differences;
  return !found.some((item) => item.what === 'taxable' || item.what === 'total');
}

module.exports = { check, amountsAgree };
