'use strict';
/**
 * @stage tested
 * lib/client-draft-rules.js — the rules a draft meets at save, at send and again at the press: the start day, the countries open, the tax number (NET-131).
 * OWNER     cb-network
 * RISK      money
 * OWNS      OPEN_COUNTRIES · startDayOf(draft) → 'YYYY-MM-DD' (or a refusal in words) · taxNumberOf(country, typed) → the normalised number, null when blank (or a refusal)
 * CALLED BY lib/client-draft.js (save, send) · lib/client-draft-press.js (the yes)
 * CARD      04-network/connections-and-invitations
 */
const { refusal } = require('./client-draft-refusal');

/** ⚠️ THE ONE LIST (cb-country): a country opens here only with its letter and privacy text agreed */
const OPEN_COUNTRIES = ['AU'];

/** today on the client's own clock */
const todayOf = (draft) => require('./books-hooks').dayOf(new Date(), { country: draft.country, timezone: draft.timezone });

/** startDayOf(draft) → the day, inside the client's current financial year and not after tomorrow (a ledger refuses anything else at the press) */
function startDayOf(draft) {
  const books = require('./books-engines').packs();
  const pack = books.packFor(draft.country);
  const day = require('./books-engines').ymd(draft.start_day);
  const today = todayOf(draft);
  const year = books.fiscalYearOf(today, pack);
  const range = books.fyRange(year, pack);
  const first = require('./books-engines').ymd(range.start);
  const tomorrow = new Date(today + 'T00:00:00Z');
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const last = tomorrow.toISOString().slice(0, 10);
  if (!day || day < first || day > last)
    throw refusal('CLIENT_START_DAY', 422, 'Books can start from ' + first + ' (the start of this financial year) up to ' + last + '. A later start cannot be agreed yet.');
  return day;
}

/** does a typed text look like a tax file number (8 or 9 digits): never taken (cb-country) */
const looksLikeTfn = (text) => /^\d{8,9}$/.test(String(text || '').replace(/[\s-]/g, ''));

/** taxNumberOf(country, typed) → the checked number (letters and digits, upper case), null when blank; the engines' own check, never a second one */
function taxNumberOf(country, typed) {
  const given = String(typed == null ? '' : typed).trim();
  if (!given) return null;
  if (looksLikeTfn(given)) throw refusal('CLIENT_TFN_REFUSED', 422, 'That looks like a tax file number. Never enter one here. Enter the business number (ABN), or leave it blank.');
  const verdict = require('./party-fields').checkTaxId('ABN', given);
  if (country !== 'AU' || !verdict.ok) throw refusal('CLIENT_TAXNO_WRONG', 422, 'This ABN is not right. Check the digits, or leave it blank.');
  return given.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

module.exports = { OPEN_COUNTRIES, startDayOf, taxNumberOf, looksLikeTfn, todayOf };
