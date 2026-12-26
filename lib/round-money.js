'use strict';
/**
 * lib/round-money.js - THE MONEY OF A CHIT WHOSE LINES CHANGE: what the lines as they now stand come to, and writing it on a copy. Moved out of lib/chit-proposal.js unchanged (ORD-110).
 *
 * OWNER      cb-rail
 * RISK       money
 * OWNS       priceMoney(ctx, lines, currency, asNote) → { invoice, block } by lib/send-money invoiceOfLines, refused 503 MONEY_NOT_COMPUTED, nothing written · writeAgreedMoney(db, entity_id, chit_id, row) →
 *            that copy's invoice, money, total and currency, as issued
 * CALLED BY  lib/chit-proposal.js (a round) · lib/reprice.js (Price from catalogue)
 * FLOW       the lines ──▶ send-money invoiceOfLines (the one calculation) ──▶ routes/chits moneyOfInvoice ──▶ header money and detail total, on the caller's transaction
 * CARD       14-accounting/README
 */
const log = require('./logger');
const priceNote = require('./price-note');

const refused = (status, code, message) => Object.assign(new Error(message), { status, code, refused: true });

/**
 * ACC-301 · the price basis a note on an ISSUED invoice is priced on: the invoice's own (price-note.priceBasisOf). One that cannot be told is refused in words, exactly as a
 * round the engine cannot price is (503 MONEY_NOT_COMPUTED) — the live flag would price it on a basis it was never issued on. Provisional (unfrozen) copies are not asked: they read the live flag by design.
 */
function issuedBasisOf(business) {
  const basis = priceNote.priceBasisOf(business.invoice);
  if (basis === null) throw refused(503, 'MONEY_NOT_COMPUTED', 'The money could not be worked out: this invoice does not say which price basis it was issued on (whether its prices held the tax), so a note cannot be priced on it. Tell us; nothing was written.');
  return basis;
}

/**
 * the money of the seller's lines, by THE ONE calculation a send uses (lib/send-money invoiceOfLines, ACC-206) at the seller's installation → { invoice, block }.
 * The header's figures are COPIED off the engine's invoice (routes/chits moneyOfInvoice). ONE RULE ON EVERY PATH (Athi 2026-11-02, "refuse both"): a round
 * the engine cannot price (a party missing, no country or tax setup, the engine threw) is REFUSED exactly as a send is — 503 MONEY_NOT_COMPUTED in the
 * same words — never accepted as a round with no tax. Nothing is written: the refusal comes before the round's row.
 */
async function priceMoney(ctx, lines, currency, asNote) {
  const business = ctx.copy.header.business_json || {};
  /* ACC-192: a NOTE is its own document and carries its own date: the original invoice's billed_at is left out, so the engine dates the note today (price-note.noteInvoice restamps the date at issue).
     The rate is the line's own, stamped when the invoice was issued — the engine call does no date lookup of a rate (checked: tax-lines.invoiceFor uses `at` for DocDtls.Dt only). */
  const noted = Object.assign({}, business);
  if (asNote) delete noted.billed_at;
  const question = { lines, sellerId: ctx.group.sellerId, buyerId: ctx.group.buyerId, business_json: noted, purpose: asNote ? 'credit_note' : undefined, currency_code: currency }; /* CTRY-139: a note (credit or debit, one rule) is never price-banded: its delta lines keep the rate they carry */
  if (asNote) question.priceIncludesTax = issuedBasisOf(business); /* ACC-301: a note keeps the basis its invoice was issued on, never the live flag */
  let invoice;
  try {
    invoice = await require('./send-money').invoiceOfLines(question);
  } catch (error) {
    /* XC-1119: a pack-missing refusal passes through in its own words; anything else is the 503 */
    throw require('./no-pack-words').refusalOr(error, () => {
      log.warn('proposal.money-not-computed', { entity_id: ctx.group.sellerId, why: String((error && error.message) || error) });
      return refused(503, 'MONEY_NOT_COMPUTED', 'The money could not be worked out: ' + String((error && error.message) || 'the tax engine did not answer') + '. Try again; if it repeats, tell us.');
    });
  }
  return { invoice, block: require('../routes/chits').moneyOfInvoice(invoice, currency) };
}

/** the header's invoice and money, and the detail's total and currency, set from an accepted proposal AS IT WAS ISSUED (the seller's JSON, byte for byte) */
async function writeAgreedMoney(db, entity_id, chit_id, row) {
  const { jurisdiction, ...rest } = row.summary || {};
  const summary = row.summary ? rest : null;
  await db.query(
    `UPDATE chit_header
        SET business_json = CASE WHEN $3::jsonb IS NULL THEN COALESCE(business_json, '{}'::jsonb) ELSE COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('invoice', $3::jsonb) END, /* LV-03: a round with no invoice never strips the invoice the chit already holds */
            summary_json = coalesce(summary_json, '{}'::jsonb) || coalesce($4::jsonb, '{}'::jsonb)
      WHERE chit_id = $1 AND entity_id = $2`,
    [chit_id, entity_id, row.invoice ? JSON.stringify(row.invoice) : null, summary ? JSON.stringify(summary) : null]
  );
  if (jurisdiction) {
    /* the accepted round is the pro-forma: the document says so, and the two jurisdictions stay on the chit as they were issued */
    await db.query("UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('jurisdiction', COALESCE(business_json -> 'jurisdiction', '{}'::jsonb) || $3::jsonb) WHERE chit_id = $1 AND entity_id = $2", [chit_id, entity_id, JSON.stringify(Object.assign({}, jurisdiction, { document: 'pro_forma' }))]);
  }
  if (summary) {
    await db.query('UPDATE chit_detail SET total_value = $3, currency_code = coalesce($4, currency_code) WHERE chit_id = $1 AND entity_id = $2', [chit_id, entity_id, summary.total_value, row.currency_code || null]);
  }
}

module.exports = { priceMoney, writeAgreedMoney };
