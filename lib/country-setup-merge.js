/**
 * country-setup-merge.js — the tax answer of a country-setup save as a MERGE-PATCH (SET-86; a part of country-setup.js, split out to keep its size row).
 * OWNER     cb-settings (the setup answers) with cb-accounting (the registration the books read)
 * RISK      money (a registered shop taken off its tax invoices without tax)
 * OWNS      mergeTax_ (the tax answer the save stands on) · needsConfirm_ (the deregister confirm, 409 TAX_DEREGISTER_UNCONFIRMED) · untouchedHeld_ (the held registration when no tax key is sent)
 * CALLED BY lib/country-setup.js (intake_ · save), through boundTo({ refuse_, registeredOf, registrationOf }) so this file never requires its parent
 * FLOW      body.tax ──▶ mergeTax_ over the held answer ──▶ needsConfirm_ ──▶ the save writes it
 * CARD      20-settings-governance-and-plan/country-setup
 */
'use strict';
const { numberRegisters } = require('./tax-facts');

/* ── SET-86 · THE SAVE IS A MERGE-PATCH: an omitted key is unchanged, a null never clears a known answer (Athi: never default an unasked fact) ── */
const TAX_KEYS = ['registered', 'number', 'scheme', 'registered_on'];
const ANSWER_ONLY_KEYS = ['input_credit']; /* FIN-116: the GET answer carries it, so a caller that sends the answer back echoes it: tolerated, never read or stored (cleanTax and mergeTax_ name their own keys) */
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DEREGISTER_UNCONFIRMED = 'TAX_DEREGISTER_UNCONFIRMED';
/** is the shop registered for its tax as the books read it now (regular or composition): the one reader, registrationOf, over what profile() holds */
function registeredNow_(deps, heldTax, country) {
  const held = heldTax || {};
  const answer = deps.registrationOf({ country, number: held.number, scheme: held.scheme, tax_registration: typeof held.registered === 'boolean' ? { registered: held.registered } : null });
  return answer === 'regular' || answer === 'composition';
}
/** the sentence for taking a registered shop off its tax: names the reach, and that an open till learns at its next refresh */
function deregisterWords_(country) {
  return (
    'This takes the shop off ' + require('./tax-shelf').taxWordOf(country) + ': from now on every invoice carries no tax, and a till that is already open keeps the old answer until it next refreshes. ' +
    'Confirm to go ahead, or leave the tax answer as it is.'
  );
}
/** the number held for this save: only one held under THIS country (or none named yet) is carried; a number held under another country is no number of this one */
function heldNumberOf_(current, country) {
  const code = current.country && current.country.code;
  return code && code !== country ? null : (current.tax || {}).number;
}
/** no tax key in the body: nothing is written, but a CORRECTED country (first setup) still validates the held answer against the new pack */
function untouchedTax_(current, country) {
  return current.country.code && current.country.code !== country ? Object.assign({}, current.tax, { number: heldNumberOf_(current, country) }) : {};
}
/** the held registration as tax_registration keeps it, for a save that changes only the setup answers beside it */
function untouchedHeld_(current) {
  const held = current.tax || {};
  return held.registered === null || held.registered === undefined ? {} : Object.assign({ registered: held.registered, number: held.number || null, scheme: held.scheme || null }, held.registered_on ? { registered_on: held.registered_on } : {});
}
/** an omitted or null sent value keeps the held one (null is "not said"); a value sent replaces it */
function heldIfNull_(sent, held) {
  return sent == null ? held : sent;
}
/** the held registered answer, undefined read as not said */
function heldOrNull_(held) {
  return held === undefined ? null : held;
}
/** the sent tax answer, or the refusal in words: an object of registered, number and scheme only (a key it does not have is refused by name) */
function checkedAnswer_(deps, sent) {
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) throw deps.refuse_('COUNTRY_SETUP_BAD', 'The tax answer is { registered, number, scheme, registered_on }.', 400);
  const stray = Object.keys(sent).filter((key) => TAX_KEYS.indexOf(key) < 0 && ANSWER_ONLY_KEYS.indexOf(key) < 0)[0];
  if (stray) throw deps.refuse_('COUNTRY_SETUP_BAD', "The tax answer takes registered, number, scheme and registered_on, not '" + stray + "'.", 400);
  return sent;
}
/**
 * SET-87 · registered_on: the day the shop's tax registration began, 'YYYY-MM-DD'. A real calendar day, not in the future in the shop's own zone (today(zone));
 * it MAY be earlier than the shop's sign-up (a shop that registered long before it came here). An answer with no day is allowed; the day is never guessed.
 */
