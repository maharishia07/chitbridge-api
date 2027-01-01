'use strict';
/**
 * tests/books-held-steps.test.cjs — the guard of "one list of steps before posting" (offline, source): a door that builds a Day book event takes them from lib/books-event-guard writeSteps, direct or held.
 * OWNER cb-accounting · RISK money. The behaviour on a real database: tests/books-held-and-direct-steps.realstack.cjs
 */
// @guard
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

/* every option a direct door's contract takes is carried into the held body, or refused in words; never dropped in silence */
const contract = require('../lib/books-contract').ROUTES;
const { bodyOf: heldBodyOf } = require('../lib/books-action-body');
const SAMPLE = { narration: 'x', date: '2026-10-01', lines: [{ code: '1000', dr_minor: 1 }, { code: '4000', cr_minor: 1 }], ref: 'r', currency: 'AUD', clears_suspense: 'MJ/1', statement_file_id: '00000000-0000-4000-8000-000000000001', reason: 'x', returns_lodged: true, hard: true, amend_tax: true, against_ref: 'INV-1', bank_ref: 'bank:abc123:3' };
const ELSEWHERE = { client_ref: 'the action\'s own reference (books_action_step.action_ref)' };
/** the direct door → the held kind, and what the held body holds beside the route's own words */
const DOORS = [['POST /entries', 'journal', {}], ['POST /entries/:id/reverse', 'reverse', { entry_id: '00000000-0000-4000-8000-000000000002', reason: 'x' }], ['POST /periods/:fy/:p/:act', 'unlock', { fy: '2026-27', period: 7, reason: 'x' }], ['POST /year/:fy/close', 'year_close', { fy: '2026-27' }]];
for (const [route, kind, base] of DOORS) {
  const keys = ((contract[route] || {}).body) || [];
  ok(route + ': the contract names its options', keys.length > 0, route);
  const lost = keys.filter((key) => !ELSEWHERE[key]).filter((key) => {
    const given = Object.assign({}, kind === 'journal' ? { date: SAMPLE.date, lines: SAMPLE.lines } : base, { [key]: SAMPLE[key] });
    if (clears(kind, key)) return false;
    try { const kept = heldBodyOf(kind, given, true); return kept[key] === undefined; } catch (_) { return false; /* refused in words */ }
  });
  ok('held ' + kind + ': every option of ' + route + ' is carried or refused', lost.length === 0, lost.join(', '));
}
/** a body that clears a suspense item is read by the journal alone */
function clears(kind, key) { return key === 'clears_suspense' && kind !== 'journal'; }
ok('a day book event is held whole', JSON.stringify(heldBodyOf('event', { kind: 'expense', anything_new: 1 }, true)).includes('anything_new'));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
