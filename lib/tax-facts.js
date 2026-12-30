'use strict';
/**
 * tax-facts.js - the owner's registration ANSWER, read one way (moved out of country-setup.js, CMP-13, so lib/entity-header can use the same reader without loading the whole setup).
 * OWNS      SCHEMES (the registration schemes a shop can state) · taxFactsOf(taxReg, number, flags) · taxStandingOn · inputCreditOf · registrationWord (the readers of the registrationOf answer)
 * CALLED BY lib/country-setup.js (profile, save, registrationOf's callers) · lib/entity-header.js (the GST-registration trade check)
 * FLOW      entity_governance.tax_registration + the tax number + policy_flags -> { registered: true | false | null, number, scheme }
 * CARD      28-platform-and-operations/country-setup
 */
const SCHEMES = ['regular', 'composition'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** the tax facts as the step reads them: registered is true (a number, or the owner said so), false (ONLY the owner's explicit "not registered") or null (unknown, never assumed false) */
function taxFactsOf(taxReg, number, flags, numberRegisters) {
  const numberCounts = !!number && numberRegisters !== false; /* A-F-14: an ABN is a business number, not a GST registration */
  const held = flags && typeof flags === 'object' ? flags : {}; /* TAX01-14: no flags at all is no flag, not a throw */
  const flagged = held.gst_registration ? String(held.gst_registration).toLowerCase() : null;
  const scheme = (taxReg && taxReg.scheme) || flagged;
  /* TAX01-14: the flag 'unregistered' IS the owner's explicit no (country-setup.flagOf_ writes it only for one) — read as registrationOf reads it, so the two readers never disagree */
  if (String(scheme || '').toLowerCase() === 'unregistered') return { registered: false, number, scheme: null };
  return withRegisteredOn(taxReg, { registered: registeredOf(taxReg, numberCounts), number, scheme: schemeOf(scheme, numberCounts) });
}
/** SET-87: the day the registration began, kept only for a registered shop and only when the owner said it as a day */
function withRegisteredOn(taxReg, facts) {
  const day = String((taxReg && taxReg.registered_on) || '');
  return facts.registered === true && ISO_DAY.test(day) ? Object.assign(facts, { registered_on: day }) : facts;
}
/** the owner's explicit yes/no wins; else a number that counts says registered; else unknown (never assumed false) */
function registeredOf(taxReg, numberCounts) {
  if (taxReg && typeof taxReg.registered === 'boolean') return taxReg.registered;
  return numberCounts ? true : null;
}
/** a known scheme as given; else 'regular' under a number that counts; else unknown */
function schemeOf(scheme, numberCounts) {
  if (scheme && SCHEMES.indexOf(scheme) >= 0) return scheme;
  return numberCounts ? 'regular' : null;
}

/**
 * A-F-14 · numberRegisters(country) → does typing the shop's tax number MAKE it registered for the tax? A GSTIN or a TRN IS the registration; an
 * Australian ABN is the BUSINESS number — a shop under A$75,000 has one and charges no GST — so the number alone says nothing about registration.
 * Read from the pack's own `taxId.registers` (the pack decides; no country is named here; AU says false since engines v1.102.0).
 */
function numberRegisters(country) {
  if (!country) return true;
  let pack = null;
  try {
    pack = require('./regulation').packFor(String(country).toUpperCase());
  } catch (e) {
    require('./logger').fellBack('tax-facts: no pack for the country — a number is read as a registration', e, 'debug');
    return true; /* no pack: the old reading (a number is a registration) stands */
  }
  if (!pack) return true;
  if (pack.taxId && pack.taxId.registers === false) return false; /* engines v1.102.0: the AU pack says it itself */
  return true;
}

/**
 * TAX01-3 · schemesOf(country) → the registration schemes the country's PACK offers (tax.registrationForm.schemes: India regular · composition, AU and AE regular). No country is named
 * here. A country with no pack (or a pack that does not say) keeps the global list, as before: nothing is refused on a rule nobody wrote.
 */
function schemesOf(country) {
  let pack = null;
  try {
    pack = country ? require('./regulation').packFor(String(country).toUpperCase()) : null;
  } catch (e) {
    require('./logger').fellBack('tax-facts: no pack for the country — the global scheme list stands', e, 'debug');
  }
  const form = pack && pack.tax && pack.tax.registrationForm;
  return form && Array.isArray(form.schemes) && form.schemes.length ? form.schemes.slice() : SCHEMES;
}

/**
 * taxNumberOf(column, setupNumber) -> the shop's tax number (ABN · GST/IRD · GSTIN · TRN), ONE reader for every home (W-04, 5 Dec 2026).
 * The home is identities.gstn (Settings > Your business and Country setup both write it). The setup answer's own `number` is a COPY: it is read
 * only for a shop whose column was never filled by a write that also kept the copy (never: save writes both), so a cleared column stays cleared
 * and the stale copy never brings a number back. The vault's Business identity tag is DISPLAY only (displayTaxNumberOf) and never decides registration.
 */
function taxNumberOf(column) {
  const held = String(column == null ? '' : column).trim();
  return held || null;
}
/** the number to SHOW (Trade ready tick, Your identity, the bill party): the column first, then the vault row; never used to decide registered */
function displayTaxNumberOf(column, vaultTag) {
  return taxNumberOf(column) || String(vaultTag == null ? '' : vaultTag).trim() || null;
}
/* the two readers of a registrationOf answer (moved here from country-setup.js, which still exports them: its size row) */
/**
 * inputCreditOf(answer) → may this shop claim the input tax on its purchases: true for 'regular', false for 'composition' and 'unregistered', null while nobody has said ('unknown',
 * or anything that is not one of the four words, such as the null of a shop before b299). Read from the ONE registration answer (registrationOf), by purchase posting
 * (books-hooks.withBuyerCredit) and by the GET answer's tax.input_credit, so the two cannot disagree. No country is named here.
 */
function inputCreditOf(answer) {
  const claims = taxStandingOn({ answer }).claims;
  return claims === 'unknown' ? null : claims === 'yes';
}
/**
 * FIN-208 · taxStandingOn({ answer }) → { collects, claims, ask }: does this shop collect the tax, may it claim it — each 'yes' | 'no' | 'unknown', never read the other way.
 * regular: yes / yes · composition, unregistered: no / no · anything else: unknown / unknown. `ask` is true only for 'unknown' (nobody said): a posting that hangs on it posts nothing and asks.
 * A shop before b299 has no place to keep an answer (answer null): unknown, and not asked, as before. The day the registration began is not read here yet.
 */
function taxStandingOn({ answer }) {
  const word = answer === 'regular' ? 'yes' : answer === 'composition' || answer === 'unregistered' ? 'no' : 'unknown';
  return { collects: word, claims: word, ask: answer === 'unknown' };
}
/** did the owner answer "not registered"? Composition is registered and claims nothing, so it is not this */
const saidNotRegistered = (answer) => answer === 'unregistered';
/**
 * registrationWord(answer, scheme) → the word a party or a till snapshot carries for its registration (tax-lines.partyOf RegType, the counter's
 * shop.reg_type): 'unknown' · 'unregistered' · 'composition' as answered; 'regular' (or null, before b299 nothing could be said) keeps the scheme
 * flag as stated (sez, regular …), 'regular' when none — a flag nobody set is a scheme, not a registration. ONE rule, read by both (CTR-170).
 */
function registrationWord(answer, scheme) {
  return answer && answer !== 'regular' ? answer : String(scheme || 'regular');
}
module.exports = { SCHEMES, taxFactsOf, numberRegisters, schemesOf, taxNumberOf, displayTaxNumberOf, inputCreditOf, taxStandingOn, saidNotRegistered, registrationWord };
