/**
// @type: unit
// @guard
 * realstack-shop-a-signin.test.cjs — SHOP A (THE SEEDED MAYUR SHOP) SIGNS IN THROUGH ONE HELPER, THE SEED'S OWN SEAT, THE OWNER'S LOGIN DOOR (2026-12-01; api #1467 / #1469 red).
 * WHY: every real-Postgres step signed shop A in with its own copy of "register, then verify". A plain register is a REGISTRATION and counts against the per-address cap
 * (REGISTER_PER_ADDRESS_MAX, 5 an hour, routes/signin.js askAddressCap). The seed and the earlier steps spent four of the five; the next step's ask was answered 429, the fixed code the
 * step before had spent was never remade, and the verify said SIGNIN_REFUSED. It failed only on a branch with one more step than develop, so develop stayed green until its own next step.
 * The rule: tests/lib/books-realdb.cjs shopA() is the ONE sign-in of shop A; it takes the seat from the seed (scripts/seed-local.cjs SHOP), asks with mode:'login' (never counted) and
 * must be answered. This guard fails when a second copy appears, when a typed seat appears, when the helper drops mode:'login' or the seed's SHOP, or when the server stops
 * exempting the login mode from the cap (then the helper is not safe any more and says so here, not as a refused sign-in 40 minutes into CI).
 * Run: node tests/realstack-shop-a-signin.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
const TESTS = __dirname, ROOT = path.join(TESTS, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const files = fs.readdirSync(TESTS).filter((f) => /\.realstack\.cjs$/.test(f)).map((f) => path.join('tests', f))
  .concat(fs.readdirSync(path.join(TESTS, 'lib')).filter((f) => /\.cjs$/.test(f)).map((f) => path.join('tests', 'lib', f)));
const HELPER = path.join('tests', 'lib', 'books-realdb.cjs');
let fail = 0, checks = 0;
const ok = (name, cond, why) => { checks++; if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond ? '' : '\n          ' + why)); };

const helper = read(HELPER);
const body = (helper.match(/async function shopA\(\)[\s\S]*?\n}\n/) || [''])[0];
ok('the helper shopA() exists in tests/lib/books-realdb.cjs', body.length > 0, 'no shopA() in ' + HELPER);
ok('it takes the seat from the one spelling the seed also uses (run-target shopAEmail): not a typed copy, and never by running the seed script', body.includes('shopAEmail(H.TARGET.emailDomain)') && !/require\([^)]*seed-local/.test(helper), 'shopA() must read shopAEmail from tests/lib/run-target.cjs and must not require scripts/seed-local.cjs (it refuses without a local or SIT target)');
ok("it asks with mode:'login' (the owner's sign-in, never counted by the per-address cap)", /register[\s\S]*mode: 'login'/.test(body), "shopA() must post /api/entities/register with mode: 'login'");
ok('the ask must be answered (ok(...)), so a 429 names itself instead of showing up as a refused verify', /ok\(await j\('\/api\/entities\/register'/.test(body), 'the ask result is dropped');
const copies = files.filter((f) => f !== HELPER && /(async\s+)?function\s+shopA\s*\(|const\s+shopA\s*=\s*(async)?\s*\(/.test(read(f)));
ok('no second copy of the sign-in: every step takes shopA from the helper', copies.length === 0, 'own shopA in: ' + copies.join(', '));
const typed = files.filter((f) => f !== path.join('tests', 'lib', 'run-target.cjs') && /['"`]mayur@/.test(read(f)));
ok("no typed seat 'mayur@…' in a realstack or a harness (the seed owns it)", typed.length === 0, 'typed seat in: ' + typed.join(', '));
const seed = read('scripts', 'seed-local.cjs');
ok('the seed builds SHOP from the same shopAEmail', seed.includes('const SHOP = { email: RUN_TARGET.shopAEmail(SIGN_IN.emailDomain)') && read('tests', 'lib', 'run-target.cjs').includes("shopAEmail = (domain) => 'mayur@' + domain"), 'seed-local.cjs SHOP or run-target shopAEmail changed: keep one spelling');
const signin = read('routes', 'signin.js');
const cap = (signin.match(/const askAddressCap = rateLimit\(\{[\s\S]*?\n\}\);/) || [''])[0];
ok("the server still exempts mode:'login' from the per-address cap (the premise of the helper)", /skip:[^\n]*mode === 'login'/.test(cap), 'askAddressCap no longer skips the login mode: shop A would be capped again at the fifth step');
console.log(fail ? '\n' + fail + ' failed' : '\nrealstack shop A sign-in: ' + checks + ' checks, none failed');
process.exitCode = fail ? 1 : 0;
