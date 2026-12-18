/**
 * country-setup-clean.test.cjs — the field-by-field cleaners of a country-setup save (lib/country-setup-clean.js, a part of country-setup.js).
 * OWNS      the unit rule per cleaner: a country or money code, the year-start month, the time zone, the source words, the tax answer — each clean, or refused in words (400)
 * CARD      20-settings-governance-and-plan/country-setup
 * MIN       unit-per-rule · refusal-path · fail-closed
 * Offline: no database, no network. The parent's three helpers are bound here with the real shapes (a refusal carries code, message, status).
 */
'use strict';
const assert = require('assert');
const clean = require('../lib/country-setup-clean').boundTo({
  refuse_: (code, message, status) => Object.assign(new Error(message), { code, status }),
  registeredOf: (answer) => (answer === true || answer === 'true' ? true : answer === false || answer === 'false' ? false : null),
  zoneOk: (zone) => /^[A-Za-z]+\/[A-Za-z_]+$/.test(zone)
});
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('   ok   ' + name); };
const refused = (fn, words) => assert.throws(fn, (e) => e.code === 'COUNTRY_SETUP_BAD' && e.status === 400 && (!words || words.test(e.message)));

console.log('\n== country-setup-clean · the owner\'s words, cleaned or refused ==\n');
t('a code is trimmed and upper-cased', () => assert.strictEqual(clean.cleanCode(' au ', /^[A-Z]{2}$/, 'x'), 'AU'));
t('a code that is not the shape is refused with the sentence given', () => refused(() => clean.cleanCode('Australia', /^[A-Z]{2}$/, 'Pick the country.'), /Pick the country/));
t('an empty code is refused, never defaulted', () => refused(() => clean.cleanCode(undefined, /^[A-Z]{2}$/, 'Pick the country.')));
t('the year-start month is 1 to 12', () => { assert.strictEqual(clean.cleanMonth('4'), 4); assert.strictEqual(clean.cleanMonth(12), 12); });
t('a month out of range, fractional or missing is refused', () => { for (const bad of [0, 13, 4.5, 'april', null, undefined]) refused(() => clean.cleanMonth(bad), /financial year starts/); });
t('a zone the system knows passes; none sent is empty (the pack\'s one zone is set without asking)', () => { assert.strictEqual(clean.cleanTimezone(' Australia/Sydney '), 'Australia/Sydney'); assert.strictEqual(clean.cleanTimezone(undefined), ''); });
t('a zone the system does not know is refused', () => refused(() => clean.cleanTimezone('Mars/Olympus_Mons_1'), /time zone/));
t('only the five known source fields are kept, each cut to 60 characters', () => {
  const out = clean.cleanSource({ country: 'x'.repeat(100), tax: 'typed', stray: 'dropped', currency: null });
  assert.deepStrictEqual(Object.keys(out).sort(), ['country', 'tax']);
  assert.strictEqual(out.country.length, 60);
});
t('a source that is not an object is empty', () => assert.deepStrictEqual(clean.cleanSource('typed'), {}));
t('registered with no number is refused in words (fail closed: nothing is stored on a guess)', () => refused(() => clean.cleanTax('AU', { registered: true }), /registration number/));
t('a number sent with no answer to "registered?" is refused, never silently dropped', () => refused(() => clean.cleanTax('IN', { number: '27AAPFU0939F1ZV' }), /registered for tax/));
t('not registered, no number: clean, and the scheme is none', () => {
  const out = clean.cleanTax('IN', { registered: false });
  assert.strictEqual(out.registered, false);
  assert.strictEqual(out.number, '');
});
t('a tax answer that is not an object is read as nothing said', () => assert.strictEqual(clean.cleanTax('IN', 'yes').registered, null));

/* ABN-HOME (Athi, 16 Dec 2026): the business number has ONE home, Country setup. A pack whose number is identity, not registration (taxId.registers false: the AU ABN)
   keeps a typed number WITHOUT making the shop registered; a GSTIN (registers true) is still the registration itself. Made-up ABN that passes the checksum. */
