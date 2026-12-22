// @guard
'use strict';
/**
 * tests/breaks-anchors-live-1222.test.cjs — the hand break drivers can no longer drift silently (22 Dec 2026, TAX-BREAKS-STALE-1)
 * OWNS      one static check over scripts/tax-truth-breaks.cjs and scripts/books-breaks.cjs: every break is a list of 5 strings, its test file exists, and its anchor text occurs EXACTLY ONCE
 *           in the file it aims at (chits files through tools/chits-files.cjs). On 22 Dec 2026 13 of 19 and 39 of 56 anchors had gone stale while both drivers were only ever run by hand.
 * CALLED BY scripts/guards.cjs (the // @guard marker above) · the api CI run
 * FLOW      read each driver's own BREAKS list (the text between "const BREAKS = [" and "let caught") -> evaluate it -> count each anchor in its file -> name every break that no longer applies
 * RULE      no database, no network, nothing is run or broken here: the files are only READ. It proves the anchor is live, not that the guard goes red (that is the driver, on a booked box).
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const CHITS = require(path.join(ROOT, 'tools', 'chits-files.cjs'));
const DRIVERS = ['scripts/tax-truth-breaks.cjs', 'scripts/books-breaks.cjs'];

/** the driver's BREAKS list, read from its own text (the driver runs on require, so it cannot be imported) */
function breaksOf(driver) {
  const text = fs.readFileSync(path.join(ROOT, driver), 'utf8');
  const from = text.indexOf('const BREAKS = [');
  const to = text.indexOf('\nlet caught');
  if (from < 0 || to < from) throw new Error(driver + ': the BREAKS list is not where this guard looks for it');
  return new Function('module', 'require', text.slice(from, to) + '\nmodule.exports = BREAKS;');
}

let total = 0;
const problems = [];
for (const driver of DRIVERS) {
  const box = { exports: null };
  breaksOf(driver)(box, (name) => require(name.startsWith('..') ? path.join(ROOT, 'scripts', name) : name));
  box.exports.forEach((entry, at) => {
    total++;
    const label = driver + ' #' + at + ' ' + String(entry[4]).slice(0, 60);
    if (entry.length !== 5 || entry.some((part) => typeof part !== 'string')) return problems.push(label + ': not a list of 5 strings');
    const [test, file, anchor] = entry;
    if (!['.test.cjs', '.test.js'].some((end) => fs.existsSync(path.join(ROOT, 'tests', test + end)))) problems.push(label + ': no tests/' + test + '.test.cjs');
    const home = CHITS.anchorFile(ROOT, file, anchor);
    const found = fs.existsSync(path.join(ROOT, home)) ? fs.readFileSync(path.join(ROOT, home), 'utf8').replace(/\r\n/g, '\n').split(anchor).length - 1 : -1;
    if (found !== 1) problems.push(label + ': anchor occurs ' + (found < 0 ? 'in no file (' + home + ' is gone)' : found + ' times in ' + home) + ', must be once');
  });
}
if (problems.length) {
  console.log(problems.map((line) => '   FAIL ' + line).join('\n'));
  console.log('breaks-anchors-live-1222: ' + problems.length + ' of ' + total + ' checks: breaks no longer apply: refresh the anchor, or drop the break with its reason');
  process.exitCode = 1;
}
else console.log('breaks-anchors-live-1222: all anchors occur exactly once: ' + total + ' checks');
