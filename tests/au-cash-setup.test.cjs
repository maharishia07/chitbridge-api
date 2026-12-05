// @guard
/**
 * tests/au-cash-setup.test.cjs — a new AU shop can choose the cash GST basis at setup; IN and AE cannot (REQ-CASH-BASIS-GST-AU-2026-12-04, 5.3; owning spec docs PR #326)
 * Hand: AU setup answering basis 'cash' → saved, and the dated basis reads cash from the beginning (the one reader, books-return-tax-basis.timelineOf); 'accrual' → accrual;
 * an unknown value ('bogus', and the legacy tax scheme 'cash') is refused in words (CTRY-87); IN and AE never offer the question and refuse an answer to it.
 * ⭐ WHY THIS TEST EXISTS: the cash chain (api #1720) was merged against stand-in packs while the api still pinned the AU pack 1.0.5 (no returns.basis), so the setup refused cash on develop.
 * These cases use the REAL packs the api loads (lib/regulation.packFor) through the REAL save, so undoing the engines pin (reg-au / reg-au-v106 / gst-returns 1.127.0) fails them.
 * Runs in CI (node:test) · no DB, no network.
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CS = require('../lib/country-setup');
const A = require('../lib/country-asks');
const TB = require('../lib/books-return-tax-basis');
const regulation = require('../lib/regulation');
const db = require('../db');
const schema = require('../lib/schema');

const ABN = '12345679016', TRN = '100234567800003';
let ID, GOV;
const h = {
  query: async (sql, params) => {
    const t = String(sql).trim();
    if (/^SELECT \/\* country-setup \*\/ country, currency_code/.test(t)) return { rows: [ID], rowCount: 1 };
    if (/^SELECT \/\* country-setup \*\/ fy_start_month/.test(t)) return { rows: [GOV], rowCount: 1 };
    if (/country-setup constituted/.test(t)) return { rows: [{ products: false, chits: false, entries: false }], rowCount: 1 };
    if (/^UPDATE identities/.test(t)) { ID.country = params[1]; ID.currency_code = params[2]; return { rows: [], rowCount: 1 }; }
    if (/^UPDATE entity_governance/.test(t)) {
      GOV.fy_start_month = params[1]; GOV.setup_source = JSON.parse(params[2]);
      if (/tax_registration = /.test(t)) GOV.tax_registration = params[3] == null ? null : JSON.parse(params[3]);
      return { rows: [], rowCount: 1 };
    }
    if (/books_change_log|INSERT INTO/.test(t)) return { rows: [], rowCount: 1 };
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(t)) return { rows: [], rowCount: 0 };
    throw new Error('au-cash-setup test ran unexpected SQL: ' + t.slice(0, 90));
  }
};
const hadColumn = schema.hasColumn, hadSavepoint = db.trySavepoint;
const shop = (country) => {
  const au = country === 'AU';
  ID = { country, currency_code: au ? 'AUD' : country === 'AE' ? 'AED' : 'INR', gstn: au ? ABN : TRN, timezone: au ? 'Australia/Sydney' : 'Asia/Dubai', policy_flags: { gst_registration: 'regular' } };
  GOV = { fy_start_month: au ? 7 : 1, tax_registration: { registered: true, number: au ? ABN : TRN, scheme: 'regular' }, setup_source: {}, country_setup_at: new Date() };
};
test.beforeEach(() => { shop('AU'); schema.hasColumn = async () => true; db.trySavepoint = async (_h, fn) => { await fn(); return true; }; CS._reset(); });
test.afterEach(() => { schema.hasColumn = hadColumn; db.trySavepoint = hadSavepoint; CS._reset(); });
const base = (country, extra) => Object.assign({ country, currency: ID.currency_code, fy_start_month: country === 'AU' ? 7 : 1 }, extra);
const save = (country, body) => CS.save(h, 'E1', base(country, body), 'owner-1');

test('the real AU pack reads cash: the basis question offers it takeable, accrual too', () => {
  const ask = A.asksOf(regulation.packFor('AU')).find((a) => a.key === 'basis');
  assert.ok(ask, 'AU asks the basis');
  const cash = ask.options.find((o) => o.value === 'cash'), accrual = ask.options.find((o) => o.value === 'accrual');
  assert.ok(cash && !cash.coming, 'cash is takeable (the pack carries returns.basis)');
  assert.ok(accrual && !accrual.coming);
});
test('accrual is the FIRST option: a harness that answers every ask with its first option lands on accrual, never on cash by position', async () => {
  const ask = A.asksOf(regulation.packFor('AU')).find((a) => a.key === 'basis');
  assert.equal(ask.options[0].value, 'accrual');
  const firsts = {};
  for (const a of A.asksOf(regulation.packFor('AU'))) firsts[a.key] = a.options.find((o) => !o.coming).value;
  const out = await save('AU', { particulars: firsts });
  assert.equal(out.asked.basis, 'accrual');
  assert.deepEqual(TB.timelineOf(GOV.tax_registration.asked), [], 'no cash row');
});
test('AU setup with cash: kept, and the dated basis reads cash from the beginning', async () => {
  const out = await save('AU', { particulars: { basis: 'cash' } });
  assert.equal(out.asked.basis, 'cash');
  assert.equal(GOV.tax_registration.asked.basis, 'cash');
  assert.deepEqual(TB.timelineOf(GOV.tax_registration.asked), [{ from: TB.FAR_PAST, basis: 'cash' }]);
});
test('AU setup with accrual: kept, no cash row (the return reads as before)', async () => {
  const out = await save('AU', { particulars: { basis: 'accrual' } });
  assert.equal(out.asked.basis, 'accrual');
  assert.deepEqual(TB.timelineOf(GOV.tax_registration.asked), []);
});
test('AU setup that says nothing about the basis keeps none (accrual stays the default)', async () => {
  const out = await save('AU', {});
  assert.equal(out.asked.basis, undefined);
  assert.deepEqual(TB.timelineOf(GOV.tax_registration.asked), []);
});
test('an unknown basis is refused in words (CTRY-87), as is the legacy tax scheme "cash"', async () => {
  await assert.rejects(save('AU', { particulars: { basis: 'bogus' } }), (e) => e.status === 400 && /one of/.test(e.message));
  await assert.rejects(save('AU', { tax: { registered: true, number: ABN, scheme: 'cash' } }), (e) => e.status === 400 && /non-cash \(accrual\)/.test(e.message));
  assert.equal(GOV.tax_registration.asked, undefined, 'nothing was written');
});
test('IN and AE are unaffected: no basis question, and an answer to it is refused', async () => {
  for (const country of ['IN', 'AE']) {
    assert.equal(A.asksOf(regulation.packFor(country)).find((a) => a.key === 'basis'), undefined, country + ' asks no basis');
    shop(country);
    await assert.rejects(save(country, { particulars: { basis: 'cash' } }), (e) => e.status === 400 && /does not ask for the basis/.test(e.message), country);
  }
});
