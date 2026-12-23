'use strict';
/**
 * lib/entity-basis.js — THE SHOP'S BUSINESS TYPE (sole trader · partnership · company · trust), read from the one answer the owner declared, and the one rule on owner drawings
 * OWNER     cb-settings
 * RISK      money
 * OWNS      the entity basis READ from entity_governance.tax_registration.asked.form (Country setup, the pack's legal-form ask) and the ONE rule "does this basis take owner drawings" (Owner drawings 3100)
 * FLOW      pack.legalForms ──▶ country-asks.formAsk ──▶ PUT /country-setup ──▶ asked.form ──▶ basisFromForm ──▶ entity_basis · takes_drawings ──▶ GET /api/books/status (the web reads, never decides)
 * CALLED BY lib/country-setup.js identityFields (GET · PUT /api/governance/country-setup carry entity_basis · takes_drawings, from the answers it already holds: no extra read)
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * Never guessed from a tax number: an unanswered or unknown form is null (fail-closed: no drawings offered). Nothing is written here.
 */
/** AE keeps its stored form values (AE-F-03, no data migration); each names the pack's entity_bases key. A form that is its own key needs no row. */
const FORM_TO_BASIS = Object.freeze({ sole: 'sole_establishment', llc: 'company', joint_stock: 'company', free_zone_est: 'company', free_zone_co: 'company', branch: 'company' });
/** does this pack offer this form as one of its legalForms (a string or { value })? the AE map is for those only, never for a word the pack does not ask */
const offersForm = (pack, name) => ((pack && pack.legalForms) || []).some((f) => String(typeof f === 'string' ? f : f.value) === name);
/** basisFromForm(pack, form) → the pack's entity_bases key the declared form means, or null (nothing declared, or not one the pack knows) */
function basisFromForm(pack, form) {
  const bases = (pack && pack.entity_bases) || {}, name = form == null ? '' : String(form), has = (key) => Object.prototype.hasOwnProperty.call(bases, key);
  if (has(name)) return name;
  const mapped = offersForm(pack, name) ? FORM_TO_BASIS[name] : null;
  return mapped && has(mapped) ? mapped : null;
}
/** takesDrawings(pack, basis) → true · false · null (basis not known: the board says "tell us your business type", never guesses). The ONE list is the pack's own presentation.ownerCapitalBases (the bases whose capital is the owner's: ledger.js capitalBasis_ reads it too) */
function takesDrawings(pack, basis) {
  const owned = pack && pack.presentation && pack.presentation.ownerCapitalBases;
  return basis && Array.isArray(owned) ? owned.indexOf(String(basis)) >= 0 : null;
}
/** fieldsOf(pack, basis) → { entity_basis, takes_drawings }: the two fields GET /api/governance/country-setup carries (null, null while no form is declared) */
const fieldsOf = (pack, basis) => ({ entity_basis: basis || null, takes_drawings: takesDrawings(pack, basis) });
/** statusOf(setting, pack) → fieldsOf for { legal_form } (the declared form) read against the pack. No row, no country, no pack, no form → nulls, never an error */
const statusOf = (setting, pack) => fieldsOf(pack, setting && pack ? basisFromForm(pack, setting.legal_form) : null);
module.exports = { statusOf, fieldsOf, basisFromForm, takesDrawings, FORM_TO_BASIS };
