/**
 * country-setup-signup.js — the sign-up side of country setup: the browser's guess, what registration OFFERS, the country the registrant ACCEPTED.
 * OWNER     cb-settings
 * RISK      money
 * OWNS      guessOf · atSignup · offerOf · sourceOf · offered · stampAtSignup · recordAcceptance · acceptAtSignup (and the small readers each one uses), ISO2 · SOURCES · RUNS_IN
 * CALLED BY lib/country-setup.js (re-exports them; every caller keeps requiring country-setup); it reaches back to its parent only inside a call, never at load
 * FLOW      browser context ──▶ guessOf ──▶ offerOf (+ atSignup, the installation's own country) ──▶ acceptAtSignup ──▶ stampAtSignup ──▶ country-setup.save()
 * CARD      19-onboarding-and-shop-setup/register-a-business-and-verify
 * Moved out of country-setup.js (its size row), split into small readers; no rule changed.
 */
'use strict';
const log = require('./logger');
const regulation = require('./regulation');
const ISO2 = /^[A-Z]{2}$/;
const SOURCES = ['installation', 'browser', 'chosen'];
/** the words beside an installation's own country: offerOf, acceptAtSignup and the register panel's row say it the same way (STD2) */
const RUNS_IN = (name) => 'this ChitBridge runs in ' + name;
/** a parent's function by name, called at call time (country-setup requires this file at load, so this file never requires it at load) */
const parentFn = (name) => (...args) => require('./country-setup')[name](...args);
const [profile, save, forget, isConstituted, migrated, nameOf, zonesOf, activeCurrency, installationKey, zoneOk] = ['profile', 'save', 'forget', 'isConstituted', 'migrated', 'nameOf', 'zonesOf', 'activeCurrency', 'installationKey', 'zoneOk'].map(parentFn);
/**
 * ⭐ guessOf(ctx) → { country, currency, timezone, source } — the browser's guess (CBGov.payload, M196) as registration STORES it, so a shop the
 * owner was shown as another country is never stored as India. null = no guess → identities.country NULL (no default since b376, GOV-AU1).
 * The SOURCE words are the server's, from the evidence, never the browser's label: the country is "your time zone" only when the zone sent
 * names that country (govcontext's own ZONES map — one rule), else "the language your browser reports"; the zone is "your device clock";
 * the currency is "the usual currency in <country>" only when it is that pack's money. Nothing guessed → nothing labelled.
 * Flow step: Onboarding · Register (docs/process/flows.json).
 */
function guessOf(ctx) {
  const context = ctx && typeof ctx === 'object' ? ctx : null;
  if (!context) return null;
  const country = ISO2.test(String(context.country || '').toUpperCase()) ? String(context.country).toUpperCase() : null;
  const currency = activeCurrency(context.currency_code);
  const timezone = deviceZoneOf_(context.timezone);
  if (!country && !currency && !timezone) return null;
  return { country, currency, timezone, source: guessSourceOf_(country, currency, timezone) };
}
/** the device's IANA zone when it is shaped like one and the platform knows it, else null */
function deviceZoneOf_(typed) {
  const zone = String(typed || '');
  return /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(zone) && zoneOk(zone) ? zone : null;
}
/** where a guessed country came from: the device zone when it names that country, else the browser's language */
function guessCountryWords_(country, timezone) {
  const fromZone = !!timezone && !!globalThis.CBGov && globalThis.CBGov.regionFromZone(timezone) === country;
  return fromZone ? 'your time zone' : 'the language your browser reports';
}
/** the words naming where each guessed value came from; nothing guessed, nothing labelled */
function guessSourceOf_(country, currency, timezone) {
  if (!globalThis.CBGov) require('./govcontext.browser.js');
  const source = {};
  if (country) source.country = guessCountryWords_(country, timezone);
  const pack = country ? regulation.packFor(country) : null;
  if (currency) source.currency = pack && pack.currency === currency ? 'the usual currency in ' + nameOf(country) : 'your browser';
  if (timezone) source.timezone = 'your device clock';
  return source;
}
/** the installation's governance from the ONE cascade, or null when it cannot be read (said in the log, never silent) */
async function installationRead_(key) {
  try {
    return await require('./govresolve').resolveInstallationGovernance(key);
  } catch (e) {
    /* STD2: never silent — the panel then states no installation country and shows the browser's guess, which is what the person sees */
    require('./logger').warn('country-setup.atSignup: installation unread — the register panel offers no stated country', { key, why: String(e && e.message) });
    return null;
  }
}
/** the countries the installation allows (ISO-2, upper-cased), null = every registered pack */
function allowedCountriesOf_(installationGov) {
  const list = installationGov && installationGov.allowed && installationGov.allowed.countries;
  return Array.isArray(list) && list.length ? list.map((item) => String(item).toUpperCase()) : null;
}
/** the installation's zone: its own row's when it is one of the stated country's pack zones, else the basics' (the pack is the authority on its country's zones) */
function installationZoneOf_(installationGov, country) {
  const rowZone = installationGov && installationGov.installation && installationGov.installation.timezone;
  const packZones = country ? zonesOf(regulation.packFor(country)) : [];
  if (rowZone && packZones.indexOf(rowZone) >= 0) return rowZone;
  return (installationGov && installationGov.basics && installationGov.basics.timezone) || null;
}
/**
 * atSignup() → { installation: { key, country, name, fallback }, allowed: [ISO-2] | null, countries: [pack rows] } — what the register panel
 * paints, read from the ONE cascade (govresolve.resolveInstallationGovernance, cached a minute). `countries` is exactly the packs a registrant
 * may choose (allowed ∩ registered). Never throws: an unreadable installation answers country null (the panel then shows the browser's guess).
 */
