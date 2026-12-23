// @guard
'use strict';
/**
 * tests/books-cash-basis.test.cjs — the shop's dated tax basis and the cash-basis return door (REQ-CASH-BASIS-GST-AU-2026-12-04, section 5)
 * OWNS      timelineOf (history, the one held answer, absent = accrual) · optionsFor (accrual shop → nothing changes; a cash period on a pack that cannot read cash → a refusal in words, never accrual figures;
 *           a cash period on a pack with returns.basis → opts.basis 'cash') · refuseSwitch (first choice is not a switch; a change after entries is refused) · isCashNow · the pure helpers of books-cash-docs
 *           (labels, held flags) · the setup question offers cash only where the pack reads it.
 * Offline: a stand-in handle answers the one statement the door reads; the SQL of books-cash-docs is proved on the SIT box with the hand-computed run.
 */
const assert = require('assert');
const TB = require('../lib/books-return-tax-basis');
const CD = require('../lib/books-cash-docs');
const asks = require('../lib/country-asks');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const handleOf = (asked) => ({ query: async () => ({ rows: [{ tax_registration: asked === undefined ? null : { asked } }] }) });
const basisRule = { bases: ['accrual', 'cash'], basisOn: (timeline, day) => timeline.reduce((now, row) => (row.from <= day ? row.basis : now), 'accrual') };
const packWith = { returns: { basis: basisRule } }, packWithout = { returns: {} };
const period = { start: '2026-10-01', end: '2026-12-31' };

