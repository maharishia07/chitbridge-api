/**
 * OWNS      the shop's entity basis (company · sole_trader · partnership · trust, or the pack's own key such as proprietor / sole_establishment) READ from the ONE declared answer,
 *           entity_governance.tax_registration.asked.form (Country setup, the pack's legal-form ask); and the ONE rule "does this basis take owner drawings".
 * CALLED BY books.js entityBasisOf (the books setting row carries legal_form) · routes/books.js GET /status (entity_basis, takes_drawings).
 * FLOW      pack.legalForms ──▶ asks (country-asks.formAsk) ──▶ PUT /country-setup ──▶ asked.form ──▶ basisFromForm ──▶ entity_basis / takes_drawings (the web reads, never decides)
 * CARD      20-settings-governance-and-plan · docs/FIELDS.md "GET /api/books/status"
 * Never guessed from a tax number: an unanswered, or unknown, form is null. No second store: nothing is written here.
 */
'use strict';
/** the bases that hold the owner's own money in the business: an equity posting to Owner drawings (3100) is right only for these */
const TAKES_DRAWINGS = ['sole_trader', 'proprietor', 'sole_establishment', 'partnership'];
/** AE keeps its stored form values (AE-F-03, no data migration); each names the pack's entity_bases key. A form that is its own key needs no row. */
const FORM_TO_BASIS = Object.freeze({ sole: 'sole_establishment', llc: 'company', joint_stock: 'company', free_zone_est: 'company', free_zone_co: 'company', branch: 'company' });
/** basisFromForm(pack, form) → the pack's entity_bases key the declared form means, or null (nothing declared, or not one the pack knows) */
function basisFromForm(pack, form) {
  const bases = (pack && pack.entity_bases) || {}, name = form == null ? '' : String(form);
  if (!name) return null;
  if (Object.prototype.hasOwnProperty.call(bases, name)) return name;
  const mapped = FORM_TO_BASIS[name];
  return mapped && Object.prototype.hasOwnProperty.call(bases, mapped) ? mapped : null;
}
/** takesDrawings(basis) → true · false · null (basis not known: the board says "tell us your business type", never guesses) */
function takesDrawings(basis) {
  return basis ? TAKES_DRAWINGS.indexOf(String(basis)) >= 0 : null;
}
/** fieldsOf(basis) → { entity_basis, takes_drawings }: the two fields GET /api/books/status carries (null, null while no form is declared) */
const fieldsOf = (basis) => ({ entity_basis: basis || null, takes_drawings: takesDrawings(basis) });
module.exports = { fieldsOf, basisFromForm, takesDrawings, TAKES_DRAWINGS, FORM_TO_BASIS };