async function atSignup() {
  const key = installationKey();
  const installationGov = await installationRead_(key);
  const country = (installationGov && installationGov.basics && installationGov.basics.country) || null;
  const allowed = allowedCountriesOf_(installationGov);
  const list = require('./country-shown').offeredIn(allowed);
  /* the installation's own zone — the zone a several-zone country falls back to when the device's is not one of its own. ⚠️ The ROW's zone when it
     is one of the stated country's pack zones: base's `allowed.timezones` (b74) lists IN/US/MX/UK zones only, and bounded() would swap an
     Australian spin's Australia/Sydney for Asia/Kolkata (custodian finding, GOV-SPIN) — the pack is the authority on its own country's zones. */
  const timezone = installationZoneOf_(installationGov, country);
  return { installation: { key, country, name: nameOf(country), fallback: !!(installationGov && installationGov.fallback) }, allowed, countries: list, timezone };
}
/** the zone an offered country stores: the device's when it is one of the pack's, else the pack's one zone, else the installation's when it is the pack's, else the device's for a pack naming none, else none */
function offerZone_(zones, devZone, instZone) {
  if (devZone && zones.indexOf(devZone) >= 0) return devZone;
  if (zones.length === 1) return zones[0];
  if (instZone && zones.indexOf(instZone) >= 0) return instZone;
  return zones.length ? null : devZone || null;
}
/** the offered country's money: the pack's, else the browser's when it guessed that same country, else none */
function offerCurrency_(pack, guess, stated) {
  if (pack && pack.currency) return pack.currency;
  return (guess && guess.country === stated ? guess.currency : null) || null;
}
/** the words Country setup paints beside each offered value: the installation's country, the pack's money, the device's clock or the pack's zone */
function offerSourceOf_(name, currency, timezone, devZone) {
  const source = { country: RUNS_IN(name) };
  if (currency) source.currency = 'the usual currency in ' + name;
  if (timezone) source.timezone = timezone === devZone ? 'your device clock' : 'the ' + name + ' pack';
  return source;
}
/**
 * offerOf(guess, at) → the guess-shaped answer registration STORES (registerNew, in place of guessOf's): { country, currency, timezone, source, by }.
 * The installation's stated country wins over the browser's; its money is that pack's; the device's zone is kept only when it is one of the
 * pack's (else the pack's one zone, else the installation's own when it is the pack's, else none — Country setup asks). No installation
 * country → the browser's guess unchanged (by 'browser'), or null. The words in `source` are what Country setup paints beside each value.
 */
