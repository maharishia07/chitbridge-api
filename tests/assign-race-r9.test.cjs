#!/usr/bin/env node
// @type: unit
/**
 * tests/assign-race-r9.test.cjs — R9 (RACE-2026-11-20): two seats take the same client at once; the loser is told who holds it.
 * Stand-in db (no real concurrency: the row lock is asserted as SQL text; the second batch is run AFTER the first, as the lock makes it).
 * Run: node tests/assign-race-r9.test.cjs
 */
'use strict';
const path = require('path');
const fs = require('fs');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'assign-bulk.js'), 'utf8');
let fail = 0, n = 0;
const check = (name, ok) => { n++; if (!ok) { fail++; console.log('  FAIL ' + name); } };
/* a tripwire only: the PROOF is tests/assign-race.realstack.cjs (two simultaneous requests). The lock now lives in lib/assign-chit.js lockHolder, read by both doors. */
const lockSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'assign-chit.js'), 'utf8');
check('holder read is FOR UPDATE, in the one lockHolder', /function lockHolder[\s\S]*SELECT assigned_to_actor_id FROM chit_status[^`]*FOR UPDATE/.test(lockSrc));
check('bulk reads the holder through lockHolder', /lockHolder\(client, batchState\.entity_id/.test(src));
check('the single door reads the holder through lockHolder', /lockHolder\(client, entity_id, chit_id\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'actors-assign-jobs.js'), 'utf8')));
const { heldByOther } = require('../lib/assign-bulk');
check('seat vs other holder', heldByOther('A', 'B') === true);
check('seat vs own', heldByOther('A', 'A') === false);
check('seat vs pool', heldByOther('A', null) === false);
check('manager (no staffId) overrides', heldByOther(null, 'B') === false);
if (fail) process.exit(1);
console.log('assign-race-r9: ok');
console.log(String(n) + ' checks');
