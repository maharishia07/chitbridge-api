/* tests/nw01-statement-kinds.test.cjs — NW-01 + NW-02 (night walk 3 Dec 2026, NIGHT-01 AU, Bank · Add statement).
 * NW-01: the box said "Statement file (CSV, JSON, OFX, QIF)" and the web picker accepts .ofx/.qfx/.qif, but the api refused an OFX: "Only CSV, JSON or TXT statements can be kept here."
 * HAND: stmt-dec.ofx (3 lines, the same data as the CSV) → kept, mime application/x-ofx; a .pdf → still refused, and the refusal names exactly the kept kinds.
 * ONE LIST: KIND_MIME is the check AND the words. The web picker (chitbridge-web public/app/cap-bank-statements-add.js `accept`) lists the same six; its own test pins that side.
 * NW-02: the duplicate refusal speaks the shopkeeper's words: "This statement is already kept, for …", never "Already in the box".
 * GUARD: drop ofx from KIND_MIME, or type the refusal words by hand again, and this goes red.
 */
'use strict';
const assert = require('assert'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const BSF = require('../lib/bank-statement-file');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };
const hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const OFX = 'OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>AUD<BANKTRANLIST><DTSTART>20261201<DTEND>20261203</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n';
const body = (over) => Object.assign({ name: 'stmt-dec.ofx', text: OFX, sha256: hex(OFX), period_from: '2026-12-01', period_to: '2026-12-03', currency: 'AUD' }, over || {});
const refusedWith = (code) => (err) => err && err.code === code;

ok('NW-01: an OFX statement is kept (and QFX, QIF), as the box says', () => {
  assert.strictEqual(BSF.validate(body(), 'AUD').mime, 'application/x-ofx');
  assert.strictEqual(BSF.validate(body({ name: 'stmt-dec.QFX' }), 'AUD').mime, 'application/x-ofx');
  assert.strictEqual(BSF.validate(body({ name: 'stmt-dec.qif' }), 'AUD').mime, 'application/qif');
  assert.strictEqual(BSF.validate(body({ name: 'stmt-dec.csv' }), 'AUD').mime, 'text/csv');
});
ok('the other direction: a PDF is still refused, and the words name exactly the kept kinds', () => {
  let said = '';
  assert.throws(() => BSF.validate(body({ name: 'stmt-dec.pdf' }), 'AUD'), (err) => { said = err.said || err.message; return refusedWith('FILE_TYPE_NOT_KEPT')(err); });
  assert.strictEqual(said, 'Only CSV, JSON, TXT, OFX, QFX or QIF statements can be kept here.');
  assert.deepStrictEqual(Object.keys(BSF.KIND_MIME), ['csv', 'json', 'txt', 'ofx', 'qfx', 'qif']);
});
ok('one list: the refusal words are built from KIND_MIME, never typed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-statement-file.js'), 'utf8');
  assert.ok(/'Only ' \+ keptKindWords\(\) \+ ' statements can be kept here\.'/.test(src));
  assert.ok(!/Only CSV, JSON/.test(src), 'no hand-typed list of kinds');
});
ok('NW-02: the duplicate refusal says "This statement is already kept", never "the box"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-statement-file.js'), 'utf8');
  assert.ok(/This statement is already kept, for /.test(src) && /This statement is already kept for this account\./.test(src));
  assert.ok(!/Already in the box/.test(src));
});
console.log(n + ' passed');