function offerOf(guess, at) {
  const stated = at && at.installation && at.installation.country;
  if (!stated) return guess ? Object.assign({}, guess, { by: guess.country ? 'browser' : null }) : null;
  const pack = regulation.packFor(stated),
    zones = zonesOf(pack),
    name = nameOf(stated);
  const devZone = guess && guess.timezone;
  const timezone = offerZone_(zones, devZone, at.timezone);
  const currency = offerCurrency_(pack, guess, stated);
  return { country: stated, currency, timezone, source: offerSourceOf_(name, currency, timezone, devZone), by: 'installation' };
}
/**
 * sourceOf(country, at, zone) → the source code the server RECORDS for a country taken at sign-up — 'installation' (this ChitBridge states it) ·
 * 'browser' (the device zone's country, M196) · 'chosen'. ONE rule: acceptAtSignup records it, offered() shows it before the tick (STD2).
 */
function sourceOf(country, at, zone) {
  if (!globalThis.CBGov) require('./govcontext.browser.js');
  const zoneCountry = globalThis.CBGov && zone ? globalThis.CBGov.regionFromZone(String(zone)) : '';
  return country === (at && at.installation && at.installation.country) ? 'installation' : country === zoneCountry ? 'browser' : 'chosen';
}
/**
 * offered(at, zone) → at.countries, each row with `offer { timezone, from, source }` — the zone the server WILL store if this country is accepted
 * (offerOf's rule, the device zone first) and the source it will record (sourceOf). The register panel paints these; it computes nothing (STD2,
 * was register-form regZoneFor / regSourceOf). zone = the device's IANA zone (GET /entities/constitutions?tz=); an unknown zone counts as none.
 */
function offered(at, zone) {
  const timezone = zone && zoneOk(String(zone)) ? String(zone) : null;
  return (at.countries || []).map((item) => {
    const offerRow = offerOf({ country: null, currency: null, timezone: timezone }, { installation: { country: item.code }, timezone: at.timezone });
    return Object.assign({}, item, { offer: { timezone: offerRow.timezone || null, from: offerRow.source.timezone || null, source: sourceOf(item.code, at, timezone) } });
  });
}
/** the sign-up's body for save(): the setup as the pack derived it, with the accepted words; a kept number with no registered answer sends no tax key */
function signupBody_(setup, source) {
  return { country: setup.country.code, currency: setup.currency, fy_start_month: setup.fy_start_month, ...(setup.tax && setup.tax.registered == null && setup.tax.number ? {} : { tax: setup.tax }), timezone: setup.timezone, source }; /* TAX01-11 (1128): a kept number with no registered answer is left unsent (no tax key: the held answer is untouched; A-F-14) */
}
/** say in the log why a sign-up was left unstamped (the step then asks) */
function noteUnstamped_(refusal) {
  log.fellBack('country-setup stampAtSignup: refused (' + ((refusal && refusal.code) || 'error') + ') — left unstamped, the step asks', refusal || new Error('unstamped'), 'info');
}
/**
 * stampAtSignup(h, identity) — SET-38 (walk R6): the registrant ACCEPTED the country, money and zone they were shown (reg-agree), so Country
 * setup is done and Accounts open. Stamps through the ONE writer (save(): identities · entity_governance · country_setup_at), never a second
 * UPDATE. The country stays changeable until the constitution is fixed (save's own rule, DECISIONS 2026-10-13) — the stamp locks nothing.
 * What the pack cannot answer yet (no money, no year, a multi-zone country with no zone, a number that fails its check) is left unstamped:
 * the step then ASKS, as before. In a savepoint — a refusal never costs the sign-up. → true when stamped.
 */
