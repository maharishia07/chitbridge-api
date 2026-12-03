/**
 * books-person-stamp.test.cjs — V2-03: every books entry names the PERSON who made it (DECISIONS 3 Dec item 4). Real insertEntry + books-person with a recording handle.
 * Fails when: the stamp is undone (a staff entry loses its name/role) · an owner entry carries the company name · a job stamps a person · an adviser loses firm/role ·
 * an old row (no role) is read as a person · insertEntry stops asking books-person · another file than books-store writes by_role.
 * Run: node tests/books-person-stamp.test.cjs
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
// @guard
'use strict';
const fs = require('fs'), path = require('path');
const reqctx = require('../lib/reqctx'), schema = require('../lib/schema'), store = require('../lib/books-store'), daybook = require('../lib/books-daybook');
let pass = 0, fail = 0;
const ok = (n, c, w) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n + (w ? '\n          ' + w : '')); } };
schema.hasColumn = async () => true; /* every column present: the migrations have run */
const COMPANY = 'Wattle Lane Cafe Pty Ltd';
const header = { posting_date: '2026-12-01', fiscal_year: 'FY', period: 1, event_type: 'manual', currency: 'AUD', total_minor: 100, created_by: 'id-1' };
/** write one entry inside `wrap`, return what the INSERT carried (the last three values are by_name, by_firm, by_role) */
async function stamped(wrap) {
  let seen = null;
  const db = { query: async (sql, values) => { seen = { sql, values }; return { rows: [{ entry_id: 'e1', created_at: 'now' }] }; } };
  await wrap(() => store.insertEntry(db, 'ent', header));
  const n = seen.values.length;
  return { by_name: seen.values[n - 3], by_firm: seen.values[n - 2], by_role: seen.values[n - 1], sql: seen.sql, values: seen.values };
}
(async () => {
  console.log('\n══ PERSON ON EVERY ENTRY (V2-03) ══\n');
  const staff = await stamped((write) => reqctx.runWithActor('id-2', write, { name: 'Asha Rao', owner: false }));
  ok('staff entry carries their NAME and role staff, never the business', /by_name, by_firm, by_role\)/.test(staff.sql) && staff.by_name === 'Asha Rao' && staff.by_role === 'staff');
  const owner = await stamped((write) => reqctx.runWithActor('id-1', write, { name: COMPANY, owner: true }));
  ok('owner entry: role owner, name EMPTY, the company name is never stamped', owner.by_role === 'owner' && owner.by_name === null && !JSON.stringify(owner.values).includes(COMPANY));
  const job = await stamped((write) => write());
  ok('a job with no signed-in person: role system, no name', job.by_role === 'system' && job.by_name === null);
  const adviser = await stamped((write) => reqctx.runActingFor('g1', write, { name: 'Priya Nair', firm: 'Nair & Co' }));
  ok('adviser under a grant: their name, firm and role adviser (and the grant)', adviser.by_name === 'Priya Nair' && adviser.by_firm === 'Nair & Co' && adviser.by_role === 'adviser' && /grant_id/.test(adviser.sql));
  const keyed = await stamped((write) => reqctx.runWithActor('id-3', write, null));
  ok('a key (no person) is a system entry, not a person', keyed.by_role === 'system');
  schema.hasColumn = async () => false; /* the migration has not run: the person column is unavailable */
  const before = await stamped((write) => reqctx.runWithActor('id-2', write, { name: 'Asha Rao', owner: false }));
  ok('fail-closed: with the columns unavailable (b871/b893 not run) the insert stays as it was and refuses to stamp a name', !/by_name|by_role/.test(before.sql) && !before.values.includes('Asha Rao'));
  schema.hasColumn = async () => true;
  /* reading: old rows are never guessed */
  ok('old row (no role, no grant) reads null = "person not recorded"', daybook.personRow({ by_name: COMPANY, by_firm: null, grant_id: null, by_role: null }) === null);
  ok('old adviser row (grant, no role) reads adviser', daybook.personRow({ by_name: 'P', by_firm: 'F', grant_id: 'g', by_role: null }).role === 'adviser');
  ok('a stamped owner row reads owner with no name', JSON.stringify(daybook.personRow({ by_name: null, by_firm: null, grant_id: null, by_role: 'owner' })) === '{"name":null,"role":"owner","firm":null}');
  /* the guard: one enforcer */
  const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  ok('insertEntry reaches books-person.stampColumns (via grantEntryColumns)', /books-person'\)\.stampColumns/.test(src('lib/books-store.js')));
  ok('auth.js sets the signed-in person in ONE place', (src('middleware/auth.js').match(/personOfRequest\(req\)/g) || []).length === 1);
  const strays = ['lib', 'routes', 'middleware'].flatMap((d) => fs.readdirSync(path.join(__dirname, '..', d)).filter((f) => /\.js$/.test(f)).map((f) => d + '/' + f)).filter((f) => !['lib/books-store.js', 'lib/books-person.js', 'lib/books-daybook.js'].includes(f) && /by_role/.test(src(f)));
  ok('no other file writes by_role', strays.length === 0, strays.join(', '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
