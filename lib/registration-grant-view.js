'use strict';
/**
 * lib/registration-grant-view.js — WHAT A FIRM SEAT READS OF A CLIENT'S REGISTRATION UNDER A BOOKS GRANT (ACC-449, the owner 14 Dec 2026: "yes, let advisers read the registration, no changes").
 * OWNS      the allow-list of the Country setup answer a grant reader keeps · the one cut (registrationCut) · the two sentences of a refusal on the registration (READ_ONLY_WORDS) and on adding a customer for a client (NO_CUSTOMER_WORDS).
 * CALLED BY routes/governance.js (GET /country-setup, only when req.acting_for_grant is set by middleware/books-grant) · middleware/books-grant.js (the refusal sentences).
 * FLOW      the route reads the profile as the client (CS.profile, READ ONLY under a grant) → registrationCut keeps the named keys → the answer: { country: { code, name }, tax: { registered?, number?, input_credit? (adviser grant only) }, asked: { basis? } }.
 * OWNER     cb-security (with cb-accounting for the page)
 * RISK      access
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 * ⚠️ AN ALLOW-LIST OF NAMED KEYS, NOT A DELETE-LIST, AND NEVER A WHOLE OBJECT: `tax` and `country` carry more (scheme, registered_on, the pack), so each kept key is picked by name; a key the profile gains later is born cut.
 *    `tax.registered` and `asked.basis` are left OUT when nobody said (the profile's null / unset): absent, never false. The tax number is kept whole: it is a public registry number and the returns cannot be filed without it.
 *    `tax.input_credit` (FIN-205): the one yes/no "may a purchase's tax be claimed" goes to an ADVISER grant only, whose firm books the shop's bank lines; without it the page booked the whole amount and no tax.
 *    Only an exact true or false (absent when nobody said); never worked out from `registered` (a composition shop is registered and may not claim). An auditor grant reads what it read before.
 *    `state` is not here: no stored state exists, and one worked out from the number's prefix (India only) is not a registration detail (coordinator, 14 Dec).
 */
const isGiven = (value) => value !== undefined && value !== null && value !== '';
/** the named keys of `from` that hold a value, copied into a new object (a missing or empty one is absent) */
const keepNamed = (from, names) => {
  const kept = {};
  for (const name of names) if (from && isGiven(from[name])) kept[name] = from[name];
  return kept;
};
const BASES = ['cash', 'accrual'];
/** the tax part: the number whole, and each yes/no of `flags` only when it is exactly true or false (null, unsaid, is absent, never false) */
function taxKept(taxFacts, flags) {
  const kept = keepNamed(taxFacts, ['number']);
  for (const name of flags) if (taxFacts && typeof taxFacts[name] === 'boolean') kept[name] = taxFacts[name];
  return kept;
}
/** the answer of GET /country-setup for a grant reader: the named keys only, an unsaid one absent; `preset` is the live grant's own ('adviser' also reads tax.input_credit) */
function registrationCut(setup, preset) {
  const flags = preset === 'adviser' ? ['registered', 'input_credit'] : ['registered'];
  const held = setup || {};
  const basis = held.asked && BASES.includes(held.asked.basis) ? { basis: held.asked.basis } : {};
  return { country: keepNamed(held.country, ['code', 'name']), tax: taxKept(held.tax, flags), asked: basis };
}
const READ_ONLY_WORDS = "Read only for a firm seat: a client's registration can be read, not changed. Nothing was done.";
const NO_CUSTOMER_WORDS = "You can't add customers for a client. Ask the shop to add them. Nothing was done.";
module.exports = { registrationCut, READ_ONLY_WORDS, NO_CUSTOMER_WORDS };
