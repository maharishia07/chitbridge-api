#!/usr/bin/env node
// @guard
// @type: unit
/**
 * paged-reads-r6-1219.test.cjs — R6 (paged-read contract, 19 Dec 2026): the list routes that used to answer EVERY row when nothing was asked now answer ONE default page
 * HAND CASES: each route below reads its page through lib/page-limit firstPageOf (undo it and the route is back to pageArgs = every row, this test fails) · the facts of every flipped handler, read by lib/paged-read, say unasked = bounded.
 * MIN fail-closed: a flipped route that goes back to "nothing asked = every row" fails here.
 * OWNS    the stored proof of the R6 flip of ten list routes (assist questions, combo templates, identity documents, integration status, people, till match, testing changes and releases, channel receipts, marketing came-back).
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    routes/*.js and lib/*.js source ──▶ the first-page reader each list reads ──▶ lib/paged-read.factsOf ──▶ unasked
 * CARD    28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { factsOf } = require('../lib/paged-read');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

/* file · the text of the page read · the route path the register knows it by */
const FLIPPED = [
  ['routes/assist.js', "PL.pageOut('data', r.rows, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/assist/questions'],
  ['routes/combo-templates.js', "PL.pageOut('templates', saved.rows, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/combo-templates'],
  ['routes/identity-docs.js', "PL.pageOut('documents', documents, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/identity/documents'],
  ['routes/integrations.js', "PL.pageOut('connectors', r.rows.map(rowOut), PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/integrations/status'],
  ['routes/people.js', "PL.pageOut('people', view.people, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/people'],
  ['routes/till.js', "pageLimit.pageOut('orders', orders, pageLimit.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))", '/api/till/match'],
  ['routes/testing.js', "pageOut('changes', list, firstPageOf(req.query, PAGE.findings, PAGE.findings))", '/api/testing/changes'],
  ['routes/testing.js', 'firstPageOf(req.query, PAGE.releases, PAGE.releases)', '/api/testing/releases'],
  ['lib/channels.js', 'pager.firstPageOf(asked, OUTBOUND_DEFAULT, OUTBOUND_MAX)', '/api/channels/outbound'],
  ['lib/marketing-results.js', 'pager.firstPageOf(opts.query, PAGE_DEFAULT, PAGE_MAX)', '/api/marketing/came-back']
];
FLIPPED.forEach(([file, text, route]) => check(route + ' reads one default page when nothing is asked (' + file + ')', () => {
  assert.ok(read(file).includes(text), file + ' no longer reads its page through firstPageOf');
}));
check('the paged-read column says bounded for a handler that reads firstPageOf, and everything for one that reads pageArgs', () => {
  const facts = (call) => factsOf({ method: 'GET', file: 'routes/x.js', path: '/api/x', text: call, treeText: call, fileText: '', urlSchema: null });
  assert.strictEqual(facts('const pg = PL.firstPageOf(req.query, 50, 200); res.json(PL.pageOut("x", r.rows, pg));').unasked, 'bounded');
  assert.strictEqual(facts('const pg = PL.pageArgs(req.query, 50, 200); res.json(PL.pageOut("x", r.rows, pg));').unasked, 'everything');
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
