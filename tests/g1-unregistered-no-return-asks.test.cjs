// @guard
/**
 * tests/g1-unregistered-no-return-asks.test.cjs — G1 (Task-17 re-score 4 Dec 2026, NW-15 CW-06 NW-18 CW-07): a shop that said "not registered" has no return to lodge.
 * Hand: AE with registered:false and no period answered → the books switch on asks NOTHING (was: "return period", 422); AE registered:true with no period → still asks "period";
 * AE with no answer → tax_registration and period, as before; AU not registered → no BAS period or GST basis asked. India (no ledger return) answers GET /returns for an unregistered shop
 * as the empty form with the no-return sentence (needs 'registration', GST, "no return to lodge") the page greys Close with, as AU and AE do.
 * Runs on CI (no DB, no network). Undo the fix (asksForShop / unregisteredNoReturn) and the first and last tests fail.
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CS = require('../lib/country-setup');
const M = require('../lib/country-setup-missing');
const R = require('../lib/books-return-registration');
const schema = require('../lib/schema');

let ID, GOV;
const handle = {
  query: async (sql) => {
    const t = String(sql).trim();
    if (/^SELECT \/\* country-setup \*\/ country, currency_code/.test(t)) return { rows: [ID], rowCount: 1 };
    if (/^SELECT \/\* country-setup \*\/ fy_start_month/.test(t)) return { rows: [GOV], rowCount: 1 };
    throw new Error('g1 test ran unexpected SQL: ' + t.slice(0, 90));
  }
};
const hadColumn = schema.hasColumn;
test.beforeEach(() => { schema.hasColumn = async () => true; CS._reset(); });
test.afterEach(() => { schema.hasColumn = hadColumn; CS._reset(); });
const shop = (country, currency, tz, taxRegistration) => {
  ID = { country, currency_code: currency, gstn: null, timezone: tz, policy_flags: {} };
  GOV = { fy_start_month: country === 'AU' ? 7 : 4, tax_registration: taxRegistration, setup_source: {}, country_setup_at: new Date() };
};
const missing = async () => {
  try { await M.requireAnswers(handle, 'E1'); return []; } catch (e) { assert.equal(e.code, 'COUNTRY_SETUP_PENDING'); return e.missing.map((m) => m.field); }
};

test('AE not registered, no VAT period given: the books switch on asks nothing (CW-07 / NW-18)', async () => {
  shop('AE', 'AED', 'Asia/Dubai', { registered: false });
  assert.deepEqual(await missing(), []);
});
test('AE registered, no VAT period given: the return period IS still asked', async () => {
  shop('AE', 'AED', 'Asia/Dubai', { registered: true });
  assert.deepEqual(await missing(), ['period']);
});
test('AE never said: registration and period are asked, as before (unknown is not "no")', async () => {
  shop('AE', 'AED', 'Asia/Dubai', null);
  assert.deepEqual(await missing(), ['tax_registration', 'period']);
});
test('AU not registered: no BAS period and no GST basis asked; registered: both', async () => {
  shop('AU', 'AUD', 'Australia/Sydney', { registered: false });
  assert.deepEqual(await missing(), []);
  CS._reset();
  shop('AU', 'AUD', 'Australia/Sydney', { registered: true });
  assert.deepEqual(await missing(), ['period', 'basis']);
});
test('the setup screen is not shown the return-period question of an unregistered shop, and is shown it for a registered one', async () => {
  shop('AE', 'AED', 'Asia/Dubai', { registered: false });
  const keysOf = async () => ((await CS.profile(handle, 'E1', { constitution: false })).asks || []).map((a) => a.key);
  assert.ok(!(await keysOf()).includes('period'));
  CS._reset();
  shop('AE', 'AED', 'Asia/Dubai', { registered: true });
  assert.ok((await keysOf()).includes('period'));
});
test('India, not registered: GET /returns answers the empty form and the no-return sentence in GST words, never "made from your bills"', () => {
  const out = R.unregisteredNoReturn({ id: 'IN' }, 'INR', 'Prepared, not lodged');
  assert.equal(out.needs, 'registration');
  assert.match(out.why, /not registered for GST/);
  assert.match(out.why, /no return to lodge/);
  assert.doesNotMatch(out.why, /made from your bills/);
  assert.deepEqual([out.pack, out.currency, out.boxes, out.payable_minor], ['IN', 'INR', [], 0]);
});
test('both readers agree on "not registered": the asks (taxFactsOf) and the return (registrationOf) say false / unregistered for exactly the same answers', () => {
  const { taxFactsOf, numberRegisters } = require('../lib/tax-facts');
  const taxRegs = [null, { registered: false }, { registered: true }, { scheme: 'unregistered' }, { scheme: 'composition' }, { registered: true, scheme: 'composition' }, { registered: false, scheme: 'regular' }];
  const flagSets = [{}, { gst_registration: 'unregistered' }, { gst_registration: 'composition' }];
  let compared = 0;
  for (const country of ['IN', 'AU', 'AE']) for (const number of ['', 'N123']) for (const taxReg of taxRegs) for (const flags of flagSets) {
    const facts = taxFactsOf(taxReg, number, flags, numberRegisters(country));
    const answer = CS.registrationOf({ country, number, scheme: flags.gst_registration, tax_registration: taxReg });
    assert.equal(facts.registered === false, answer === 'unregistered', JSON.stringify({ country, number, taxReg, flags, registered: facts.registered, answer }));
    compared++;
  }
  assert.equal(compared, 3 * 2 * 7 * 3);
});

test('the internal marker afterRegistration never reaches the wire, for any country and state', () => {
  const asks = require('../lib/country-asks');
  const packFor = require('../lib/regulation').packFor;
  let seen = 0;
  for (const country of ['IN', 'AU', 'AE']) for (const registered of [true, false, null]) {
    for (const ask of asks.asksForShop(packFor(country), registered)) { assert.equal('afterRegistration' in ask, false, country + ' ' + registered + ' ' + ask.key); seen++; }
  }
  assert.ok(seen > 0);
  assert.ok(asks.asksForShop(packFor('AE'), true).some((ask) => ask.key === 'period'), 'registered AE still asks the return period');
});
