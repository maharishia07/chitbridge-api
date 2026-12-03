// @guard
/**
 * tests/w34-tax-id-entry.test.cjs — W-34 (Walk 2 Dec 2026): a pack-formatted tax number fails with a message that names what is wrong, from the pack's own data.
 * Hand: AU "53004085616ep" → "Only digits. 'e', 'p' aren't allowed." · "5300408" → "11 digits needed, 7 typed." · 53004085617 (bad modulus 89) → the pack's check-digit sentence ·
 * 53004085616 and "53 004 085 616" pass; AE TRN 15 digits: "10023456780000" → 15 needed, 14 typed; 100234567800003 passes; IN GSTIN keeps its own checksum path (27AAPFU0939F1ZV ok, 27AAPFU0939F1ZW refused).
 * Runs on CI (no DB, no network).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/profile');
const S = require('../lib/tax-id-shape');
const regulation = require('../lib/regulation');

const why = (country, number) => { const r = P.taxIdRefusal(country, number); return r ? r.why : null; };
test('AU: letters, length, then the modulus-89 check, each said in words', () => {
  assert.match(why('AU', '53004085616ep'), /^Only digits\. 'E', 'P' aren't allowed\.$/);
  assert.match(why('AU', '5300408'), /^11 digits needed.*7 typed\.$/);
  assert.match(why('AU', '530040856167'), /11 digits needed.*12 typed/);
  assert.match(why('AU', '53004085617'), /check digits do not match/);
  assert.equal(why('AU', '53004085616'), null);
  assert.equal(why('AU', '53 004 085 616'), null);
});
test('AE: a TRN is 15 digits', () => {
  assert.match(why('AE', '10023456780000'), /15 digits needed.*14 typed/);
  assert.match(why('AE', '1002345678000ab'), /Only digits/);
  assert.equal(why('AE', '100234567800003'), null);
});
test('IN: the GSTIN keeps its own checksum; no digits-only rule is invented for it', () => {
  assert.equal(S.shapeOf(regulation.packFor('IN')), null);
  assert.equal(why('IN', '27AAPFU0939F1ZV'), null);
  assert.ok(why('IN', '27AAPFU0939F1ZW'));
});
test('the shape is read from the pack and served to the web (countries[].tax.id_shape)', () => {
  assert.deepEqual(S.shapeOf(regulation.packFor('AU')), { length: 11, numeric: true });
  assert.deepEqual(S.shapeOf(regulation.packFor('AE')), { length: 15, numeric: true });
  const rows = require('../lib/country-setup').countries();
  assert.deepEqual(rows.find((r) => r.code === 'AU').tax.id_shape, { length: 11, numeric: true });
  assert.equal(rows.find((r) => r.code === 'IN').tax.id_shape, null);
});
test('the save refuses it in words (400 COUNTRY_SETUP_BAD) through the one validator', () => {
  const { cleanTax } = require('../lib/country-setup-clean').boundTo({ refuse_: (code, message, status) => Object.assign(new Error(message), { code, status }), registeredOf: (v) => v === true, zoneOk: () => true });
  assert.throws(() => cleanTax('AU', { registered: true, number: '53004085616ep' }), (e) => e.status === 400 && /Only digits/.test(e.message));
});
test('NZ: an IRD number is 8 or 9 digits (found on sit-au 3 Dec: 49091850 was refused "9 digits needed, 8 typed")', () => {
  assert.deepEqual(S.shapeOf(regulation.packFor('NZ')), { length: 9, min: 8, numeric: true });
  assert.equal(why('NZ', '49091850'), null);
  assert.equal(why('NZ', '49-091-850'), null);
  assert.equal(why('NZ', '136410132'), null);
  assert.match(why('NZ', '4909'), /^8 or 9 digits needed, 4 typed\.$/);
  assert.match(why('NZ', '1364101321'), /^8 or 9 digits needed, 10 typed\.$/);
  assert.match(why('NZ', '4909185x'), /Only digits/);
});