async function stampAtSignup(handle, identity, words) {
  const setup = await profile(handle, identity, { constitution: false });
  if (setup.done) return false;
  if (!setup.country.code || !setup.currency || !setup.fy_start_month) {
    log.fellBack('country-setup stampAtSignup: the pack gave no country, money or year — left unstamped, the step asks', new Error('COUNTRY_SETUP_UNANSWERED'), 'info');
    return false;
  }
  /* what the owner accepted carries the same words on money and year, so the step reads "you accepted it", not "what you set" (tax stays "not set yet") */
  const source = Object.assign({ currency: words, fy_start_month: words }, setup.source);
  /* ⭐ tax: the sign-up never answers "are you registered?" — the owner does. profile() gives registered null (unknown) unless a number or an earlier answer exists, clean() keeps null, and save() stores SQL NULL, never { registered: false }. "Not registered" is stored only from the owner's explicit choice in the step. */
  const body = signupBody_(setup, source);
  let refusal = null;
  const stamped = await require('../db').trySavepoint(
    handle,
    async () => {
      try {
        await save(handle, identity, body, 'registration');
      } catch (failure) {
        refusal = failure;
        throw failure;
      }
      return true;
    },
    false
  );
  if (!stamped) noteUnstamped_(refusal);
  return stamped;
}
/** the accepted country's words onto setup_source (only while the step is not done), then the stamp — b299's key, the one writer */
async function recordAcceptance(handle, identity, words) {
  if (!(await migrated())) return;
  await handle.query(
    `UPDATE entity_governance SET setup_source = COALESCE(setup_source, '{}'::jsonb) || jsonb_build_object('country', $2::text)
                    WHERE entity_id = $1 AND country_setup_at IS NULL`,
    [identity, words]
  );
  await stampAtSignup(handle, identity, words);
}
/** the ISO-2 country the register panel sent, when its source is a known one and the installation lets it be taken; else null */
function acceptableCountry_(ctx, at) {
  const want = ISO2.test(String((ctx && ctx.country) || '').toUpperCase()) ? String(ctx.country).toUpperCase() : null;
  const known = !!ctx && SOURCES.indexOf(String(ctx.country_source || '')) >= 0;
  return want && known && require('./country-shown').mayTake(want, at) ? want : null;
}
/** the words recorded beside an accepted country, by the source the server decided */
function acceptedWords_(source, want) {
  if (source === 'installation') return RUNS_IN(nameOf(want));
  return source === 'browser' ? 'your time zone' : 'you chose it at sign-up';
}
/** move a shop that holds nothing to the accepted country (money and zone re-derived as offerOf says); false when the step is done or the shop is constituted */
async function moveCountry_(db, identity, want, at, id) {
  const done = (await migrated())
    ? ((await db.query(`SELECT country_setup_at FROM entity_governance WHERE entity_id = $1`, [identity])).rows[0] || {}).country_setup_at
    : null;
  if (done || (await isConstituted(db, identity))) return false;
  const offerRow = offerOf({ country: null, currency: null, timezone: id.timezone || null }, { installation: { country: want }, timezone: at.timezone });
  await db.query(`UPDATE identities SET country = $2, currency_code = COALESCE($3, currency_code), timezone = $4 WHERE identity_id = $1`, [identity, want, offerRow.currency, offerRow.timezone]);
  forget(identity);
  return true;
}
/**
 * acceptAtSignup(identity, ctx, at) — the country the registrant ACCEPTED with reg-agree (verify, routes/signin.js). ctx: the register panel's
 * payload { country, country_source }. → { country, source } to record, or null when nothing acceptable was sent (then nothing changes).
 *   · the source is the SERVER's call from the facts, never the page's label: the installation's own country is 'installation'; the device's
 *     zone country is 'browser'; anything else allowed is 'chosen'. A country outside the envelope is refused (null) — the offer stands.
 *   · the stored country MOVES only when it differs, only while Country setup is not done, and only while the shop holds nothing
 *     (isConstituted) — a sign-in can never re-country a trading shop. Moving re-derives the money (the pack's) and the zone (kept if the
 *     pack's, else its one zone, else none), the same rule as offerOf. h = a withEntity handle.
 */
async function acceptAtSignup(db, identity, ctx, at) {
  const want = acceptableCountry_(ctx, at);
  if (!want) return null;
  const source = sourceOf(want, at, ctx.timezone);
  const id = (await db.query(`SELECT country, timezone FROM identities WHERE identity_id = $1`, [identity])).rows[0] || {};
  if (String(id.country || '').toUpperCase() !== want && !(await moveCountry_(db, identity, want, at, id))) return null;
  const words = acceptedWords_(source, want);
  await recordAcceptance(db, identity, words);
  return { country: want, source };
}
module.exports = { ISO2, SOURCES, RUNS_IN, guessOf, atSignup, offerOf, offered, sourceOf, stampAtSignup, acceptAtSignup };
