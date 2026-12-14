'use strict';
/**
 * lib/country-setup-missing.js — W-28 (Walk 2 Dec 2026): THE ONE RULE for "what must be answered before the books switch on", read from the country's pack.
 * OWNER     cb-country
 * RISK      money
 * OWNS      missingOf(profile) → [{ field, label }] — every required answer a shop has not given; switchOnRefusal(profile) → the 422 COUNTRY_SETUP_PENDING error carrying it; requireAnswers(handle, entity) → throws it
 * CALLED BY routes/books.js POST /enable (after the country gate); the web two-step card reads `missing[].field`
 * FLOW      country-setup.profile() (zones · timezone · tax.registered · asks · asked) → missingOf → requireAnswers → 422 { code: COUNTRY_SETUP_PENDING, missing: [{ field, label }] }
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * Field ids are STABLE (FIELDS.md · ERROR-CODES.md): `timezone` (the pack names several zones and none is held) · `tax_registration` (registered yes/no unanswered) ·
 * then the pack's own required asks by key (`period`, `basis`). One pack, one rule: India's one zone and one basis ask nothing, Australia's eleven zones and its BAS period and basis ask all of it.
 */
const log = require('./logger');

const FIXED_LABELS = { timezone: 'Time zone', tax_registration: 'Tax registration' };

/** does the pack name several zones and the shop holds none of them */
function zoneMissing(setup) {
  const zones = Array.isArray(setup.zones) ? setup.zones : [];
  return zones.length > 1 && zones.indexOf(setup.timezone) < 0;
}
/** the pack's required asks the shop has not answered, as { field, label } */
function asksMissing(setup) {
  const answered = setup.asked || {};
  const asks = Array.isArray(setup.asks) ? setup.asks : [];
  return asks.filter((question) => question.required && answered[question.key] == null).map((question) => ({ field: question.key, label: question.label }));
}
/** every required answer the shop has not given, in the order the setup screen asks them */
function missingOf(setup) {
  const held = setup || {};
  const out = [];
  if (zoneMissing(held)) out.push({ field: 'timezone', label: FIXED_LABELS.timezone });
  if (held.tax && held.tax.registered == null) out.push({ field: 'tax_registration', label: FIXED_LABELS.tax_registration });
  return out.concat(asksMissing(held));
}
/** the refusal naming the fields (the same code the gate uses; `missing` carries the stable ids a screen asks for), or null when nothing is missing */
function switchOnRefusal(setup) {
  const missing = missingOf(setup);
  if (!missing.length) return null;
  const refusal = new Error('Answer these before the books switch on: ' + missing.map((item) => item.label.toLowerCase()).join(', ') + '. Open Country setup.');
  return Object.assign(refusal, { refused: true, status: 422, code: 'COUNTRY_SETUP_PENDING', say: refusal.message, missing });
}
/** are this shop's books already on? an unread answer is "not known", never "on" (the question is then asked) */
async function switchedOn(handle, entity) {
  try {
    const held = await require('./books').settingOf(handle, entity); /* the shop's own row, read fresh (no cached answer) */
    return !!(held && held.enabled);
  } catch (failure) {
    log.fellBack('country-setup-missing switchedOn: the switch was not read - asked as if off', failure, 'debug');
    return false;
  }
}
/**
 * requireAnswers(handle, entity): asked after the country gate, at the switch only — a shop already on is not locked out by a question added later.
 * A profile read that throws leaves the switch open for this call, as the gate does (a blip is no evidence about a shop).
 */
async function requireAnswers(handle, entity) {
  if (await switchedOn(handle, entity)) return null; /* a repeated press on a shop whose books are already on: a question added later never locks it out */
  let setup;
  try {
    setup = await require('./country-setup').profile(handle, entity, { constitution: false });
  } catch (failure) {
    log.fellBack('country-setup-missing requireAnswers: profile unread - the switch stays open for this call', failure, 'debug');
    return null;
  }
  const refusal = switchOnRefusal(setup);
  if (refusal) throw refusal;
  return null;
}
module.exports = { missingOf, switchOnRefusal, requireAnswers };
