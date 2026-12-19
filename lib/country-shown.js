/**
 * lib/country-shown.js — THE ONE LIST OF COUNTRIES A REGISTRANT MAY CHOOSE, AND EVERY DOOR THAT JUDGES A CHOICE AGAINST IT (REQ-COUNTRY-FIRST, the owner 30 Nov 2026).
 * ID        FIELD-OFFERED-COUNTRIES
 * OWNER     cb-country
 * RISK      plain
 * OWNS      offeredIn (registered packs ∩ govresolve.COUNTRY_SHOWN ∩ the installation's envelope) · mayTake · refusalAtRegister (NO_COUNTRY_PACK | COUNTRY_NOT_OFFERED, 422) · chosenOffer · offerAtRegister (a guessed or installation country is stored only if mayTake) · guessCountryFor (verify's blank-fill, same gate) ·
 *           setupCountries (the Country setup step's list) · offerRefusal / saveRefusal (PUT /country-setup) · countryGate (the middleware in front of POST /register)
 * CALLED BY lib/country-setup.js (atSignup · profile · save · acceptAtSignup) · routes/entities.js (POST /register) · routes/signin.js (verify's guess) · tests/country-shown.test.cjs
 * FLOW      govresolve.COUNTRY_SHOWN ──▶ offeredIn ──▶ country-setup.atSignup().countries ──▶ GET /entities/constitutions · the register gate · the setup step · save()
 * CARD      19-onboarding-and-shop-setup/register-a-business-and-verify
 * A shop already registered in a hidden country is never re-judged here: the books gate reads the pack, never this list.
 */
'use strict';
const regulation = require('./regulation');
const setup = () => require('./country-setup'); /* lazy: country-setup calls back into this module */
const ISO2 = /^[A-Z]{2}$/;
const countries = () => setup().countries();
const atSignup = () => setup().atSignup();
const nameOf = (code) => setup().nameOf(code);
const offerOf = (guess, at) => setup().offerOf(guess, at);
const guessOf = (context) => setup().guessOf(context);
const currencyLockRefusal = (handle, entity, code, opt) => setup().currencyLockRefusal(handle, entity, code, opt);


/** may(country, at) → true when a registrant may take this country here: a registered pack, SHOWN, inside the envelope (at.countries is atSignup's one list) */
function mayTake(country, at) {
  return !!(country && at && at.countries.some((item) => item.code === country));
}
/**
 * offeredIn(allowed) → the ONE list of countries a registrant may choose (REQ-COUNTRY-FIRST 5.1, FIELD-OFFERED-COUNTRIES): registered packs ∩ the SHOWN register
 * (govresolve.COUNTRY_SHOWN, absent = hidden) ∩ the installation's envelope (allowed: ISO-2 list, null = no narrowing). Every door reads it through atSignup.
 */
function offeredIn(allowed) {
  const shown = require('./govresolve').countryShown;
  return countries().filter((item) => shown(item.code) && (!allowed || allowed.indexOf(item.code) >= 0));
}
/**
 * refusalAtRegister(country, at) → null when the registrant may take the country they CHOSE, else { status: 422, code, title, message } (REQ-COUNTRY-FIRST 5.4;
 * fail loud, never silent, never turned into India). ONE verdict for the register door: junk or a country with no pack → NO_COUNTRY_PACK; a real pack that the
 * governance register does not show (or the installation's envelope leaves out) → COUNTRY_NOT_OFFERED. A shop already registered is never judged here.
 */
function refusalAtRegister(country, at) {
  const code = String(country || '').trim().toUpperCase();
  if (mayTake(code, at)) return null;
  if (!ISO2.test(code) || !regulation.packFor(code)) {
    return { status: 422, code: 'NO_COUNTRY_PACK', title: 'Country not available yet', message: 'We do not have that country yet. Pick a country from the list.' };
  }
  return { status: 422, code: 'COUNTRY_NOT_OFFERED', title: 'Country not open yet', message: nameOf(code) + ' is not open for new businesses yet. Pick a country from the list.' };
}
/**
 * chosenOffer(guess, country, at) → the guess-shaped answer registration STORES when the registrant CHOSE a country from the list: that country, its pack's money,
 * a zone of its own; its source says "you chose it", never "this ChitBridge runs in" (offerOf's installation words). Caller has passed refusalAtRegister.
 */
function chosenOffer(guess, country, at) {
  const code = String(country).trim().toUpperCase();
  const row = offerOf(guess, { installation: { country: code }, timezone: at && at.timezone });
  return Object.assign({}, row, { source: Object.assign({}, row.source, { country: 'you chose it at sign-up' }), by: 'chosen' });
}
/**
 * offerAtRegister(context, chosen, at) → what registration STORES: the chosen country's offer when one was chosen (refusalAtRegister has passed it), else offerOf's
 * (installation country, else the browser's guess) — but ONLY when that country is one this registrant may take (mayTake: pack ∩ SHOWN ∩ envelope). A guessed or
 * installation country that fails the gate is NOT stored (null: country NULL, Country setup asks) — never a hidden country by the back door, never silently
 * another (Athi 5 Dec: an NZ guess on a box with no stated country registered an NZ shop while NZ was closed; guessCountryFor is the same rule at verify).
 */