const ABN = '12345679016';
const merge = require('../lib/country-setup-merge').boundTo({ refuse_: (code, message, status) => Object.assign(new Error(message), { code, status }), registeredOf: (a) => (a === true ? true : a === false ? false : null), registrationOf: () => 'unknown' });
t('AU: an ABN sent with no answer to "registered?" is kept, and registered stays null (never forced)', () => { const out = clean.cleanTax('AU', { number: '12 345 679 016' }); assert.strictEqual(out.number, ABN); assert.strictEqual(out.registered, null); });
t('AU: an ABN sent with registered false is kept, registered stays false', () => { const out = clean.cleanTax('AU', { registered: false, number: ABN }); assert.strictEqual(out.number, ABN); assert.strictEqual(out.registered, false); });
t('AU: a kept ABN with a wrong checksum is refused whether registered is null or false', () => { for (const reg of [null, false]) refused(() => clean.cleanTax('AU', { registered: reg, number: '12345679017' }), /check digits/); });
t('IN: a GSTIN with registered false is still dropped (the number IS the registration); a GSTIN with no answer is still refused', () => {
  assert.strictEqual(clean.cleanTax('IN', { registered: false, number: '27AAPFU0939F1ZV' }).number, '');
  refused(() => clean.cleanTax('IN', { number: '27AAPFU0939F1ZV' }), /registered for tax/);
});
t('AU merge: "not registered" with a typed ABN stores the ABN; a null number keeps the held one; IN drops it', () => {
  assert.strictEqual(merge.mergeTax_({ tax: {} }, { tax: { registered: false, number: ABN } }, 'AU').tax.number, ABN);
  assert.strictEqual(merge.mergeTax_({ tax: { number: ABN } }, { tax: { registered: false, number: null } }, 'AU').tax.number, ABN);
  assert.strictEqual(merge.mergeTax_({ tax: {} }, { tax: { registered: false, number: '27AAPFU0939F1ZV' } }, 'IN').tax.number, null);
});
/* ABN-HOME (cb-country): a number held under ANOTHER country is no number of the new one; ONE helper (heldNumberOf_) answers it for all three paths */
const TRN = '100123456700003'; /* made-up 15-digit UAE number */
const heldAE = { country: { code: 'AE' }, tax: { registered: true, number: TRN, scheme: 'regular' } };
t('country change AE to AU, "not registered": the held TRN is not carried', () => assert.strictEqual(merge.mergeTax_(heldAE, { tax: { registered: false } }, 'AU').tax.number, null));
t('country change AE to AU, registered with no number sent: the held TRN is not carried', () => assert.strictEqual(merge.mergeTax_(heldAE, { tax: { registered: true } }, 'AU').tax.number, null));
t('country change AE to AU, no tax key: the held TRN is not carried into the new pack', () => assert.strictEqual(merge.mergeTax_(heldAE, {}, 'AU').tax.number, null));
t('country change AE to AU: a typed made-up ABN is kept', () => assert.strictEqual(merge.mergeTax_(heldAE, { tax: { registered: false, number: ABN } }, 'AU').tax.number, ABN));
t('same country: the held number is still carried when none is sent', () => {
  assert.strictEqual(merge.mergeTax_({ country: { code: 'AU' }, tax: { number: ABN } }, { tax: { registered: false } }, 'AU').tax.number, ABN);
  assert.strictEqual(merge.mergeTax_({ country: { code: 'AE' }, tax: { registered: true, number: TRN } }, { tax: { scheme: 'regular' } }, 'AE').tax.number, TRN);
});
t('the change log records a cleared or replaced business number (gstn row)', () => assert.ok(/\['gstn', \(current\.tax \|\| \{\}\)\.number, draft\.tax\.number\]/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'country-setup.js'), 'utf8'))));
t('the GET carries tax_id_registers from the pack (AU false · IN true), read through the one reader', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'country-setup.js'), 'utf8');
  assert.ok(/tax_id_registers: numberRegisters\(held\.country\)/.test(src));
  const { numberRegisters } = require('../lib/tax-facts');
  assert.strictEqual(numberRegisters('AU'), false); assert.strictEqual(numberRegisters('IN'), true); assert.strictEqual(numberRegisters('AE'), true);
});
t('ABN-HOME: the one compare lives in lib/tax-number-home (every door reads it)', () => {
  const home = require('../lib/tax-number-home');
  assert.strictEqual(typeof home.sendsOtherNumber, 'function'); assert.strictEqual(typeof home.vaultOverwritesNumber, 'function');
  for (const door of ['lib/entities-profile-save.js', 'routes/governance.js', 'routes/integrations.js', 'routes/till.js'])
    assert.ok(/tax-number-home/.test(require('fs').readFileSync(require('path').join(__dirname, '..', door), 'utf8')), door + ' reads the one compare');
});
console.log('\n' + pass + ' checks');
