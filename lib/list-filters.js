// CARD 01-rail-core-the-chit/chits-routes
// OWNS  which of a chit list's filters (?assigned_to) cannot be read, judged before the query casts them.
// CALLED BY  routes/chits.js filtersReadable (inbox, sent, folder).
// FLOW  req.query → unreadable(query) → ['assigned_to'] → 400 FILTER_INVALID
'use strict';
/**
 * lib/list-filters.js — THE FILTERS A CHIT LIST CASTS IN SQL, READ FIRST (C11 10b, RAIL-135, 2026-11-12).
 *
 * ⚠️ A garbage ?assigned_to (::uuid) used to reach the database and come back 500. 'me' and 'all' are the two words it takes besides an id.
 *    The days (?date_from / ?date_to) are middleware/validate queryDay's, one check (API-17, 2026-11-30); not read here.
 */
const trace = require('./trace');

const PERSON_WORDS = ['me', 'all'];

/** unreadable(query) → the names of the filters that cannot be read, in the order asked ([] when all can) */
function unreadable(query) {
  const found = [];
  const person = query.assigned_to;
  if (person && !PERSON_WORDS.includes(person) && !trace.UUID_RE.test(String(person))) found.push('assigned_to');
  return found;
}

module.exports = { unreadable };