function offerAtRegister(context, chosen, at) {
  const code = String(chosen === undefined || chosen === null ? '' : chosen).trim();
  const guess = guessOf(context);
  if (code) return chosenOffer(guess, code, at);
  const offer = offerOf(guess, at);
  return offer && offer.country && !mayTake(offer.country, at) ? null : offer;
}
/** guessCountryFor(code, at) → the ISO-2 guess verify may store into a BLANK country (routes/signin.js COALESCE), else null: the same mayTake gate as register, so no door stores a country the gate refuses */
const guessCountryFor = (code, at) => (code && mayTake(String(code).toUpperCase(), at) ? String(code).toUpperCase() : null);
/**
 * guessBasics(ctx) → { cc, cur, tz } the browser's guess that verify may store into BLANK columns (routes/signin.js COALESCE): the country only when mayTake (guessCountryFor);
 * a refused country guess takes its money and zone with it (never NZD on a shop with no country); the money is an active ISO 4217 (CUR-1b); the zone an IANA name, never free text.
 */
async function guessBasics(ctx) {
  const guessed = /^[A-Za-z]{2}$/.test(String(ctx.country || '')) ? String(ctx.country).toUpperCase() : null;
  const cc = guessed ? guessCountryFor(guessed, await atSignup()) : null;
  if (guessed && !cc) return { cc: null, cur: null, tz: null };
  const tz = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(String(ctx.timezone || '')) ? String(ctx.timezone) : null;
  return { cc, cur: require('./country-setup').activeCurrency(ctx.currency_code), tz };
}
/**
 * setupCountries(own, opt) → the countries the Country setup step offers (REQ-COUNTRY-FIRST 5.5): the SAME one list sign-up reads (offeredIn through atSignup),
 * plus the shop's OWN country when it has a pack (a shop in a now-hidden country still sees, and may re-save, its own). The gate's read (opt.constitution === false)
 * paints nothing, so it keeps the plain pack list and spends no installation read.
 */
async function setupCountries(own, opt) {
  if (opt && opt.constitution === false) return countries();
  const listed = (await atSignup()).countries;
  const mine = countries().filter((item) => item.code === own && !listed.some((row) => row.code === own));
  return listed.concat(mine);
}
/** offerRefusal(country, current, at) → null when the country is the shop's own stored one (never re-judged) or may be taken; else refusalAtRegister's refusal. Pure. */
function offerRefusal(country, current, at) {
  const own = current && current.country && current.country.code;
  return own === country ? null : refusalAtRegister(country, at);
}
/**
 * saveRefusal(handle, entity, draft, current) → the first refusal save() owes before it writes (REQ-COUNTRY-FIRST 5.4): a country outside the one list that is not the
 * shop's own stored country (NO_COUNTRY_PACK · COUNTRY_NOT_OFFERED, 422, the register door's sentences), else the currency lock (SET-80). A stored country is never re-judged.
 */
async function saveRefusal(handle, entity, draft, current) {
  const no = offerRefusal(draft.country, current, await atSignup());
  return no || currencyLockRefusal(handle, entity, draft.currency, { country: draft.country, cur: current });
}
/** the first refusal save() owes: the country / currency refusal, else the year-lock refusal the caller read (null when none) */
async function firstSaveRefusal(handle, entity, draft, current, yearLock) {
  return (await saveRefusal(handle, entity, draft, current)) || yearLock || null;
}
/**
 * ⭐ REQ-COUNTRY-FIRST 5.4 · the gate in front of POST /register: a country the registrant CHOSE (body.country, from the list GET /constitutions gave) is judged by the
 * ONE gate (refusalAtRegister) BEFORE anything is created. A hidden or pack-less country is refused 422 in a sentence — never stored, never turned into the installation's.
 * No country in the body = unchanged (until the web's step 2 requires one); the browser's guess (context.country) is only a suggestion and is never refused.
 */
const countryGate = Object.assign(
  async (req, res, next) => {
    const { problem } = require('./problem');
    const contract = require('./entities-contract');
    try {
      const chosen = String((req.body && req.body.country) === undefined || (req.body && req.body.country) === null ? '' : req.body.country).trim();
      if (!chosen || (req.body && req.body.mode === 'login')) return next();
      const refusal = refusalAtRegister(chosen, await atSignup());
      return refusal ? problem(req, res, { status: refusal.status, ...contract.words.countryRefused(refusal) }) : next();
    } catch (err) {
      return problem(req, res, contract.failed(err, req, 'Registration failed'));
    }
  },
  { addsStatuses: [422] }
);

module.exports = { offeredIn, mayTake, refusalAtRegister, chosenOffer, offerAtRegister, guessCountryFor, guessBasics, setupCountries, offerRefusal, saveRefusal, firstSaveRefusal, countryGate };