(async () => {
  await t('timelineOf: nothing held reads accrual (no rows); the one held cash answer is cash from the beginning; a history is sorted and bad rows dropped', () => {
    assert.deepStrictEqual(TB.timelineOf(null), []);
    assert.deepStrictEqual(TB.timelineOf({ basis: 'accrual' }), []);
    assert.deepStrictEqual(TB.timelineOf({ basis: 'cash' }), [{ from: TB.FAR_PAST, basis: 'cash' }]);
    assert.deepStrictEqual(TB.timelineOf({ basis_history: [{ from: '2027-01-01', basis: 'accrual' }, { from: '2026-10-01', basis: 'cash' }, { from: 'x', basis: 'cash' }, { from: '2026-11-01', basis: 'weird' }] }), [{ from: '2026-10-01', basis: 'cash' }, { from: '2027-01-01', basis: 'accrual' }]);
  });
  await t('optionsFor: an accrual shop gets {} (the return is read exactly as before)', async () => {
    assert.deepStrictEqual(await TB.optionsFor(handleOf({ basis: 'accrual' }), 'e', {}, packWith, period), {});
    assert.deepStrictEqual(await TB.optionsFor(handleOf(undefined), 'e', {}, packWithout, period), {});
  });
  await t('optionsFor: a cash period on a pack that cannot read cash is REFUSED in words, never read as accrual', async () => {
    const r = await TB.optionsFor(handleOf({ basis: 'cash' }), 'e', {}, packWithout, period);
    assert.ok(r.refusal && /cash basis/.test(r.refusal) && !r.opts);
  });
  await t('optionsFor: a history back on accrual before the period reads accrual', async () => {
    const asked = { basis_history: [{ from: '2026-01-01', basis: 'cash' }, { from: '2026-10-01', basis: 'accrual' }] };
    assert.deepStrictEqual(await TB.optionsFor(handleOf(asked), 'e', {}, packWith, { start: '2027-04-01', end: '2027-06-30' }), {});
  });
  await t('isCashNow follows the latest dated row; sentenceOf names the basis it was worked on; answerKeys always carries tax_basis', async () => {
    assert.strictEqual(await TB.isCashNow(handleOf({ basis: 'cash' }), 'e'), true);
    assert.strictEqual(await TB.isCashNow(handleOf({ basis: 'accrual' }), 'e'), false);
    assert.strictEqual(await TB.isCashNow(handleOf({ basis_history: [{ from: '2026-01-01', basis: 'cash' }, { from: '2026-10-01', basis: 'accrual' }] }), 'e'), false);
    assert.ok(/non-cash/.test(TB.sentenceOf('accrual')) && /^Basis: cash/.test(TB.sentenceOf('cash')) && TB.sentenceOf(undefined) === TB.sentenceOf('accrual'));
    assert.deepStrictEqual(TB.answerKeys({ tax_basis: 'cash', cash_waiting: { count: 1 } }), { tax_basis: 'cash', cash_waiting: { count: 1 } });
    assert.deepStrictEqual(TB.answerKeys({}), { tax_basis: 'accrual' });
  });
  await t('refuseSwitch: the first choice is allowed; a change once the books hold entries is refused in words; a change in an empty shop is allowed', async () => {
    const withEntries = async () => ({ by: { entries: true } }), empty = async () => ({ by: { entries: false } });
    await TB.refuseSwitch({}, 'e', {}, { basis: 'cash' }, empty);
    await TB.refuseSwitch({}, 'e', { basis: 'cash' }, { basis: 'cash' }, withEntries);
    await TB.refuseSwitch({}, 'e', {}, { basis: 'accrual' }, withEntries);
    await TB.refuseSwitch({}, 'e', { basis: 'accrual' }, { basis: 'cash' }, empty);
    await assert.rejects(() => TB.refuseSwitch({}, 'e', { basis: 'accrual' }, { basis: 'cash' }, withEntries), (e) => e.refused === true && e.status === 400 && /cannot be changed/.test(e.say));
    await assert.rejects(() => TB.refuseSwitch({}, 'e', { basis: 'cash' }, {}, withEntries), (e) => e.code === 'COUNTRY_SETUP_BAD');
  });
  await t('pendingFor: not a cash shop → null (the close reads the ledger as before); a cash shop under a pack that cannot read cash → a refusal in words, never the ledger balance', async () => {
    const heads = [{ head: 'gst', output: 'gst_collected', input: 'gst_paid' }];
    assert.strictEqual(await TB.pendingFor(handleOf({ basis: 'accrual' }), 'e', packWith, heads, '2026-12-31'), null);
    assert.strictEqual(await TB.pendingFor(handleOf(undefined), 'e', packWithout, heads, '2026-12-31'), null);
    const r = await TB.pendingFor(handleOf({ basis: 'cash' }), 'e', packWithout, heads, '2026-12-31');
    assert.ok(r && /cash basis/.test(r.refusal));
  });
  await t('ACC-515 pendingFor: a CASH shop whose engine cannot answer (pending ok:false) is refused in the engine words, never null (null = the plain ledger balance, GST on unpaid sales); an accrual shop with the same engine still reads null', async () => {
    const Books = require('../lib/books'), realCtx = Books.ledgerCtx, realInputs = CD.cashInputs;
    Books.ledgerCtx = async () => ({}); CD.cashInputs = async () => ({ documents: [], allocations: [] });
    const heads = [{ head: 'gst', output: 'gst_collected', input: 'gst_paid' }];
    const failing = { returns: { basis: Object.assign({}, basisRule, { pending: () => ({ ok: false, why: 'The cash basis reads pending GST as at a day.' }) }) } };
    try {
      const refused = await TB.pendingFor(handleOf({ basis: 'cash' }), 'e', failing, heads, '2026-09-30');
      assert.ok(refused && refused.refusal === 'The cash basis reads pending GST as at a day.', JSON.stringify(refused));
      assert.strictEqual(await TB.pendingFor(handleOf({ basis: 'accrual' }), 'e', failing, heads, '2026-09-30'), null);
      const noWords = await TB.pendingFor(handleOf({ basis: 'cash' }), 'e', { returns: { basis: Object.assign({}, basisRule, { pending: () => ({ ok: false }) }) } }, heads, '2026-09-30');
      assert.ok(noWords && noWords.refusal === TB.CASH_CLOSE_WORDS, 'no engine words: the shared cash words, still a refusal');
    } finally { Books.ledgerCtx = realCtx; CD.cashInputs = realInputs; }
  });
  await t('books-cash-docs helpers: the label of a line, and the held flag of a bill (opening, a credit note as payer, an unknown payer)', () => {
    assert.strictEqual(CD.labelOf('sales', '10'), 'taxable'); assert.strictEqual(CD.labelOf('sales_gst_free', '0'), 'gst_free'); assert.strictEqual(CD.labelOf('sales_input_taxed', '0'), 'input_taxed');
    assert.strictEqual(CD.labelOf('purchases', '10'), 'taxable'); assert.strictEqual(CD.labelOf('purchases', '0'), 'free');
    assert.strictEqual(CD.heldOf({ kind: 'opening_balance' }, []), 'opening');
    assert.strictEqual(CD.heldOf({ kind: 'sale' }, [{ payer_kind: 'payment' }]), null);
    assert.strictEqual(CD.heldOf({ kind: 'sale' }, [{ payer_kind: 'payment' }, { payer_kind: 'credit_given' }]), 'credit_note');
    assert.strictEqual(CD.heldOf({ kind: 'sale' }, [{ payer_kind: null }]), 'unallocated');
  });
  await t('the setup question offers cash as takeable only where the pack reads it: a pack without returns.basis shows cash as not supported; a one-basis pack is not asked', () => {
    const pack = (basis) => ({ tax: { scheme: 'GST', timing: { bases: ['cash', 'accrual'] } }, returns: basis ? { basis } : {} });
    const ask = (p) => asks.asksOf(p).filter((q) => q.key === 'basis')[0];
    assert.ok(ask(pack(basisRule)).options.every((o) => !o.coming));
    assert.strictEqual(ask(pack(null)).options.filter((o) => o.value === 'cash')[0].coming, true);
    assert.strictEqual(ask({ tax: { scheme: 'GST', timing: { bases: ['accrual'] } }, returns: {} }), undefined);
  });
  await t('GET /api/books/returns keeps tax_basis (cash and accrual) and cash_waiting through the closed output shape under enforce (the key was dropped on sit-au 23 Dec 2026)', () => {
    const allow = require('../lib/output-allowlist');
    const shape = allow.shapeOf('GET /api/books/returns');
    assert.ok(shape, 'the route has a derived shape');
    const was = process.env.OUTPUT_ALLOWLIST;
    process.env.OUTPUT_ALLOWLIST = 'enforce';
    try {
      const sent = (filed) => { const out = []; const res = { statusCode: 200, json: (v) => (out.push(v), res) }; allow.outputFilter(shape, 'GET /api/books/returns')({ method: 'GET' }, res, () => undefined); res.json(Object.assign({ form: 'BAS', pack: 'au' }, TB.answerKeys(filed))); return out[0]; };
      assert.strictEqual(sent({ tax_basis: 'cash', cash_waiting: { count: 2, amount_minor: 500 } }).tax_basis, 'cash');
      assert.deepStrictEqual(sent({ tax_basis: 'cash', cash_waiting: { count: 2, amount_minor: 500 } }).cash_waiting, { count: 2, amount_minor: 500 });
      assert.strictEqual(sent({}).tax_basis, 'accrual');
    } finally { if (was === undefined) delete process.env.OUTPUT_ALLOWLIST; else process.env.OUTPUT_ALLOWLIST = was; allow.forgetDropped(); }
  });
  console.log(pass + ' passed, ' + fail + ' failed'); if (fail) process.exitCode = 1;
})();
