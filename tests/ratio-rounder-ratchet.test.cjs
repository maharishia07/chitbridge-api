'use strict';
// @guard
/**
 * tests/ratio-rounder-ratchet.test.cjs — ONE BIGINT HALF-UP RATIO ROUNDER (the owner, 22 Dec 2026, payroll standards audit P1: pay-calc and posting-bad-debt each carried their own).
 *
 * OWNS      a scan of lib/ and routes/ for the half-up BigInt shape `2n * … / (2n * …)` / `BigInt(2) *`: it may live only in lib/books-money-ops.js (ratioMinor) and in the NAMED exceptions below.
 *           A third copy fails and prints its file and line. Also checks ratioMinor itself: half away from zero both ways, a zero denominator refused, a value past 2^53 exact.
 * CALLED BY scripts/guards.cjs (enrolled by the @guard marker above).
 * FLOW      read each lib/routes file → comments blanked → shape per line → compare with the allowed list → plant-and-bite → ratioMinor cases
 * CARD      14-accounting/README
 *
 * NAMED EXCEPTIONS (each is not a ratio of two figures, or is not ours to edit): lib/posting.js mulRateMinor_ (a rate-scaling multiply, browser closure) · lib/reg-au-v106.js and lib/tax-engine.browser.js (adopted engine copies)
 * · lib/posting-bad-debt.js (ADOPTED from engines, DO NOT EDIT here: the engines change to call a shared ratio is queued with the coordinator; remove it from this list when the engine adopts one).
 */
const fs = require('fs');
const path = require('path');
const Ops = require('../lib/books-money-ops');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (detail ? '\n          ' + detail : '')); }
};

const ALLOWED = new Set(['lib/books-money-ops.js', 'lib/posting.js', 'lib/reg-au-v106.js', 'lib/tax-engine.browser.js', 'lib/posting-bad-debt.js']);
const HALF_UP = /\b2n\s*\*|\*\s*2n\b|BigInt\(\s*2\s*\)\s*\*|\*\s*BigInt\(\s*2\s*\)/;
const blank = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');

/** the lines of a source that carry the half-up shape → [line numbers] */
const hitsIn = (source) => blank(source).split('\n').map((line, index) => (HALF_UP.test(line) ? index + 1 : 0)).filter(Boolean);

const root = path.join(__dirname, '..');
const offenders = [];
for (const dir of ['lib', 'routes']) {
  for (const file of fs.readdirSync(path.join(root, dir)).filter((name) => name.endsWith('.js'))) {
    const relative = dir + '/' + file;
    if (ALLOWED.has(relative)) continue;
    const hits = hitsIn(fs.readFileSync(path.join(root, relative), 'utf8'));
    if (hits.length) offenders.push(relative + ':' + hits.join(','));
  }
}
ok('no file outside books-money-ops and the named exceptions rounds a BigInt ratio itself', offenders.length === 0, offenders.join('  '));
ok('BITE: the scan sees a planted copy', hitsIn('const x = Number((2n * a + b) / (2n * b));').length === 1 && hitsIn('const y = (BigInt(2) * BigInt(a) + b) / (BigInt(2) * b);').length === 1);
ok('the one rounder carries the shape itself (the scan is looking at the right thing)', hitsIn(fs.readFileSync(path.join(root, 'lib/books-money-ops.js'), 'utf8')).length > 0);

const half = [[1, 2, 1], [-1, 2, -1], [3, 2, 2], [-3, 2, -2], [1, 3, 0], [-1, 3, 0], [5, 3, 2], [0, 7, 0], [7, -2, -4], [-7, -2, 4]];
half.forEach(([top, bottom, want]) => ok('ratioMinor(' + top + ', ' + bottom + ') = ' + want, Ops.ratioMinor(top, bottom) === want, 'got ' + Ops.ratioMinor(top, bottom)));
ok('ratioMinor reads bigint and digit text', Ops.ratioMinor(BigInt(10), 4) === 3 && Ops.ratioMinor('10', 4) === 3);
const refusal = (top, bottom) => { try { Ops.ratioMinor(top, bottom); return null; } catch (err) { return err.code; } };
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
ok('ratioMinor is exact at the top of the safe range (2^53-1), either sign', Ops.ratioMinor(SAFE * 2n, 2) === Number.MAX_SAFE_INTEGER && Ops.ratioMinor(-SAFE * 2n, 2) === -Number.MAX_SAFE_INTEGER);
ok('BITE: one above the safe range REFUSES (never an inexact number), either sign', refusal((SAFE + 1n) * 2n, 2) === 'MONEY_AMOUNT_INVALID' && refusal(-(SAFE + 1n) * 2n, 2) === 'MONEY_AMOUNT_INVALID');
ok('a zero denominator is refused in words', refusal(5, 0) === 'MONEY_AMOUNT_INVALID');
ok('a fraction is refused, never rounded first', refusal(1.5, 2) === 'MONEY_AMOUNT_INVALID');

/* move-in's FX home figure (homeFrom_) only ever feeds this a magnitude over a positive rate (the sign is applied after): for every non-negative input the shared rounder equals the shape it replaced */
const oldShape = (top, bottom) => Number((2n * top + bottom) / (2n * bottom));
let same = true;
for (let top = 0n; top <= 60n && same; top++) for (let bottom = 1n; bottom <= 13n; bottom++) if (Ops.ratioMinor(top, bottom) !== oldShape(top, bottom)) same = false;
for (const top of [10n ** 18n + 7n, 123456789012345678901234n]) for (const bottom of [3n, 1000000n, 7n * 10n ** 9n]) if (Ops.ratioMinor(top, bottom) !== oldShape(top, bottom)) same = false;
ok('for non-negative figures ratioMinor equals the shape pay-calc and move-in carried (no books figure moves)', same);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
