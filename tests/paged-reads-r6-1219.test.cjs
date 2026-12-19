#!/usr/bin/env node
// @guard
// @type: unit
/**
 * paged-reads-r6-1219.test.cjs — R6 (paged-read contract, 19 Dec 2026): the list routes that used to answer EVERY row when nothing was asked now answer ONE default page
 * HAND CASES: each route below answers unasked = bounded in the register (undo its firstPageOf and the route is 'everything' again, this test fails) · the register's paged_read failing count may not rise above 6 (the eight left, each with its reason in the PR).
 * MIN fail-closed: a flipped route that goes back to "nothing asked = every row" fails here.
 * OWNS    the stored proof of the R6 flip of eight list routes (assist questions, combo templates, identity documents, integration status, people, till match, testing changes and releases).
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    docs/api-register.json (reported_facts.paged_read) ──▶ unasked per route · routes/*.js source ──▶ the one first-page reader
 * CARD    28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const register = require('../docs/api-register.json');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const factsOf = (key) => register.routes.find((row) => row.key === key).reported_facts.paged_read;

const FLIPPED = ['GET /api/assist/questions', 'GET /api/combo-templates', 'GET /api/identity/documents', 'GET /api/integrations/status', 'GET /api/people', 'GET /api/till/match', 'GET /api/testing/changes', 'GET /api/testing/releases'];
FLIPPED.forEach((key) => check(key + ' answers one default page when nothing is asked', () => {
  const facts = factsOf(key);
  assert.strictEqual(facts.kind, 'list');
  assert.strictEqual(facts.unasked, 'bounded', key + ' is ' + facts.unasked + ' (' + facts.via + ')');
}));
check('the outbound receipts and the marketing came-back read the first-page reader, not pageArgs', () => {
  assert.ok(/pager\.firstPageOf\(asked, OUTBOUND_DEFAULT, OUTBOUND_MAX\)/.test(fs.readFileSync(path.join(__dirname, '../lib/channels.js'), 'utf8')));
  assert.ok(/pager\.firstPageOf\(opts\.query, PAGE_DEFAULT, PAGE_MAX\)/.test(fs.readFileSync(path.join(__dirname, '../lib/marketing-results.js'), 'utf8')));
});
check('the lists left with no default page are the known eight, never more', () => {
  const left = register.routes.filter((row) => row.reported_facts.paged_read.kind === 'list' && row.reported_facts.paged_read.unasked !== 'bounded').map((row) => row.key).sort();
  assert.deepStrictEqual(left, ['GET /api/actors', 'GET /api/books-grants/practice', 'GET /api/books/ledger/:account', 'GET /api/catalogue/enquiry/:item_id', 'GET /api/catalogue/network-store/:networkId', 'GET /api/chits/disputes/queue', 'GET /api/definitions', 'GET /api/integrations/stock/:handle'].sort());
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
