// OWNS      the ONE answer to "who made this books entry": personOf() and the extra insert columns it stamps (stampColumns) — V2-03
// OWNER     cb-accounting (the books writer) with cb-people (who the person is)
// RISK      money (the one journal writer's insert; audit trail)
// CALLED BY lib/books-store.js insertEntry (the one journal writer); the reader is lib/books-daybook.js postedByIn
// FLOW      auth.js sets the signed-in person once per request (reqctx) → insertEntry asks stampColumns → by_name · by_role · by_firm on the SAME insert (the table is insert-only)
// CARD      14-accounting/ledger-accounts-day-book-entries-reverse
'use strict';
/**
 * lib/books-person.js — every entry names the PERSON who made it (DECISIONS 3 Dec, Money & tax item 4; the owner: never the business name alone).
 * role: 'adviser' (a firm's person under a grant · name + firm) · 'staff' (a login of the shop · its name) · 'owner' (the owner signed in directly: the identity IS the business, so the
 * name is left EMPTY, never the company name — option A, "name not recorded") · 'system' (a job with no signed-in person). A row stamped before this ran has by_role NULL: it reads "person not
 * recorded" and is never guessed. The branch is isOwner (lib/owner.js), never identities.display_name, which is the company for an owner.
 */
const reqctx = require('./reqctx');

/** the person the request in flight stands for → { name, role, firm } (pure given the request context) */
function personOf() {
  const grant = reqctx.actingGrantId() && reqctx.actingWho();
  if (grant) return { name: grant.name || null, role: 'adviser', firm: grant.firm || null };
  const person = reqctx.actingPerson();
  if (!person) return { name: null, role: 'system', firm: null };
  return { name: person.owner ? null : person.name || null, role: person.owner ? 'owner' : 'staff', firm: null };
}

/** the person columns of ONE entry insert, as extra columns of the SAME statement (pushes their values) → { columns, marks }; each column once its migration has run (b871 by_name/by_firm, b893 by_role) */
async function stampColumns(values) {
  const schema = require('./schema'), who = personOf();
  let columns = '', marks = '';
  const add = (column, value) => { values.push(value); columns += ', ' + column; marks += ',$' + values.length; };
  if (await schema.hasColumn('journal_entry', 'by_firm')) { add('by_name', who.name); add('by_firm', who.firm); }
  if (await schema.hasColumn('journal_entry', 'by_role')) add('by_role', who.role);
  return { columns, marks };
}

/** V2-03: the signed-in person an entry is stamped with: { name, owner } for a person's login, null for a key (a till or connector is no person). The owner test is lib/owner.isOwner, never display_name (the company's). Called once, by middleware/auth.js. */
function personOfRequest(req) {
  return req.api_key ? null : { name: req.identity.display_name || null, owner: require('./owner').isOwner(req) };
}

module.exports = { personOf, stampColumns, personOfRequest };
