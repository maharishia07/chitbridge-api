#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/capacity-one-rule.test.cjs - CAPACITY (3 Dec 2026): ONE max_tasks rule for every door. The rule is lib/assign-chit.js atCapacity; the guard fails when a door spells its own comparison.
 * Behaviour: the pure rule (cap, default, extra) and the room the auto door's least_loaded pick finds. The proof through the doors (single pull, single push, bulk: the same refusal) is tests/assign-capacity.realstack.cjs.
 * Run: node tests/capacity-one-rule.test.cjs
 * CARD 01-rail-core-the-chit/assign
 */
'use strict';
const path = require('path');
const fs = require('fs');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const API = path.join(__dirname, '..');
const { atCapacity } = require('../lib/assign-chit');
let fail = 0, n = 0;
const check = (name, ok) => { n++; if (!ok) { fail++; console.log('  FAIL ' + name); } };

check('below the cap is not full', atCapacity({ current_task_count: 9, max_tasks: 10 }, 5) === false);
check('at the cap is full', atCapacity({ current_task_count: 10, max_tasks: 10 }, 5) === true);
check('the person\'s own cap beats the shop default', atCapacity({ current_task_count: 3, max_tasks: 3 }, 50) === true);
check('no cap of his own: the shop default', atCapacity({ current_task_count: 4, max_tasks: null }, 5) === false && atCapacity({ current_task_count: 5, max_tasks: null }, 5) === true);
check('no cap anywhere: 10', atCapacity({ current_task_count: 10 }) === true && atCapacity({ current_task_count: 9 }) === false);
check('tasks handed over earlier in the same call count (extra)', atCapacity({ current_task_count: 8, max_tasks: 10 }, 10, 2) === true);
check('a missing count is 0', atCapacity({ max_tasks: 1 }, 1) === false);

/* the WORDS (Athi, 3 Dec): one sentence from one place, saying who and by how much; a warning, never an error */
const { overloadWords } = require('../lib/assign-chit');
check('the overload sentence names who, how many they hold, their maximum and what this makes', overloadWords('Priya', 12, 12, 1) === 'Priya already has 12 of a maximum 12 tasks. This makes 13: you are overloading them.', overloadWords('Priya', 12, 12, 1));
check('a batch says what it makes in all (adds 3 to a person holding 10 of 10)', overloadWords('Priya', 10, 10, 3) === 'Priya already has 10 of a maximum 10 tasks. This makes 13: you are overloading them.');
check('a single door adds one when nothing is said', /This makes 6: /.test(overloadWords('Ben', 5, 5)));
const wordSources = ['lib/actors-assign-jobs.js', 'lib/assign-bulk.js'].map((file) => fs.readFileSync(path.join(API, file), 'utf8'));
check('push, pull and bulk all say it through overloadWords, none words it again', wordSources.every((src) => /overloadWords\(/.test(src)) && !wordSources.some((src) => /overloading|at maximum load/.test(src)));

/* the guard: no door writes its own comparison of the count against a cap (the one rule is in lib/assign-chit.js) */
const OWN = /current_task_count\s*(>=|<=|<|>)\s*\(?\s*[a-z_.]*max|\bload\s*>=\s*(taskCap|cap)\b|\bcurrent_task_count\s*\|\|\s*0\)\s*<\s*\(/;
const offenders = [];
for (const dir of ['lib', 'routes']) {
  for (const file of fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js'))) {
    if (file === 'assign-chit.js') continue;
    if (OWN.test(fs.readFileSync(path.join(API, dir, file), 'utf8'))) offenders.push(dir + '/' + file);
  }
}
check('no door spells its own cap comparison (offenders: ' + offenders.join(', ') + ')', offenders.length === 0);
const doors = { 'lib/assign-bulk.js': /atCapacity\(/, 'lib/auto-assign.js': /atCapacity\(/, 'lib/actors-assign-jobs.js': /atCapacity\(\{ current_task_count: chitRow\.my_task_count[\s\S]*atCapacity\(target\)/ };
for (const [file, shape] of Object.entries(doors)) check(file + ' asks the one rule', shape.test(fs.readFileSync(path.join(API, file), 'utf8')));

if (fail) process.exitCode = 1;
else {
  console.log('capacity-one-rule: ok');
  console.log(String(n) + ' checks');
}
