'use strict';
/**
 * lib/country-setup-missing.js — W-28 (Walk 2 Dec 2026): THE ONE RULE for "what must be answered before the books switch on", read from the country's pack.
 * OWNER     cb-country
 * RISK      money
 * OWNS      missingOf(profile) → [{ field, label }] — every required answer a shop has not given; switchOnRefusal(profile) → the 422 COUNTRY_SETUP_PENDING error carrying it
 * CALLED BY lib/country-setup.js (gateSwitchOn) → routes/books.js POST /enable; the web two-step card reads `missing[].field`
 * FLOW      profile() (zones · timezone · tax.registered · asks · asked) → missingOf → gateSwitchOn → 422 { code: COUNTRY_SETUP_PENDING, missing: [{ field, label }] }
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * Field ids are STABLE (FIELDS.md · ERROR-CODES.md): `timezone` (the pack names several zones and none is held) · `tax_registration` (registered yes/no unanswered) ·
 * then the pack's own required asks by key (`period`, `basis`). One pack, one rule: India's one zone and one basis ask nothing, Australia's eleven zones and its BAS period and basis ask all of it.
 */
/** the labels of the two fixed fields */
const WORDS = { timezone: 'Time zone', tax_registration: 'Tax registration' };

function missingOf(profile) {
  const p = profile || {};
  const out = [];
  const zones = Array.isArray(p.zones) ? p.zones : [];
  if (zones.length > 1 && zones.indexOf(p.timezone) < 0) out.push({ field: 'timezone', label: WORDS.timezone });
  if (p.tax && p.tax.registered == null) out.push({ field: 'tax_registration', label: WORDS.tax_registration });
  const asks = Array.isArray(p.asks) ? p.asks : [];
  const held = p.asked || {};
  for (const q of asks) if (q.required && held[q.key] == null) out.push({ field: q.key, label: q.label });
  return out;
}
/** the refusal: the same code the gate uses, the sentence naming the fields, `missing` the ids a screen asks for */
function switchOnRefusal(profile) {
  const missing = missingOf(profile);
  if (!missing.length) return null;
  const e = new Error('Answer these before the books switch on: ' + missing.map((m) => m.label.toLowerCase()).join(', ') + '. Open Country setup.');
  Object.assign(e, { refused: true, status: 422, code: 'COUNTRY_SETUP_PENDING', say: e.message, missing });
  return e;
}
module.exports = { missingOf, switchOnRefusal };