function registeredOnOf_(deps, sent, zone) {
  const parts = ISO_DAY.exec(String(sent));
  /* a real calendar day: the ONE date reader (books-engines.addDays) gives the same day back (2025-02-30 rolls to 03-02); month 13+ would throw there, so it is refused first */
  const real = !!parts && Number(parts[1]) >= 1900 && Number(parts[2]) >= 1 && Number(parts[2]) <= 12 && require('./books-engines').addDays(String(sent), 0) === String(sent);
  if (!real) throw deps.refuse_('COUNTRY_SETUP_BAD', 'Say the day the registration began as a real date, like 2025-07-01.', 400);
  if (String(sent) > require('./shop-clock').today(zone || undefined)) throw deps.refuse_('COUNTRY_SETUP_BAD', 'The registration day cannot be in the future.', 400);
  return String(sent);
}
/** SET-87: the answer with its registration day: the one sent (checked), else the held one; a day beside a shop that is not registered is refused */
function withRegisteredOn_(deps, answer, sent, held, zone) {
  const since = sent.registered_on == null ? held.registered_on : registeredOnOf_(deps, sent.registered_on, zone);
  if (!since) return answer;
  if (answer.registered !== true) throw deps.refuse_('COUNTRY_SETUP_BAD', 'A registration day goes with a registered shop: say it is registered first.', 400);
  return Object.assign(answer, { registered_on: since });
}
/** an explicit "not registered": clears the scheme; the number goes too unless it is a business number (A-F-14: an ABN stays) */
function notRegistered_(deps, current, country, sentNumber) {
  const typed = sentNumber == null ? '' : String(sentNumber).trim(); /* ABN-HOME: a business number typed with "not registered" is kept (a blank or null never clears the held one) */
  return { tax: { registered: false, number: numberRegisters(country) ? null : typed || heldNumberOf_(current, country) || null, scheme: null }, written: true, deregistered: registeredNow_(deps, current.tax, country) };
}
/**
 * mergeTax_(deps, current, body, country) → { tax, written } — the tax answer the save stands on. No `tax` key: nothing is written (written false). A
 * `tax` object merges over what the shop holds: registered absent/null keeps the answer (null is "not said", never "no"); number and scheme
 * absent keep. An explicit registered false is the owner's answer: it clears the number and the scheme, and over a registration it needs
 * `confirm_deregister: true` (save refuses 409 TAX_DEREGISTER_UNCONFIRMED when mergedTax.deregistered and it is absent) — the money promise is a deliberate confirm. A key the answer does not have is refused by name.
 */
function mergeTax_(deps, current, body, country) {
  if (!Object.prototype.hasOwnProperty.call(body, 'tax')) return { tax: untouchedTax_(current, country), written: false };
  const sent = checkedAnswer_(deps, body.tax);
  const said = deps.registeredOf(sent.registered);
  if (said === false) return notRegistered_(deps, current, country, sent.number);
  const held = current.tax || {};
  const answer = {
    registered: said === null ? heldOrNull_(held.registered) : said,
    number: heldIfNull_(sent.number, heldNumberOf_(current, country)),
    scheme: heldIfNull_(sent.scheme, held.scheme)
  };
  return { tax: withRegisteredOn_(deps, answer, sent, held, (body && body.timezone) || current.timezone), written: true };
}
/** the owner's confirm for taking a registered shop off its tax (the money promise is deliberate): 409 TAX_DEREGISTER_UNCONFIRMED unless the body says confirm_deregister: true */
function needsConfirm_(deps, mergedTax, body, country) {
  if (mergedTax.deregistered && (body || {}).confirm_deregister !== true) throw deps.refuse_(DEREGISTER_UNCONFIRMED, deregisterWords_(country), 409);
}
/** the three functions the parent calls, with its refuse_ · registeredOf · registrationOf handed in once (deps) */
function boundTo(deps) {
  return {
    mergeTax_: (current, body, country) => mergeTax_(deps, current, body, country),
    needsConfirm_: (mergedTax, body, country) => needsConfirm_(deps, mergedTax, body, country),
    untouchedHeld_
  };
}

module.exports = { boundTo, mergeTax_, needsConfirm_, untouchedHeld_ };
