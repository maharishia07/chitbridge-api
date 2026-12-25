// @guard
/**
 * nw-l-02-tax-ledger-journal.test.cjs - NW-L-02 (the owner, 5 Dec 2026): a free journal to a GST/VAT ledger is refused in a shop that said it is NOT registered.
 * Hand figures (AUD): Dr Purchases 100.00, Dr GST paid 10.00, Cr Cash 110.00 in an unregistered shop -> refused TAX_LEDGER_UNREGISTERED, nothing posted.
 *   The same journal with registration 'regular' -> passes; 'unknown' -> the registration question (FIN-208). A line with 0.00 on the tax ledger is not judged.
 *   The tax ledger is found by role, by the shop's chart code and by its name, in any case or padding. A journal that names no tax ledger passes whatever the registration.
 * Mutation: remove the call in lib/books-manual.js BUILD.journal or routes/books.js POST /entries and the static pins below go red.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
const SHOP = '11111111-1111-4111-8111-aaaaaaaa0502';
const S_AU = { enabled: true, walkin_grain: 'bill', country: 'AU', functional_currency: 'AUD', timezone: 'Australia/Sydney' };

(async () => {
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return summary(); }
  const books = require(path.join(H.API, 'lib', 'books'));
  const guard = require(path.join(H.API, 'lib', 'books-manual-tax-ledger'));
  const countrySetup = require(path.join(H.API, 'lib', 'country-setup'));
  const db = require(path.join(H.API, 'db'));
  const pack = books.packOf(S_AU);
  const roles = guard.taxRolesOf(pack);
  ok('the AU pack names its tax ledgers by role (output and input)', roles.length >= 2, JSON.stringify(roles));
  const taxRole = roles[0];
  const account = { code: '2310', name: 'GST paid', role: taxRole };
  books.chartOf = async () => ({ byRole: new Map([[taxRole, account]]) });
  db.withEntity = async (entity, work) => work({});
  const run = async (registration, lines) => { countrySetup.registrationOfShop = async () => registration; return guard.refuseUnregisteredTaxLines(SHOP, S_AU, lines); };
  const journal = (taxAccount, tax) => [{ account: '5000', dr: 100, cr: 0 }, { account: taxAccount, dr: tax, cr: 0 }, { account: '1000', dr: 0, cr: 100 + tax }];

  const refused = await run('unregistered', journal('2310', 10));
  ok('unregistered shop, Dr GST paid 10.00 by code: refused with the one code and a sentence', refused && refused.code === 'TAX_LEDGER_UNREGISTERED' && refused.refused === true && /^This shop is not registered for tax/.test(refused.message), refused && refused.message);
  for (const spelled of [taxRole, '  2310 ', 'GST PAID', taxRole.toUpperCase()]) ok('the same ledger spelled "' + spelled + '" is refused too', !!(await run('unregistered', journal(spelled, 10))));
  const asked = await run('unknown', journal('2310', 10));
  ok('registration unknown: the registration question, never "not registered" (FIN-208: nothing posts until the shop says)', asked && asked.code === 'TAX_REGISTRATION_UNKNOWN' && /Nothing was posted/.test(asked.message), asked && asked.message);
  eq('registration unknown, no tax ledger named: passes', await run('unknown', [{ account: '5000', dr: 100, cr: 0 }, { account: '1000', dr: 0, cr: 100 }]), null);
  eq('registration regular: not refused', await run('regular', journal('2310', 10)), null);
  eq('registration composition: not refused here (its own rule is elsewhere)', await run('composition', journal('2310', 10)), null);
  /* ACC-614: a composition shop claims no input tax, so a journal may not DEBIT a tax input ledger (INR: Dr Input CGST 900.00); taking a claim back (a credit) and the tax it owes itself still pass */
  const inPack = books.packOf({ country: 'IN' }), head = inPack.taxHeads[0], ledgers = require(path.join(H.API, 'lib', 'books-remit-heads')).taxLedgersOf(inPack)[head];
  books.chartOf = async () => ({ byRole: new Map() });
  const composition = async (role, dr, cr) => { countrySetup.registrationOfShop = async () => 'composition'; return guard.refuseUnregisteredTaxLines(SHOP, { country: 'IN' }, [{ account: role, dr, cr }, { account: '1000', dr: cr, cr: dr }]); };
  const claim = await composition(ledgers.input, 900, 0);
  ok('composition shop, Dr input tax 900.00: refused with the one code, in words for this shop', claim && claim.code === 'TAX_LEDGER_UNREGISTERED' && /composition/.test(claim.message), JSON.stringify(claim && claim.message));
  eq('composition shop, Cr input tax (a claim taken back): passes', await composition(ledgers.input, 0, 900), null);
  eq('composition shop, the reverse-charge ledger: passes', await composition(ledgers.rcm, 900, 0), null);
  books.chartOf = async () => ({ byRole: new Map([[taxRole, account]]) });
  eq('a 0.00 line on the tax ledger is not judged', await run('unregistered', journal('2310', 0)), null);
  const thrown = await guard.checkedLines(SHOP, S_AU, journal('2310', 10)).catch((e) => e);
  ok('checkedLines throws the refusal in an unregistered shop... and hands the lines back otherwise', (countrySetup.registrationOfShop = async () => 'unregistered') && thrown && thrown.code === 'TAX_LEDGER_UNREGISTERED' && (await (async () => { countrySetup.registrationOfShop = async () => 'regular'; return (await guard.checkedLines(SHOP, S_AU, journal('2310', 10))).length; })()) === 3);
  eq('a journal with no tax ledger passes in an unregistered shop', await run('unregistered', [{ account: '5000', dr: 100, cr: 0 }, { account: '1000', dr: 0, cr: 100 }]), null);

  const manual = fs.readFileSync(path.join(H.API, 'lib', 'books-manual.js'), 'utf8');
  const route = fs.readFileSync(path.join(H.API, 'routes', 'books.js'), 'utf8');
  ok('pin: BUILD.journal (POST /events, POST /preview) asks the one check', /async journal\(x, body\)[\s\S]{0,600}checkedLines\(x\.entity, x\.s, givenLines/.test(manual));
  ok('pin: POST /entries asks the same check', /checkedLines\(entity, req\.books, givenLines\(entryBody\.lines/.test(route));
  ok('pin: the code is in the error register', /\| TAX_LEDGER_UNREGISTERED \| 422 \|/.test(fs.readFileSync(path.join(H.API, 'docs', 'ERROR-CODES.md'), 'utf8')));
  summary();
})().catch((e) => { console.log('   CRASH ' + (e && e.stack)); process.exitCode = 1; });
function summary() { console.log('\n   ' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0; }
