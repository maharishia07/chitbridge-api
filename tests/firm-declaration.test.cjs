// @type: unit
// @guard
/**
 * firm-declaration.test.cjs — W3-04 (the owner, 4 Dec 2026: "add the firm option at sign-up"): a firm that DECLARES itself at sign-up is a firm.
 * OWNS      govresolve.FIRM_VERTICAL / declaresFirmSql (the one declaration test) · lib/people firmSql + ownTradeSql carrying it · setupReady('practice') · verticalFrom of the firm setup
 * CALLED BY scripts/guards.cjs (GUARDS) · CI guards job.
 * FLOW      pure text and pure functions: the SQL fragments ──▶ the one declared clause, once; the grant clause stays (the data rule still makes a firm); the declaration grants nothing (only words-and-landing files read it)
 * CARD      20-settings-governance-and-plan/governance-7-layers-govcontext
 * Spec      PM/REQ-FIRM-SIGNUP-2026-12-04.md (docs). The both-ways proof on a booked box is in the PR body.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const check = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? ' ' + JSON.stringify(why) : '')); } };

const gov = require(path.join(API, 'lib', 'govresolve'));
const people = require(path.join(API, 'lib', 'people'));
const declared = gov.declaresFirmSql('e.identity_id');
const migration = fs.readFileSync(path.join(API, 'migrations', 'b929_practice_constitution.sql'), 'utf8');

check('the firm setup is offered ready at sign-up', gov.setupReady('practice') === true);
check('a shop setup is still ready and service-desk still grey', gov.setupReady('base') === true && gov.setupReady('service-desk') === false);
check('the firm setup resolves to its own trade word through the one resolver', gov.verticalFrom({ constitution: gov.FIRM_VERTICAL }).key === 'accounting-firm' && gov.verticalFrom({ constitution: gov.FIRM_VERTICAL }).source === 'constitution');
check('the firm trade word names no goods pack (the callers of verticalOf read no lot fields for a firm)', JSON.stringify(gov.verticalFrom({ constitution: gov.FIRM_VERTICAL }).pack || null) === JSON.stringify(gov.verticalFrom({ constitution: 'zzz-unknown' }).pack || null));
check('another vertical, or none, does not resolve as a firm', gov.verticalFrom({ constitution: 'service-desk' }).key !== gov.FIRM_VERTICAL && gov.verticalFrom({}).key === null);
check('the declared test reads the stamp and the ACTIVE constitution vertical, nothing else', /entity_governance/.test(declared) && /dc\.active = true/.test(declared) && declared.includes("dc.vertical = 'accounting-firm'") && !/books_access_grant|chit_header|books_payment/.test(declared), declared);
check('firmSql: declared OR (grant held AND no own trade); the data rule is kept', people.firmSql('e').startsWith('(' + declared + ' OR (') && / OR \(EXISTS \(SELECT 1 FROM books_access_grant/.test(people.firmSql('e')), people.firmSql('e'));
check('ownTradeSql: a declared firm has no trade of its own, so own_trade agrees with the declaration', people.ownTradeSql('$1::uuid').startsWith('(NOT ' + gov.declaresFirmSql('$1::uuid') + ' AND ('), people.ownTradeSql('$1::uuid'));

/* the declaration grants nothing: only these files may read the firm answer (words and landing); a data door or a grant check reading it fails here */
const readers = [];
for (const dir of ['routes', 'lib', 'middleware']) {
  for (const file of fs.readdirSync(path.join(API, dir))) {
    if (file.endsWith('.js') && /firmSql|practiceOf|declaresFirmSql/.test(fs.readFileSync(path.join(API, dir, file), 'utf8'))) readers.push(dir + '/' + file);
  }
}
const ALLOWED = ['lib/govresolve.js', 'lib/people.js', 'routes/people.js', 'routes/entities.js', 'lib/entities-me-read.js', 'routes/actors.js', 'lib/firm-direction.js' /* firm-direction: orders the two ends of an agency ask only; never returns or checks a grant */, 'lib/firm-invite.js' /* firm-invite (NET-132): chooses the letter only; never returns or checks a grant */];
check('only words-and-landing files read the firm answer; no grant check or data door does', readers.every((file) => ALLOWED.includes(file)), readers);
check('the firm setup row is stated with empty governance (inherits base), capabilities from base, and is never the default (migration)', /SELECT 'practice'.*, false\)?$/m.test(migration) && /constitution_key = 'base'/.test(migration), migration);
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
