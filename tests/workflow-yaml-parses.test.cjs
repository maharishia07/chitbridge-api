// @guard
/**
 * workflow-yaml-parses.test.cjs - ONE ENFORCER for "every .github/workflows/*.yml is valid YAML" (30 Nov 2026, after #1580 merged a step name with an unquoted
 * ": " and develop showed "workflow file issue" with no jobs, runs 46448251279 / 46448284798 / 46448395419).
 * Part 1: every workflow file parses (js-yaml, the same strict reading GitHub gives). Part 2: the parser DOES refuse the old line (stored fixture
 * tests/fixtures/workflow-unquoted-colon.yml.txt), so the guard is red if the check is ever loosened.
 */
'use strict';
const fs = require('fs'), path = require('path');
const yaml = require('js-yaml');
const API = path.join(__dirname, '..');
let fail = 0;
const ok = (name, good, why) => { if (!good) fail++; console.log((good ? '   ok   ' : '   FAIL ') + name + (good ? '' : '\n          ' + why)); };
const parses = (text) => { try { yaml.load(text); return null; } catch (e) { return e.message.split('\n')[0]; } };

const dir = path.join(API, '.github', 'workflows');
const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
ok('there are workflow files to check', files.length > 0, 'none found in ' + dir);
files.forEach((f) => { const err = parses(fs.readFileSync(path.join(dir, f), 'utf8')); ok('.github/workflows/' + f + ' parses', !err, err); });

const bad = parses(fs.readFileSync(path.join(API, 'tests', 'fixtures', 'workflow-unquoted-colon.yml.txt'), 'utf8'));
ok('the old line (unquoted ": " in a step name) is refused by the parser', !!bad, 'the fixture parsed: this guard would not have caught #1580');
process.exitCode = fail ? 1 : 0;
