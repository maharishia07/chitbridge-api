'use strict';
/**
 * tests/books-held-steps.test.cjs — the guard of "one list of steps before posting" (offline, source): a door that builds a Day book event takes them from lib/books-event-guard writeSteps, direct or held.
 * OWNER cb-accounting · RISK money. The behaviour on a real database: tests/books-held-and-direct-steps.realstack.cjs
 */
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? ' — ' + info : '')); } };
const read = (file) => fs.readFileSync(path.join(API, file), 'utf8');
/** the text of one top-level function: from its line to the next line that closes at the margin */
const bodyOf = (file, name) => { const text = read(file), from = text.search(new RegExp('^(async )?function ' + name + '\\(', 'm')); return from < 0 ? '' : text.slice(from, text.indexOf('\n}', from)); };

const posted = bodyOf('lib/books-event-guard.js', 'posted'), held = bodyOf('lib/books-held-post.js', 'post'), accepted = bodyOf('lib/books-action.js', 'postEvent');
ok('the direct door takes the steps from writeSteps', /writeSteps\(/.test(posted), posted.slice(0, 120));
ok('the held post takes the same steps and runs them around the one writer', /writeSteps\(/.test(held) && /steps\.before\(handle\)/.test(held) && /postEntry\(/.test(held) && /steps\.after\(handle/.test(held));
ok('accept and delegated post write a held event through it, never through the writer by themselves', /books-held-post'\)\.post\(/.test(accepted) && !/postEntry\(/.test(accepted));
for (const step of ['beforeOf(', 'askAboutTransfer(', 'askIfMoneyStands(']) ok('writeSteps holds ' + step + ' and the direct door does not take it on its own', bodyOf('lib/books-event-guard.js', 'writeSteps').includes(step) && !posted.includes(step));
/* any other file that builds an event and also calls the writer would be a new door without the steps */
const files = ['lib', 'routes'].flatMap((dir) => fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js')).map((name) => dir + '/' + name));
const builds = /\.eventOf\(|\beventBuilt\(|\beventOf\(entity/, writes = /\bpostEntry\(/;
const KNOWN = { 'lib/books-action.js': 'its events go through books-held-post (checked above); its own writer call is a typed journal' };
const loose = files.filter((file) => builds.test(read(file)) && writes.test(read(file)) && !KNOWN[file]);
ok('no other file builds an event and calls the writer', loose.length === 0, loose.join(', '));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
