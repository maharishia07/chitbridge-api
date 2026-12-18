// lib/tax-return-docs.js — a month's ledger rows as the return engine's documents, and the refusals before a return is built
// OWNER     cb-accounting
// OWNS      the ledger-row to engine-document layer both return builders share: gstr1Documents, gstrIndiaOnly, gstinRefusal, docDay, numOf, lastDayOf, monthOfPeriod, withUqc
// FLOW      tax-lines ledger rows ──▶ gstr1Documents(monthLedger) ──▶ the adopted engine gst-returns (gstr1 / the second return); gstrIndiaOnly / gstinRefusal run before either
// CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
// RISK      money
// CALLED BY lib/tax-lines.js (both return builders). One-way: this file never requires tax-lines.
'use strict';
const units = require('./units'); /* ⭐ ONE UNIT, THREE NAMES — ours, UN/ECE Rec 20, and India's GST UQC */
/**
 * ⚠️ The seller's word → the code the portal expects. 'OTH' is the honest answer for anything we cannot map: it is a
 * value the GSTR accepts, and a code we cannot vouch for would be a false statement on a return.
 */
function uqcFor(word) {
  try {
    return units.uqcOf(word) || 'OTH';
  } catch (err) {
    require('./logger').fellBack('tax-return-docs uqcFor: unit code not mapped — answering OTH', err, 'debug');
    return 'OTH';
  }
}

/*
 * ── GSTR-1: ONE BUILDER (ACC-225, 2026-11-05) ───────────────────────────────────────────────────────────────────
 * The adopted engine gst-returns.gstr1 builds the file: B2B · B2CL (Table 5, the limit by the month from its B2CL_LIMITS — ₹1 lakh
 * from August 2024, Notification 12/2024-Central Tax; ₹2.5 lakh before) · B2CS · CDNR / CDNUR · nil · HSN · Table 13. This file
 * only turns the month's ledger rows into the engine's documents; nothing is summed or sorted here. The builder that lived here
 * had no B2CL table and the old limit, so a large inter-state B2C bill was summed into B2CS — two builders, the filed one wrong.
 */
const gstReturns = require('./gst-returns');
/** the bill number as the return names the document (Table 13, cdnr, b2b): the number on the buyer's paper, WHOLE. EL-TAX F6 (1128): it was cut to 16 characters here, so 99 notes CN/C1/26-27/10/0001..0099 all became the same ref and Table 13 counted one.
 *  The 16-character rule (CGST Rule 46(b)) is for the number an invoice is ISSUED with; a longer ref reaches the engine, which names it in Table 13 (`incomplete`, omitted) instead of merging it. */
const numOf = (rowData) => String(rowData.doc_no || rowData.chit_id || '');
/** the last day of the 'MMYYYY' period as YYYY-MM-DD (the day the pack's dated rows are read by) */
const lastDayOf = (period) => { const year = Number(String(period).slice(2)), month = Number(String(period).slice(0, 2)); return year + '-' + String(month).padStart(2, '0') + '-' + String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0'); };
/** 'MMYYYY' (tax-copy monthBounds period) → the engine's 'YYYY-MM' */
const monthOfPeriod = (period) => String(period).slice(2) + '-' + String(period).slice(0, 2);
/** the frozen invoice for the HSN summary: each line's Unit as the portal's UQC (uqcFor), the record itself untouched */
function withUqc(invoice) {
  const lines = (invoice.ItemList || []).map((item) => Object.assign({}, item, { Unit: uqcFor(item.Unit) }));
  return Object.assign({}, invoice, { ItemList: lines });
}
/** the ledger side of an outward row → the engine's document kind (output_dn: ACC-192, GSTR-1 table 9B 'D') */
const GSTR1_KIND = { output: 'invoice', output_cn: 'credit_note', output_dn: 'debit_note' };
/** one ledger row as the engine's document: an output row is an invoice, an output_cn row a credit note, an output_dn row a debit note; an export / SEZ supply is said zero-rated */
function gstr1DocumentOf(row) {
  const doc = { kind: GSTR1_KIND[row.side],  ref: numOf(row), date: docDay(row), inv: withUqc(row.invoice) };
  if (row.against_day) doc.against_date = row.against_day; /* EGM-T1: a note is read by its original's day */
  if (row.against_value !== null && row.against_value !== undefined) doc.against_value = row.against_value; /* AY-F-01: and by its original's value (B2CL / CDNUR) */
  if (row.period_of_record) doc.period = row.period_of_record; /* ACC-224: the month the BOOKS hold it in — a late invoice of an earlier month keeps its own date and sits in this return */
  if (ZERO_RATED_SUPTYP.test(String((row.invoice.TranDtls && row.invoice.TranDtls.SupTyp) || ''))) doc.zero_rated = true;
  return doc;
}
/** the month's outward rows (ledger sides output · output_cn) as the engine's documents */
function gstr1Documents(monthLedger) {
  return ((monthLedger && monthLedger.rows) || []).filter((row) => row.invoice && Object.prototype.hasOwnProperty.call(GSTR1_KIND, row.side)).map(gstr1DocumentOf);
}
/**
 * ACC-254: a GSTR return is India's. A shop whose country is stated and is not India is refused in those words, naming its country (country-setup.nameOf,
 * the one name reader) — never the India GSTIN sentence, and never a file built from an ABN or a TRN that happens to be 15 characters. A shop with no country stated
 * is not guessed at: it takes the engine's own refusal, as before.
 */
function gstrIndiaOnly(shopParty) {
  const country = String((shopParty && (shopParty.Country || shopParty.country)) || '').toUpperCase();
  if (!country || country === 'IN') return null;
  return { ok: false, why: 'GSTR returns are for shops registered for GST in India. This shop is in ' + require('./country-setup').nameOf(country) + '.' };
}
/**
 * ACC-278: the engine's own refusal for a shop with no usable GSTIN, or null. The rule and its sentence live in the engine (gst-returns ctx_); we ask it with no documents
 * instead of copying the regex, so GSTR-3B and GSTR-1 can never disagree about what a GSTIN is.
 */
function gstinRefusal(shopParty, period) {
  const asked = gstReturns.gstr1({ gstin: (shopParty && shopParty.Gstin) || '', month: monthOfPeriod(period), documents: [] });
  return asked.ok ? null : asked;
}
/** how many invoices the B2B rows hold (a count of documents, not money) */
function invoicesOf(buyers) {
  let count = 0;
  (buyers || []).forEach((buyer) => { count += (buyer.inv || []).length; });
  return count;
}
/** the day a return names a document by: the shop's calendar day (tax-copy ledgerFor sets `day`), else the UTC date of the moment (a row built without it) */
const docDay = (row) => row.day || String((row && row.at) || '').slice(0, 10);

/* GSTR-3B 3.1(b): the supply types (INV-01 TranDtls.SupTyp, the e-invoice schema's codes) that are ZERO-RATED — an export or a supply to an SEZ */
const ZERO_RATED_SUPTYP = /^(SEZWP|SEZWOP|EXPWP|EXPWOP)$/;

module.exports = { numOf, lastDayOf, monthOfPeriod, docDay, gstr1Documents, gstrIndiaOnly, gstinRefusal, invoicesOf, gstReturns };
