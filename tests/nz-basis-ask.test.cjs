// @guard
/**
 * tests/nz-basis-ask.test.cjs — NZ-BASIS-ASK (P2, 23 Dec 2026): the NZ set-up asks the GST accounting basis from the pack's own offered list (invoice · payments · hybrid, IR375 p.7).
 * Hand: NZ asks `basis`, invoice first and takeable; payments and hybrid are shown but `coming`, and choosing one is refused 400 with its OWN code COUNTRY_BASIS_NOT_BUILT (never a quiet invoice-basis return);
 * invoice saves 'invoice'; an unknown word keeps the old code. AU asks exactly what it asked before. A held word with no reader (payments) is refused at the return.
 * Undo test: remove the `offered` branch of basisAsk and the NZ cases fail; remove notBuilt and the code case fails; remove READABLE in optionsFor and the held-word case fails.
 * Runs in CI (node:test) · no DB, no network.
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../lib/country-asks');
const TB = require('../lib/books-return-tax-basis');
const regulation = require('../lib/regulation');

const nz = () => regulation.packFor('NZ');
const basisOf = (pack) => A.asksOf(pack).find((a) => a.key === 'basis');

test('NZ asks the GST basis: invoice, payments, hybrid, invoice FIRST (the guess)', () => {
  const ask = basisOf(nz());
  assert.ok(ask, 'NZ asks the basis');
  assert.deepEqual(ask.options.map((o) => o.value), ['invoice', 'payments', 'hybrid']);
  assert.equal(ask.required, true);
  assert.equal(ask.options[0].coming, false);
  assert.ok(ask.options[1].coming && ask.options[2].coming, 'payments and hybrid are shown, not takeable');
  assert.match(ask.options[1].label, /^Payments basis: when paid or received/);
});
test('NZ: invoice is saved; payments and hybrid are refused 400 with COUNTRY_BASIS_NOT_BUILT', () => {
  assert.equal(A.mergeAsked({}, { basis: 'invoice' }, nz()).asked.basis, 'invoice');
  for (const word of ['payments', 'hybrid']) {
    assert.throws(() => A.mergeAsked({}, { basis: word }, nz()), (e) => e.status === 400 && e.code === 'COUNTRY_BASIS_NOT_BUILT' && /not supported yet/.test(e.say) && e.field === 'particulars.basis');
  }
  assert.throws(() => A.mergeAsked({}, { basis: 'bogus' }, nz()), (e) => e.code === 'COUNTRY_SETUP_BAD');
});
test('NZ: an unanswered basis is missing before the books switch on (owner_must_choose)', () => {
  const missing = require('../lib/country-setup-missing').missingOf({ tax: { registered: true }, asks: A.asksOf(nz()), asked: {} });
  assert.ok(missing.some((m) => m.field === 'basis'));
});
test('AU country-independence: the AU basis ask is accrual (first) then cash, old words, no notBuilt key', () => {
  const ask = basisOf(regulation.packFor('AU'));
  assert.deepEqual(ask.options.map((o) => [o.value, o.label, o.coming]), [['accrual', 'Accrual (non-cash): tax is reported when invoiced', false], ['cash', 'Cash: tax is reported when paid', false]]);
  assert.ok(ask.options.every((o) => !('notBuilt' in o)));
});
test('hostile: a pack that offers cash in timing.bases but has no cash reader keeps cash coming', () => {
  const base = nz(), pack = { tax: { scheme: 'GST', timing: { bases: ['invoice', 'cash'], offered: { offered: [{ id: 'invoice', report: 'x' }, { id: 'cash', report: 'y' }] } } }, returns: {} };
  assert.ok(base);
  const ask = A.asksOf(pack).find((a) => a.key === 'basis');
  assert.equal(ask.options.find((o) => o.value === 'cash').coming, true);
});
test('refuseSwitch: NZ invoice over nothing is no switch even with entries; cash over nothing still is', async () => {
  const constitution = async () => ({ by: { entries: true } });
  await TB.refuseSwitch({}, 'E1', {}, { basis: 'invoice' }, constitution);
  await assert.rejects(() => TB.refuseSwitch({}, 'E1', {}, { basis: 'cash' }, constitution), (e) => e.code === 'COUNTRY_SETUP_BAD');
});
test('a held word with no reader (payments) is refused at the return, never read as invoice; invoice reads non-cash', async () => {
  const handleOf = (basis) => ({ query: async () => ({ rows: [{ tax_registration: { asked: { basis } } }] }) });
  const refused = await TB.optionsFor(handleOf('payments'), 'E1', {}, nz(), { start: '2026-04-01', end: '2026-05-31' });
  assert.match(refused.refusal, /not one the books can return/);
  assert.deepEqual(await TB.optionsFor(handleOf('invoice'), 'E1', {}, nz(), { start: '2026-04-01', end: '2026-05-31' }), {});
  assert.deepEqual(TB.timelineOf({ basis: 'invoice' }), []);
});
