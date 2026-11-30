// @guard
'use strict';
/**
 * tests/whatsapp-templates.test.cjs — pins lib/whatsapp-templates.js (the only text that may go outside Meta's 24-hour window):
 *   · cleanParam: newlines and tabs become one space, 4+ spaces fold to 3, trimmed, cut at 900, never empty
 *   · approvedOn: only the status 'approved' on THIS binding opens the gate; absent, pending or rejected is shut
 *   · buildSend: the Graph body shape, a leading + dropped from the number, an unknown template is null
 *   · forDisplay: the one UTILITY template a business must register, without its params function
 */
const assert = require('assert');
const path = require('path');
const W = require(path.join(__dirname, '..', 'lib', 'whatsapp-templates'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message)); } };

t('cleanParam folds newlines, tabs and long space runs', () => assert.strictEqual(W.cleanParam('a\r\n\tb     c'), 'a b   c'));
t('cleanParam never returns empty (null, blank, spaces)', () => ['', null, undefined, '   '].forEach((v) => assert.strictEqual(W.cleanParam(v), '-')));
t('cleanParam cuts at 900 characters', () => assert.strictEqual(W.cleanParam('x'.repeat(1200)).length, 900));
t('approvedOn is true only for approved on this binding', () => {
  assert.strictEqual(W.approvedOn({ templates: { order_status_update: 'approved' } }, 'order_status_update'), true);
  for (const b of [null, {}, { templates: {} }, { templates: { order_status_update: 'pending' } }, { templates: { order_status_update: 'rejected' } }]) assert.strictEqual(W.approvedOn(b, 'order_status_update'), false);
});
t('buildSend shapes the Graph body and drops a leading +', () => {
  const b = W.buildSend('+919876543210', 'order_status_update', ['Packed.']);
  assert.deepStrictEqual(b, { messaging_product: 'whatsapp', to: '919876543210', type: 'template', template: { name: 'order_status_update', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Packed.' }] }] } });
});
t('buildSend cleans the status sentence it carries', () => assert.strictEqual(W.buildSend('1', 'order_status_update', ['a\nb']).template.components[0].parameters[0].text, 'a b'));
t('buildSend of an unknown template is null', () => assert.strictEqual(W.buildSend('1', 'marketing_blast', ['x']), null));
t('forDisplay lists the one UTILITY template and no function', () => {
  const d = W.forDisplay();
  assert.strictEqual(d.length, 1);
  assert.deepStrictEqual(Object.keys(d[0]).sort(), ['body', 'category', 'language', 'name']);
  assert.strictEqual(d[0].category, 'UTILITY');
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
