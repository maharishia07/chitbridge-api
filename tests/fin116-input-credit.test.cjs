// @guard
'use strict';
/**
 * fin116-input-credit.test.cjs — FIN-116 T8: GET country-setup's tax.input_credit and purchase posting (books-hooks.withBuyerCredit) read ONE answer (country-setup.inputCreditOf).
 * OWNS      the helper's four words, and the parity: for each registration the profile's tax.input_credit equals what withBuyerCredit applies to a taxed purchase, both directions
 * CALLED BY scripts/guards.cjs
 * CARD      28-platform-and-operations/country-setup
 * Offline: the database is a fake handle; the real profile() and the real registrationOfShop() + withBuyerCredit() run over it (the one-minute cache is forgotten first).
 */
const assert = require('assert');
const schema = require('../lib/schema');
schema.hasColumn = async () => true;
const dbModule = require('../db');
let rows = null;
const handle = { query: async (sql) => ({ rows: /FROM identities/.test(sql) ? [rows.id] : [rows.gov] }) };
dbModule.withEntity = async (entity, fn) => fn(handle);
const setup = require('../lib/country-setup');
const hooks = require('../lib/books-hooks');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const taxed = () => { const event = { type: 'purchase_bill', ref: 'B-1', by_rate: [{ rate: 10, taxable: 100000, gst: 10000 }] }; return { kind: 'post', event, events: [event] }; };
const GSTIN = '33AAAAA0000A1Z5';
const shops = {
  regular: { id: { country: 'IN', gstn: GSTIN, policy_flags: {} }, gov: { tax_registration: { registered: true, scheme: 'regular' } }, want: true },
  composition: { id: { country: 'IN', gstn: GSTIN, policy_flags: { gst_registration: 'composition' } }, gov: { tax_registration: { registered: true, scheme: 'composition' } }, want: false },
  unregistered: { id: { country: 'IN', gstn: null, policy_flags: {} }, gov: { tax_registration: { registered: false } }, want: false },
  unknown: { id: { country: 'IN', gstn: null, policy_flags: {} }, gov: { tax_registration: null }, want: null }
};
(async () => {
  await it('inputCreditOf: regular true · composition and unregistered false · unknown, null and nonsense null', () => {
    assert.strictEqual(setup.inputCreditOf('regular'), true);
    assert.strictEqual(setup.inputCreditOf('composition'), false);
    assert.strictEqual(setup.inputCreditOf('unregistered'), false);
    for (const word of ['unknown', null, undefined, 'sez']) assert.strictEqual(setup.inputCreditOf(word), null);
  });
  for (const [word, shop] of Object.entries(shops))
    await it(word + ': profile tax.input_credit = ' + shop.want + ' = what the purchase applies', async () => {
      rows = shop;
      setup.forget('e-' + word);
      const shown = (await setup.profile(handle, 'e-' + word, { constitution: false })).tax.input_credit;
      const verdict = await hooks.withBuyerCredit('e-' + word, taxed(), 'IN');
      const applied = verdict.kind === 'post' ? (verdict.event.input_credit === false ? false : true) : null; /* a wait = nobody has said */
      assert.strictEqual(shown, shop.want);
      assert.strictEqual(applied, shown, 'the profile and the purchase disagree');
    });
  await it('a PUT whose tax echoes input_credit stores nothing: the cleaner keeps only the keys it names', () => {
    const cleaned = require('../lib/country-setup-clean').boundTo({ refuse_: (code, message) => Object.assign(new Error(message), { code }), registeredOf: (answer) => (answer === true ? true : answer === false ? false : null), zoneOk: () => true }).cleanTax('IN', { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular', input_credit: false });
    assert.ok(!('input_credit' in cleaned));
  });
  await it('the save tolerates the echo (the sign-up sends the answer back) and stores nothing of it, but a truly unknown key is still refused', () => {
    const merge = require('../lib/country-setup-merge').mergeTax_;
    const deps = { refuse_: (code, message) => Object.assign(new Error(message), { code }), registeredOf: (answer) => (answer === true ? true : answer === false ? false : null) };
    const echoed = merge(deps, { tax: {} }, { tax: { registered: true, number: 'N', scheme: 'regular', input_credit: false } }, 'IN').tax;
    assert.ok(!('input_credit' in echoed), 'the echo is never stored');
    assert.throws(() => merge(deps, { tax: {} }, { tax: { registered: true, input_credit: true, vat_rate: 5 } }, 'IN'), /vat_rate/);
  });
  await it('a shop before b299 (no answer, null): nothing waits and nothing is flagged, as before', async () => {
    const was = setup.registrationOfShop;
    setup.registrationOfShop = async () => null;
    const v = await hooks.withBuyerCredit('e-pre', taxed(), 'IN');
    setup.registrationOfShop = was;
    assert.strictEqual(v.kind, 'post');
    assert.ok(!('input_credit' in v.event));
  });
  console.log(pass + ' checks');
})();
