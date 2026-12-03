/**
 * tests/dep-no-method-guess.test.cjs — REQ-DEPRECIATION-METHOD rule 6 (api only relays): no api-owned file picks "the first method" of a pack list, and the shop preselect is never handed to the engine.
 * The adopted engine copies (engines.lock.json "adopt" and "bundles") are the engines' own text and are skipped; this guard reads every OTHER file in lib/ and routes/.
 * It fails without the fix: the scanner is run on the old registerMethod line and must flag it.
 */
// @guard
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const root = path.join(__dirname, '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'engines.lock.json'), 'utf8'));
const adopted = new Set([].concat(...Object.values(lock.adopt || {})).concat(Object.keys(lock.bundles || {})));
const GUESS = /\bmethods\s*(?:\|\|\s*\[\]\s*\)|\))?\s*\[\s*0\s*\]|\blisted\s*\[\s*0\s*\]/;
const PRESELECT = /\.depreciation_method\b/;
const isComment = (line) => /^\s*(\*|\/\/|\/\*)/.test(line);
const lineHits = (text) => text.split('\n').map((line, index) => [index + 1, line]).filter(([, line]) => !isComment(line) && (GUESS.test(line) || PRESELECT.test(line.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, ''))));
ok('the scanner flags the old fallback line (it fails without the fix)', lineHits("return (shop && shop.depreciation_method) || (basis.methods || [])[0] || basis.basis || null;").length === 1);
ok('the scanner flags a bare listed[0]', lineHits('return shop.x ? 1 : listed[0];').length === 1);
ok('the scanner passes the words of a comment and a refusal name', lineHits(' * never reads shop.depreciation_method').length === 0 && lineHits("name: 'depreciation_method_not_chosen'").length === 0);
const files = ['lib', 'routes'].flatMap((dir) => fs.readdirSync(path.join(root, dir)).filter((name) => name.endsWith('.js')).map((name) => dir + '/' + name)).filter((rel) => !adopted.has(rel));
const found = [];
files.forEach((rel) => lineHits(fs.readFileSync(path.join(root, rel), 'utf8')).forEach(([line, text]) => found.push(rel + ':' + line + ' ' + text.trim().slice(0, 90))));
ok('no api-owned file picks a pack list\'s first method or reads the shop depreciation_method (' + files.length + ' files read)', found.length === 0, found.join('\n          '));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
