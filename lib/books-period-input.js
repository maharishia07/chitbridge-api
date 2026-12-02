// lib/books-period-input.js — reading and refusing what the person typed at a period-end route (split out of books-period.js)
// OWNER     cb-accounting
// OWNS      ask (a plain question, 400) · refuse · amountOf · isCalendarDay · dateGiven · monthGiven · dateOf · refOf · toMinor: the ONE readers of a typed amount, day, month and client reference
// FLOW      a typed body / query value ──▶ a minor-unit amount, a real calendar day or month, or a plain question ──▶ books-period (and routes/books.js through its re-exports)
// CARD      16-finance/month-and-year-end
// RISK      money
// CALLED BY lib/books-period.js (re-exports them under the same names). One-way: this file never requires books-period.
'use strict';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/* major to minor: the api's ONE pair (books-cashflow toMinor, fromMinor: money.round and the currency's own decimals), lazy: that module reads books-period (ACC-179 fold) */
const toMinor = (rupees, currency) => require('./books-cashflow').toMinor(rupees, currency);
const askPlainly = (reason) => {
  const e = new Error(reason);
  e.code = 'BOOKS_BAD_REQUEST';
  e.status = 400;
  return e;
};
const refuse = (reason, code) => {
  const e = new Error(reason);
  e.code = code || 'BOOKS_REFUSED';
  e.refused = true;
  return e;
};
/** an amount in minor units (`<key>_minor`) or rupees (`<key>`) → a positive integer of minor units, else a plain question */
function amountOf(body, key, currency, opt) {
  const options = opt || {};
  const minor = sentMinorOf(body, key, currency, options);
  if (minor == null) {
    if (options.optional) return null;
    throw askPlainly(options.ask || 'How much?');
  }
  if (!isWholeAmount(minor, options)) throw askPlainly(options.ask || 'The amount must be above nothing.');
  return minor;
}
/** the amount as sent in minor units (NaN when it is not a JSON number) or converted from the major-unit field; null when neither was sent */
function sentMinorOf(body, key, currency, options) {
  const sentMinor = body[key + '_minor'];
  /* ⭐ FIN-54: an amount in minor units is a JSON NUMBER (a whole one) — true was 1, "1e3" was 1000, 100.5 was rounded; now each is a plain question */
  if (sentMinor != null && sentMinor !== '') return typeof sentMinor === 'number' ? sentMinor : NaN;
  if (body[key] != null && body[key] !== '') return toMinor(require('./books-input').majorOnly(body[key], key, currency, options.plain), currency);
  return null;
}
/** a whole number of minor units, not below nothing (and not nothing unless the caller allows zero) */
const isWholeAmount = (minor, options) => Number.isInteger(minor) && minor >= 0 && (minor > 0 || !!options.zero);
/* FIN-103 / ACC-333: the years the books can hold. A day is read through the shop's zone and its next day is built from it (books-hooks.dayBounds); year 0001 and
   9999 answer "Invalid time value" there (a 500). 1900–2100 is a trading life with a century of room. A day outside it is not a day the books hold:
   refused by name, never clamped. */
const YEAR_FIRST = 1900;
const YEAR_LAST = 2100;
/** a real calendar day written YYYY-MM-DD (2026-02-30 is not one) in a year the books hold: the shape alone let it through to a database 22008 or a RangeError */
const isCalendarDay = (text) => {
  if (!DATE.test(text)) return false;
  const [year, month, dayOfMonth] = text.split('-').map(Number);
  if (year < YEAR_FIRST || year > YEAR_LAST) return false;
  const moment = new Date(Date.UTC(year, month - 1, dayOfMonth)); /* the parts read back unchanged only for a real day (no private date reader: natdef-guard) */
  return moment.getUTCFullYear() === year && moment.getUTCMonth() === month - 1 && moment.getUTCDate() === dayOfMonth;
};
/**
 * ACC-274: THE one reader of a date a caller may send (routes/books.js dateQ and dateOf below both come here).
 * `field` is the name the caller used; a query reader that does not know it passes null and refusalOf finds it by the value given.
 * ABSENT (undefined · null · '') → the fallback; GIVEN but not a real YYYY-MM-DD day (03/10/2026 · 2026-02-30) → 400 DATE_INVALID naming the field.
 * A date-time is refused in words ('send the day only'), never cut to its first ten characters: a day near midnight could land on the wrong date once the zone was dropped.
 */
function dateGiven(value, field, fallback) {
  if (value == null || value === '') return fallback;
  const text = String(value);
  if (isCalendarDay(text)) return text;
  throw Object.assign(askPlainly(/^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]/.test(text) ? 'Send the date only, YYYY-MM-DD, with no time or zone.' : 'Which date? Use YYYY-MM-DD.'), { code: 'DATE_INVALID', field, given: text });
}
/**
 * ACC-333 / ACC-334: THE one reader of a month a caller may send (tax-copy.monthBounds, so /api/tax/ledger and /api/tax/gstr, come here).
 * ABSENT (undefined · null · '') → the fallback; GIVEN but not YYYY-MM naming a real month of a year the books hold
 * (abc · 2026-13 · 2026-02-30 · 0001-01 · 9999-12) → 400 DATE_INVALID naming the field, never the fallback. The year range is dateGiven's, by going through isCalendarDay.
 */
function monthGiven(value, field, fallback) {
  if (value == null || value === '') return fallback;
  const text = String(value);
  if (/^\d{4}-\d{2}$/.test(text) && isCalendarDay(text + '-01')) return text;
  throw Object.assign(askPlainly('Which month? Use YYYY-MM, like 2026-10.'), { code: 'DATE_INVALID', field, given: text });
}
function dateOf(body, key, dflt) {
  const field = key || 'date'; if (require('./books-input').sentEmpty(body, field)) throw Object.assign(askPlainly('Send the date, YYYY-MM-DD'), { code: 'DATE_INVALID', field, given: body[field] }); /* GOR-12 */
  const value = dateGiven(body[field], field, dflt);
  if (!value) throw askPlainly('Which date? Use YYYY-MM-DD.');
  return value;
}
const refOf = (body) => require('./books-input').clientRef(body.client_ref); /* over 80 → 422, never cut */
module.exports = { ask: askPlainly, refuse, amountOf, isCalendarDay, dateGiven, monthGiven, dateOf, refOf, toMinor };
