'use strict';
/**
 * lib/books-sale-waits.js — WHEN A SALE WAITS FOR A TAX ANSWER (moved out of lib/books-hooks.js, no change of output)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      registrationWait(entry, ref) → the queue verdict of a sale whose seller's tax registration nobody stated (ACC-198), else null · saleUndecided(invoice, entry, ref) → the queue verdict of a taxed sale whose supply (intra or inter) cannot be decided, else null · withRegistration(entity, entry) → the entry with the seller's RegType 'unknown' when the shop never said · mayChargeTax(seller) → whether the seller may charge tax at all (lib/tax-shelf registrationMayCharge, the one rule)
 * CALLED BY lib/books-hooks.js (the sale and bill verdicts, and the entry it reads from a copy)
 * CARD      16-finance/books-posting
 * FLOW      the chit's entry (tax-copy.entryFor) → withRegistration → the invoice verdict asks registrationWait, then saleUndecided → a { kind: 'queue', why } verdict in words, or null and the sale posts
 * ⚠️ Nothing is decided about tax here: the rule is tax-shelf's, the question and the shop's own word are country-setup's, the bill's number in words is books-bill-ref's.
 */
const { refWords } = require('./books-bill-ref'); // P-D: a sentence never says a bill's id

/**
 * A SALE WHOSE SUPPLY CANNOT BE DECIDED WAITS, LIKE A BILL I RECEIVED (Fable review 2026-10-23, finding 10). A registered seller's taxed line that came out with
 * every head 0 because the engine could not tell intra from inter (no state on the seller) would post as a sale with no tax and no word said. It parks in
 * words instead. A seller who may not charge tax (unregistered, composition) is not asked: its rate is stated for the record by design.
 */
/** a seller who may charge tax at all: not unregistered, not on the composition scheme; null = nobody said (the one rule, lib/tax-shelf registrationMayCharge) */
function mayChargeTax(seller) {
  return require('./tax-shelf').registrationMayCharge(seller && seller.RegType);
}
/**
 * ⭐ ACC-198: A SALE BY A SHOP WHOSE TAX REGISTRATION NOBODY STATED WAITS WITH THE QUESTION (R13, Athi 29 Oct). Without a registration the shelf
 * carries no rate (tax-shelf readShelf), so no line can be called taxed or untaxed: posting it at 0 would be a "no" nobody said. Never a guessed rate.
 */
function registrationWait(entry, ref) {
  if (!entry || !entry.sells || !entry.seller || mayChargeTax(entry.seller) !== null) return null;
  const asked = require('./country-setup').registrationAsk(entry.seller.Country);
  return { kind: 'queue', code: asked.code, why: asked.question + ' Answer it in Settings → Country setup (yes with the number, or no); sale ' + refWords(ref) + ' posts then.' };
}
/** ACC-198: my sale with no tax number on me → the seller carries RegType 'unknown' when the shop never said (country-setup.registrationOfShop); else as it came */
async function withRegistration(entity, entry) {
  if (!entry || !entry.sells || !entry.seller || entry.seller.Gstin) return entry;
  if ((await require('./country-setup').registrationOfShop(entity)) !== 'unknown') return entry;
  return Object.assign({}, entry, { seller: Object.assign({}, entry.seller, { RegType: 'unknown' }) });
}
/** a taxed sale line that came out with no head figure (supply 'unknown') for a seller who may charge tax waits in words; null = nothing undecided */
function saleUndecided(invoice, entry, ref) {
  if (!entry || !entry.sells || !invoice || !invoice._cb || invoice._cb.supply !== 'unknown') return null;
  if (!mayChargeTax(entry.seller)) return null;
  const silent = (invoice.ItemList || []).some((item) => Number(item.GstRt) > 0 && !item.CgstAmt && !item.SgstAmt && !item.IgstAmt && !item.TaxAmt);
  return silent ? { kind: 'queue', why: 'Sale ' + refWords(ref) + ' carries tax but your state is not known, so the tax heads that apply cannot be decided — add your tax number in the country setup, then this posts.' } : null;
}
module.exports = { registrationWait, saleUndecided, withRegistration, mayChargeTax };
