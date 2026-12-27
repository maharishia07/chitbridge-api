'use strict';
/**
 * @stage tested
 * lib/client-draft-rules.js — the rules a draft meets at save, at send and again at the press: the start day, the countries open, the tax number (NET-131).
 * OWNER     cb-network
 * RISK      money
 * OWNS      OPEN_COUNTRIES · PUBLIC_MAIL · refuseFirmAddress(handle, firm, email) · startDayOf(draft) → 'YYYY-MM-DD' (or a refusal in words) · taxNumberOf(country, typed) → the normalised number, null when blank (or a refusal)
 * CALLED BY lib/client-draft.js (save, send) · lib/client-draft-press.js (the yes)
 * CARD      04-network/connections-and-invitations
 */
const { refusal } = require('./client-draft-refusal');
const mail = require('./client-draft-mail');

/** mail providers open to anybody: sharing one of these domains says nothing about who reads the box */
const PUBLIC_MAIL = new Set(['gmail.com', 'outlook.com', 'outlook.com.au', 'hotmail.com', 'hotmail.com.au', 'live.com', 'live.com.au', 'msn.com', 'yahoo.com', 'yahoo.com.au', 'icloud.com', 'me.com', 'mac.com',
  'proton.me', 'protonmail.com', 'aol.com', 'gmx.com', 'mail.com', 'zoho.com', 'fastmail.com', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au', 'iinet.net.au', 'internode.on.net', 'tpg.com.au', 'westnet.com.au', 'dodo.com.au', 'ozemail.com.au', 'adam.com.au']);
const domainOf = (email) => mail.normalAddress(email).split('@')[1] || '';

/**
 * refuseFirmAddress(handle, firm, email): the client's address may not be one the practice reads: any login of the firm (itself, its owner, its people) in any spelling, or any address on the firm's own mail domain.
 * `handle` speaks for the firm. Asked at save, at send and again at the yes (the firm's people can change in between).
 */
async function refuseFirmAddress(handle, firm, email) {
  if (!email) return;
  const theirs = (await handle.query('SELECT email FROM identities WHERE (identity_id = $1 OR parent_entity_id = $1) AND email IS NOT NULL', [firm])).rows.map((row) => row.email);
  const address = mail.normalAddress(email);
  const domain = domainOf(email);
  const ofFirm = theirs.some((held) => {
    const own = domainOf(held);
    return mail.normalAddress(held) === address || (!PUBLIC_MAIL.has(own) && (domain === own || domain.endsWith('.' + own)));
  });
  if (ofFirm) throw refusal('CLIENT_ADDRESS_OF_FIRM', 422, "That address belongs to the practice. The client's own address is needed.");
}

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

module.exports = { OPEN_COUNTRIES, PUBLIC_MAIL, refuseFirmAddress, startDayOf, taxNumberOf, looksLikeTfn, todayOf };
